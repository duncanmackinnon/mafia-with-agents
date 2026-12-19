import { Pool } from 'pg'
import type { RoomLease, RoomStore, SocketTicket, StoredRoom } from './model.js'

export class MemoryRoomStore implements RoomStore {
  private rooms = new Map<string, StoredRoom>()
  private tickets = new Map<string, SocketTicket>()
  private leases = new Map<string, RoomLease>()
  private locks = new Map<string, Promise<unknown>>()
  async create(room: StoredRoom) {
    if (this.rooms.has(room.code)) return false
    this.rooms.set(room.code, structuredClone(room)); return true
  }
  async read(code: string) { const room = this.rooms.get(code); return room ? structuredClone(room) : undefined }
  async list(now: number) { return [...this.rooms.values()].filter(room => !room.closed && room.expiresAt > now).map(room => structuredClone(room)) }
  async transaction<T>(code: string, update: (room: StoredRoom) => T) {
    const prior = this.locks.get(code) ?? Promise.resolve()
    const task = prior.catch(() => undefined).then(() => {
      const stored = this.rooms.get(code)
      if (!stored) return undefined
      const room = structuredClone(stored)
      const value = update(room)
      if (room.closed) {
        this.rooms.delete(code)
        this.leases.delete(code)
        for (const [key, ticket] of this.tickets) if (ticket.code === code) this.tickets.delete(key)
      } else {
        this.rooms.set(code, structuredClone(room))
      }
      return { room, value }
    })
    this.locks.set(code, task)
    try { return await task } finally { if (this.locks.get(code) === task) this.locks.delete(code) }
  }
  async delete(code: string) {
    const existed = this.rooms.delete(code)
    this.leases.delete(code)
    for (const [key, ticket] of this.tickets) if (ticket.code === code) this.tickets.delete(key)
    return existed
  }
  async purgeExpired(now: number) {
    const removed: string[] = []
    for (const [code, room] of this.rooms) {
      if (room.closed || room.expiresAt <= now) {
        this.rooms.delete(code)
        this.leases.delete(code)
        removed.push(code)
      }
    }
    for (const [key, ticket] of this.tickets) {
      if (ticket.expiresAt <= now || !this.rooms.has(ticket.code)) this.tickets.delete(key)
    }
    return removed
  }
  async ticket(hash: string, ticket: SocketTicket) {
    this.tickets.set(hash, structuredClone(ticket))
    for (const [key, value] of this.tickets) if (value.expiresAt < ticket.expiresAt - 60_000) this.tickets.delete(key)
  }
  async consumeTicket(hash: string, now: number) {
    const ticket = this.tickets.get(hash); this.tickets.delete(hash)
    return ticket && ticket.expiresAt > now ? ticket : undefined
  }
  async lease(code: string, owner: string, now: number, ttl: number) {
    const room = this.rooms.get(code)
    if (!room) return undefined
    const current = this.leases.get(code)
    if (current && current.until > now && current.owner !== owner) return undefined
    const next = { owner, until: now + ttl, epoch: current?.owner === owner ? current.epoch : Math.max(current?.epoch ?? 0, room.coordinatorEpoch) + 1 }
    this.leases.set(code, next)
    room.coordinatorEpoch = next.epoch
    return { ...next }
  }
  async close() { this.rooms.clear(); this.tickets.clear(); this.leases.clear() }
}

/** Row locks serialize commands; leases fence timer/agent ownership across deploys. */
export class PostgresRoomStore implements RoomStore {
  private pool: Pool
  private initialized: Promise<void> | undefined
  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, max: 8, connectionTimeoutMillis: 8_000, idleTimeoutMillis: 30_000 })
  }
  private ready() {
    this.initialized ??= (async () => {
      const client = await this.pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SELECT pg_advisory_xact_lock(764311002)')
        await client.query(`
          CREATE TABLE IF NOT EXISTS mafia_rooms (
            code text PRIMARY KEY, state jsonb NOT NULL, version bigint NOT NULL DEFAULT 1,
            expires_at bigint NOT NULL, lease_owner text, lease_until bigint NOT NULL DEFAULT 0,
            lease_epoch bigint NOT NULL DEFAULT 0
          );
          CREATE INDEX IF NOT EXISTS mafia_rooms_expiry ON mafia_rooms(expires_at);
          CREATE TABLE IF NOT EXISTS mafia_room_tickets (
            hash text PRIMARY KEY, code text NOT NULL, guest_hash text NOT NULL, expires_at bigint NOT NULL
          );
          CREATE INDEX IF NOT EXISTS mafia_room_tickets_expiry ON mafia_room_tickets(expires_at);
          CREATE INDEX IF NOT EXISTS mafia_room_tickets_code ON mafia_room_tickets(code);
        `)
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw error
      } finally { client.release() }
    })().catch(error => { this.initialized = undefined; throw error })
    return this.initialized
  }
  async create(room: StoredRoom) {
    await this.ready()
    const result = await this.pool.query('INSERT INTO mafia_rooms(code,state,expires_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [room.code, JSON.stringify(room), room.expiresAt])
    return result.rowCount === 1
  }
  async read(code: string) {
    await this.ready()
    const result = await this.pool.query<{ state: StoredRoom }>('SELECT state FROM mafia_rooms WHERE code=$1', [code])
    return result.rows[0]?.state
  }
  async list(now: number) {
    await this.ready()
    const result = await this.pool.query<{ state: StoredRoom }>("SELECT state FROM mafia_rooms WHERE expires_at>$1 AND COALESCE((state->>'closed')::boolean,false)=false", [now])
    return result.rows.map(row => row.state)
  }
  async transaction<T>(code: string, update: (room: StoredRoom) => T) {
    await this.ready()
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await client.query<{ state: StoredRoom; version: string }>('SELECT state,version FROM mafia_rooms WHERE code=$1 FOR UPDATE', [code])
      const existing = result.rows[0]
      if (!existing) { await client.query('ROLLBACK'); return undefined }
      const room = existing.state
      const before = JSON.stringify(room)
      const value = update(room)
      if (room.closed) {
        await client.query('DELETE FROM mafia_rooms WHERE code=$1', [code])
        await client.query('DELETE FROM mafia_room_tickets WHERE code=$1', [code])
      } else {
        const after = JSON.stringify(room)
        if (before !== after) {
          await client.query('UPDATE mafia_rooms SET state=$2,expires_at=$3,version=version+1 WHERE code=$1 AND version=$4', [code, after, room.expiresAt, existing.version])
        }
      }
      await client.query('COMMIT')
      return { room, value }
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined); throw error
    } finally { client.release() }
  }
  async delete(code: string) {
    await this.ready()
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await client.query('DELETE FROM mafia_rooms WHERE code=$1', [code])
      await client.query('DELETE FROM mafia_room_tickets WHERE code=$1', [code])
      await client.query('COMMIT')
      return (result.rowCount ?? 0) > 0
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined); throw error
    } finally { client.release() }
  }
  async purgeExpired(now: number) {
    await this.ready()
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const removed = await client.query<{ code: string }>(
        "DELETE FROM mafia_rooms WHERE expires_at<=$1 OR COALESCE((state->>'closed')::boolean,false)=true RETURNING code",
        [now],
      )
      await client.query(
        'DELETE FROM mafia_room_tickets WHERE expires_at<=$1 OR NOT EXISTS (SELECT 1 FROM mafia_rooms WHERE mafia_rooms.code=mafia_room_tickets.code)',
        [now],
      )
      await client.query('COMMIT')
      return removed.rows.map(row => row.code)
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined); throw error
    } finally { client.release() }
  }
  async ticket(hash: string, ticket: SocketTicket) {
    await this.ready()
    await this.pool.query('DELETE FROM mafia_room_tickets WHERE expires_at<$1', [Date.now()])
    await this.pool.query('INSERT INTO mafia_room_tickets(hash,code,guest_hash,expires_at) VALUES($1,$2,$3,$4)', [hash, ticket.code, ticket.guestHash, ticket.expiresAt])
  }
  async consumeTicket(hash: string, now: number) {
    await this.ready()
    const result = await this.pool.query<{ code: string; guest_hash: string; expires_at: string }>('DELETE FROM mafia_room_tickets WHERE hash=$1 RETURNING code,guest_hash,expires_at', [hash])
    const ticket = result.rows[0]
    return ticket && Number(ticket.expires_at) > now ? { code: ticket.code, guestHash: ticket.guest_hash, expiresAt: Number(ticket.expires_at) } : undefined
  }
  async lease(code: string, owner: string, now: number, ttl: number) {
    await this.ready()
    const result = await this.pool.query<{ lease_owner: string; lease_epoch: string; lease_until: string }>(`
      UPDATE mafia_rooms SET lease_epoch=CASE WHEN lease_owner=$2 THEN lease_epoch ELSE lease_epoch+1 END,
      state=jsonb_set(state,'{coordinatorEpoch}',to_jsonb(CASE WHEN lease_owner=$2 THEN lease_epoch ELSE lease_epoch+1 END)),
      lease_owner=$2,lease_until=$4 WHERE code=$1 AND (lease_owner=$2 OR lease_until<=$3)
      RETURNING lease_owner,lease_epoch,lease_until`, [code, owner, now, now + ttl])
    const lease = result.rows[0]
    return lease ? { owner: lease.lease_owner, epoch: Number(lease.lease_epoch), until: Number(lease.lease_until) } : undefined
  }
  async close() { await this.pool.end() }
}
