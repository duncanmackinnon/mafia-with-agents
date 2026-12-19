import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { describe, expect, it } from 'vitest'
import { PostgresRoomStore } from './rooms/store.js'
import type { StoredRoom } from './rooms/model.js'
import { createBudgetState, GameBudget } from './agents/budget.js'
import { createMultiplayerMatch } from '../src/domain/multiplayerEngine.js'

// Explicit disposable test database only. Never fall back to production DATABASE_URL.
const databaseUrl = process.env.TEST_DATABASE_URL
describe.skipIf(!databaseUrl)('real Postgres durability and concurrent ownership', () => {
  it('preserves secrets/receipts on restart, serializes spending and consumes tickets once', async () => {
    const code = `test-${randomUUID()}`
    const now = Date.now()
    const stores = [new PostgresRoomStore(databaseUrl!), new PostgresRoomStore(databaseUrl!)]
    const game = createMultiplayerMatch({ id: randomUUID(), roleSeed: randomUUID(), now, seats: Array.from({ length: 6 }, (_, index) => ({ id: `seat-${index}`, name: `Player ${index}`, avatarId: 'mara', color: '#fff', isHuman: index < 2 })) })
    const room: StoredRoom = {
      schemaVersion: 1, id: randomUUID(), code, revision: 1, hostId: 'seat-0', createdAt: now, expiresAt: now + 600_000,
      mode: 'online', playerCount: 6, voiceEnabled: false, members: [], game, floor: { status: 'idle' }, humanSpeakingIds: [],
      coordinatorEpoch: 0, nextAgentAt: now, lastHumanSpeechAt: 0, speechCounts: {}, observationVersions: {},
      budget: { capUsd: 3, spentUsd: 0, reservedUsd: 0, mode: 'enhanced' }, budgetState: createBudgetState(),
      commandReceipts: { sealed: { gameId: game.id, phaseId: game.phaseId } }, agentRuntimeState: { privateMemory: 'only this seat' },
    }
    try {
      expect(await stores[0].create(room)).toBe(true)
      const first = await stores[0].lease(code, 'coordinator-a', now, 1_000)
      expect(first?.epoch).toBe(1)
      expect(await stores[1].lease(code, 'coordinator-b', now, 1_000)).toBeUndefined()
      expect((await stores[1].lease(code, 'coordinator-b', now + 1_001, 1_000))?.epoch).toBe(2)
      expect((await stores[0].transaction(code, (state) => state.coordinatorEpoch === first!.epoch))?.value).toBe(false)
      await Promise.all(Array.from({ length: 12 }, (_, index) => stores[index % 2].transaction(code, (state) => {
        const budget = new GameBudget(state.budgetState)
        budget.reserve('voice', 400_000, `concurrent-${index}`)
        state.budgetState = budget.snapshot()
      })))
      const saved = (await stores[0].read(code))!
      expect(new GameBudget(saved.budgetState).summary().reservedMicros).toBe(2_000_000)
      await expect(stores[0].transaction(code, (state) => { state.revision = 99; throw new Error('rollback') })).rejects.toThrow('rollback')
      expect((await stores[1].read(code))!.revision).toBe(1)
      await stores[0].ticket(code, { code, guestHash: 'guest-hash', expiresAt: now + 60_000 })
      const tickets = await Promise.all(stores.map((store) => store.consumeTicket(code, now)))
      expect(tickets.filter(Boolean)).toHaveLength(1)
      await stores[0].close()
      stores[0] = new PostgresRoomStore(databaseUrl!)
      const restored = (await stores[0].read(code))!
      expect(restored.game).toEqual(game)
      expect(restored.commandReceipts).toEqual(room.commandReceipts)
      expect(restored.agentRuntimeState).toEqual(room.agentRuntimeState)

      await stores[0].ticket(`ticket-${code}`, { code, guestHash: 'guest-hash', expiresAt: now + 60_000 })
      const closed = await stores[0].transaction(code, (state) => { state.closed = true; return 'closed' })
      expect(closed?.value).toBe('closed')
      expect(await stores[0].read(code)).toBeUndefined()
      expect(await stores[0].consumeTicket(`ticket-${code}`, now)).toBeUndefined()

      const expiredCode = `exp-${randomUUID()}`
      const activeCode = `act-${randomUUID()}`
      await stores[0].create({ ...structuredClone(room), id: randomUUID(), code: expiredCode, expiresAt: now - 1 })
      await stores[0].create({ ...structuredClone(room), id: randomUUID(), code: activeCode, expiresAt: now + 600_000 })
      await stores[0].ticket(`ticket-${expiredCode}`, { code: expiredCode, guestHash: 'guest-hash', expiresAt: now + 60_000 })
      try {
        const purged = await stores[0].purgeExpired(now)
        expect(purged).toContain(expiredCode)
        expect(await stores[0].read(expiredCode)).toBeUndefined()
        expect(await stores[0].consumeTicket(`ticket-${expiredCode}`, now)).toBeUndefined()
        expect(await stores[0].read(activeCode)).toBeDefined()
        expect(await stores[0].delete(activeCode)).toBe(true)
        expect(await stores[0].read(activeCode)).toBeUndefined()
      } finally {
        await stores[0].delete(expiredCode)
        await stores[0].delete(activeCode)
      }
    } finally {
      await Promise.all(stores.map((store) => store.close()))
      const cleanup = new Pool({ connectionString: databaseUrl })
      try { await cleanup.query('DELETE FROM mafia_rooms WHERE code=$1', [code]); await cleanup.query('DELETE FROM mafia_room_tickets WHERE hash=$1', [code]) }
      finally { await cleanup.end() }
    }
  }, 20_000)
})
