import { describe, expect, it, vi } from 'vitest'
import { createBudgetState } from '../agents/budget.js'
import type { StoredRoom } from './model.js'
import { MemoryRoomStore, PostgresRoomStore } from './store.js'

function makeRoom(code: string, overrides: Partial<StoredRoom> = {}): StoredRoom {
  return {
    schemaVersion: 1,
    id: `room-${code}`,
    code,
    revision: 1,
    hostId: 'human-1',
    createdAt: 1_000,
    expiresAt: 100_000,
    mode: 'online',
    playerCount: 6,
    voiceEnabled: false,
    members: [],
    game: null,
    floor: { status: 'idle' },
    humanSpeakingIds: [],
    coordinatorEpoch: 0,
    nextAgentAt: 0,
    lastHumanSpeechAt: 0,
    speechCounts: {},
    observationVersions: {},
    budget: { capUsd: 3, spentUsd: 0, reservedUsd: 0, mode: 'enhanced' },
    budgetState: createBudgetState(),
    commandReceipts: {},
    ...overrides,
  }
}

describe('room store deletion and expiry cleanup', () => {
  it('deletes room, lease, and tickets atomically in MemoryRoomStore when closed or purged', async () => {
    const store = new MemoryRoomStore()
    await store.create(makeRoom('ROOM001'))
    await store.create(makeRoom('ROOM002', { expiresAt: 5_000 }))
    await store.create(makeRoom('ROOM003', { expiresAt: 500_000 }))
    await store.lease('ROOM001', 'owner-1', 1_000, 15_000)
    await store.ticket('t1', { code: 'ROOM001', guestHash: 'g1', expiresAt: 60_000 })
    await store.ticket('t2', { code: 'ROOM002', guestHash: 'g2', expiresAt: 60_000 })
    await store.ticket('t3', { code: 'ROOM003', guestHash: 'g3', expiresAt: 60_000 })

    const closed = await store.transaction('ROOM001', (room) => { room.closed = true; return 'done' })
    expect(closed?.value).toBe('done')
    expect(await store.read('ROOM001')).toBeUndefined()
    expect(await store.lease('ROOM001', 'owner-2', 1_000, 15_000)).toBeUndefined()
    expect(await store.consumeTicket('t1', 1_000)).toBeUndefined()

    const purged = await store.purgeExpired(10_000)
    expect(purged).toEqual(['ROOM002'])
    expect(await store.read('ROOM002')).toBeUndefined()
    expect(await store.consumeTicket('t2', 10_000)).toBeUndefined()
    expect(await store.read('ROOM003')).toBeDefined()

    expect(await store.delete('ROOM003')).toBe(true)
    expect(await store.delete('ROOM003')).toBe(false)
    expect(await store.consumeTicket('t3', 10_000)).toBeUndefined()
  })

  it('issues transactional DELETE queries in PostgresRoomStore when closing, deleting, and purging rooms', async () => {
    const queries: { sql: string; params?: unknown[] }[] = []
    const room = makeRoom('PGROOM1')
    const client = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params })
        if (sql.includes('SELECT state,version FROM mafia_rooms WHERE code=$1 FOR UPDATE')) {
          return { rows: [{ state: structuredClone(room), version: '1' }], rowCount: 1 }
        }
        if (sql.includes('DELETE FROM mafia_rooms WHERE code=$1')) {
          return { rows: [], rowCount: 1 }
        }
        if (sql.includes('RETURNING code')) {
          return { rows: [{ code: 'OLD1' }, { code: 'OLD2' }], rowCount: 2 }
        }
        return { rows: [], rowCount: 0 }
      }),
      release: vi.fn(),
    }
    const store = new PostgresRoomStore('postgres://unused.invalid/mafia')
    ;(store as unknown as { pool: { connect: () => Promise<typeof client>; end: () => Promise<void> } }).pool = {
      connect: vi.fn(async () => client),
      end: vi.fn(async () => undefined),
    }

    const closed = await store.transaction('PGROOM1', (state) => { state.closed = true; return state.code })
    expect(closed?.value).toBe('PGROOM1')
    expect(queries.some(q => q.sql === 'DELETE FROM mafia_rooms WHERE code=$1' && q.params?.[0] === 'PGROOM1')).toBe(true)
    expect(queries.some(q => q.sql === 'DELETE FROM mafia_room_tickets WHERE code=$1' && q.params?.[0] === 'PGROOM1')).toBe(true)
    expect(queries.some(q => q.sql.startsWith('UPDATE mafia_rooms SET'))).toBe(false)

    queries.length = 0
    expect(await store.delete('PGROOM1')).toBe(true)
    expect(queries.map(q => q.sql)).toEqual([
      'BEGIN',
      'DELETE FROM mafia_rooms WHERE code=$1',
      'DELETE FROM mafia_room_tickets WHERE code=$1',
      'COMMIT',
    ])

    queries.length = 0
    expect(await store.purgeExpired(123_456)).toEqual(['OLD1', 'OLD2'])
    expect(queries[0].sql).toBe('BEGIN')
    expect(queries[1]).toEqual({
      sql: "DELETE FROM mafia_rooms WHERE expires_at<=$1 OR COALESCE((state->>'closed')::boolean,false)=true RETURNING code",
      params: [123_456],
    })
    expect(queries[2]).toEqual({
      sql: 'DELETE FROM mafia_room_tickets WHERE expires_at<=$1 OR NOT EXISTS (SELECT 1 FROM mafia_rooms WHERE mafia_rooms.code=mafia_room_tickets.code)',
      params: [123_456],
    })
    expect(queries[3].sql).toBe('COMMIT')

    await store.close()
  })
})
