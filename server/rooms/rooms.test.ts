import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { createRoomService, MemoryRoomStore, projectAgentObservation, projectRoom, type RoomService, type RoomServiceOptions, type RoomSpeech } from './index.js'
import { advanceMatch } from '../../src/domain/multiplayerEngine.js'
import { deterministicDecision } from '../agents/policy.js'
import type { AgentDecision, AgentObservation, RoomAction, RoomSnapshot } from '../../src/shared/rooms.js'
import type { StoredRoom } from './model.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { while (cleanup.length) await cleanup.pop()!() })
async function fixture(options: { playerCount?: 6 | 12 } & Pick<RoomServiceOptions, 'voiceAvailable' | 'onSpeech' | 'onSpeechCancelled' | 'onMediaPermissions' | 'onRoomClosed' | 'agentPolicy' | 'maxRooms' | 'emptyRoomGraceMs'> = {}) {
  let time = 1_000_000
  const store = new MemoryRoomStore()
  const errors: unknown[] = []
  const service = createRoomService({ store, clock: () => time, onError: error => errors.push(error), ...options })
  const app = express(); app.use('/api/rooms', service.router)
  const server = createServer(app); service.attachWebSockets(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const base = `http://127.0.0.1:${address.port}`
  cleanup.push(async () => { await service.close(); await new Promise<void>(resolve => server.close(() => resolve())) })
  async function request(path: string, cookie?: string, body?: unknown) {
    const result = await fetch(base + '/api/rooms' + path, {
      method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: result.status, cookie: result.headers.get('set-cookie')?.split(';')[0] ?? cookie ?? '', body: await result.json() as RoomSnapshot & { ticket?: string; code?: string } }
  }
  const created = await request('', undefined, { name: 'Alice', avatarId: 'mara', playerCount: options.playerCount ?? 6, mode: 'online', voiceEnabled: !!options.voiceAvailable })
  const first = { cookie: created.cookie, snapshot: created.body }
  async function join(name = 'Bob') { const joined = await request('/join', undefined, { name, avatarId: 'theo', code: first.snapshot.room.code }); return { cookie: joined.cookie, snapshot: joined.body } }
  async function command(player: typeof first, action: RoomAction, commandId = randomUUID()) {
    return request(`/${first.snapshot.room.code}/commands`, player.cookie, { ...action, commandId, gameId: player.snapshot.room.gameId, phaseId: player.snapshot.room.phaseId })
  }
  async function refresh(player: typeof first) { const result = await request(`/${first.snapshot.room.code}`, player.cookie); player.snapshot = result.body; return result }
  async function begin(players = [first]) {
    for (const player of players) { const result = await command(player, { type: 'ready', payload: { ready: true } }); player.snapshot = result.body }
    first.snapshot = (await command(first, { type: 'start' })).body
    for (const player of players) await refresh(player)
    return (await store.read(first.snapshot.room.code))!
  }
  return { service, store, server, base, request, first, join, command, refresh, begin, errors, setTime(value: number) { time = value }, now: () => time }
}
async function flush() { await new Promise<void>(resolve => setImmediate(resolve)); await new Promise<void>(resolve => setImmediate(resolve)) }

describe('private room service', () => {
  it('authenticates seats, protects commands, and accepts simultaneous independent readiness', async () => {
    const f = await fixture(); const bob = await f.join()
    expect(bob.snapshot.room.seats.filter(seat => seat.isHuman)).toHaveLength(2)
    expect((await f.request(`/${f.first.snapshot.room.code}`)).status).toBe(403)
    expect((await f.command(bob, { type: 'start' })).status).toBe(409)
    const game = await f.begin([f.first, bob])
    expect(game.game?.players.filter(player => player.isHuman)).toHaveLength(2)
    expect(f.first.snapshot.self.role).toBeDefined()
    expect(f.first.snapshot.room.seats.every(seat => seat.revealedRole === undefined)).toBe(true)
    expect((await f.join('Charlie')).snapshot.code).toBe('GAME_STARTED')
  })
  it('persists and broadcasts your customized lobby creature, deduplicates retries and retains it in the match', async () => {
    const f = await fixture(); const bob = await f.join()
    const avatarId = `creature_${'a'.repeat(55)}`
    expect(avatarId).toHaveLength(64)
    await f.command(bob, { type: 'ready', payload: { ready: true } })
    const commandId = randomUUID()
    const changed = await f.command(bob, { type: 'avatar', payload: { avatarId } }, commandId)
    expect(changed.status).toBe(200)
    const changedSeat = changed.body.room.seats.find(seat => seat.id === bob.snapshot.self.seatId)!
    expect(changedSeat.avatarId).toBe(avatarId); expect(changedSeat.ready).toBe(true)
    const repeated = await f.command(bob, { type: 'avatar', payload: { avatarId: 'ignored_retry' } }, commandId)
    expect(repeated.status).toBe(200)
    expect(repeated.body.room.revision).toBe(changed.body.room.revision)
    await f.refresh(f.first)
    expect(f.first.snapshot.room.seats.find(seat => seat.id === bob.snapshot.self.seatId)?.avatarId).toBe(avatarId)
    expect((await f.store.read(f.first.snapshot.room.code))!.members.find(member => member.id === bob.snapshot.self.seatId)?.avatarId).toBe(avatarId)
    const started = await f.begin([f.first, bob])
    expect(started.game!.players.find(player => player.id === bob.snapshot.self.seatId)?.avatarId).toBe(avatarId)
  })
  it('derives the avatar owner from authentication and never lets a supplied seat id select another player', async () => {
    const f = await fixture(); const bob = await f.join()
    const path = `/${f.first.snapshot.room.code}/commands`
    const command = { type: 'avatar', payload: { avatarId: 'creature_custom_Bob' }, commandId: randomUUID(), gameId: null,
      phaseId: bob.snapshot.room.phaseId, seatId: f.first.snapshot.self.seatId }
    expect((await f.request(path, undefined, command)).status).toBe(403)
    expect((await f.request(path, bob.cookie, { ...command, payload: { ...command.payload, seatId: f.first.snapshot.self.seatId } })).status).toBe(400)
    expect((await f.request(path, bob.cookie, command)).status).toBe(200)
    const current = (await f.store.read(f.first.snapshot.room.code))!
    expect(current.members.find(member => member.id === bob.snapshot.self.seatId)?.avatarId).toBe('creature_custom_Bob')
    expect(current.members.find(member => member.id === f.first.snapshot.self.seatId)?.avatarId).toBe('mara')
  })
  it('locks creature changes after the match starts', async () => {
    const f = await fixture(); const started = await f.begin()
    const before = started.game!.players[0].avatarId
    const result = await f.command(f.first, { type: 'avatar', payload: { avatarId: 'creature_too_late' } })
    expect(result.status).toBe(409); expect(result.body.code).toBe('WRONG_PHASE')
    const current = (await f.store.read(started.code))!
    expect(current.members[0].avatarId).toBe(before)
    expect(current.game!.players[0].avatarId).toBe(before)
  })
  it.each(['', 'a'.repeat(65), 'contains spaces', 'path/segment', '<script>', '🐙'])('rejects an invalid creature identifier (%s)', async avatarId => {
    const f = await fixture()
    expect((await f.command(f.first, { type: 'avatar', payload: { avatarId } })).status).toBe(400)
    expect((await f.store.read(f.first.snapshot.room.code))!.members[0].avatarId).toBe('mara')
  })
  it('assigns room-specific public bot appearances that stay fixed through joins, dealing and hidden-role changes', async () => {
    const f = await fixture({ playerCount: 12 })
    const initialBots = f.first.snapshot.room.seats.filter(seat => !seat.isHuman)
    const appearance = new Map(initialBots.map(seat => [seat.id, seat.avatarId]))
    expect(new Set(appearance.values()).size).toBe(11)
    for (const bot of initialBots) {
      expect(bot.avatarId).toBe(`bot_${f.first.snapshot.room.id.replaceAll('-', '')}_${bot.id.slice('agent-'.length)}`)
      expect(bot.avatarId.length).toBeLessThanOrEqual(64)
      expect(bot.avatarId).toMatch(/^[a-zA-Z0-9_-]+$/)
    }
    const bob = await f.join()
    expect(bob.snapshot.room.seats.filter(seat => !seat.isHuman).every(seat => seat.avatarId === appearance.get(seat.id))).toBe(true)
    const room = await f.begin([f.first, bob])
    expect(room.game!.players.filter(player => !player.isHuman).every(player => player.avatarId === appearance.get(player.id))).toBe(true)
    const reversedRoles = room.game!.players.map(player => player.role).reverse()
    room.game!.roleSeed = 'different-private-dealing-seed'.repeat(2)
    room.game!.players.forEach((player, index) => { player.role = reversedRoles[index] })
    expect(projectRoom(room, f.first.snapshot.self.seatId, f.now()).room.seats.filter(seat => !seat.isHuman).every(seat => seat.avatarId === appearance.get(seat.id))).toBe(true)
    const other = await fixture({ playerCount: 12 })
    expect(other.first.snapshot.room.seats.filter(seat => !seat.isHuman).every(seat => seat.avatarId !== appearance.get(seat.id))).toBe(true)
  })
  it('assigns unique randomized agent names that avoid human names, stay fixed through dealing, and refresh on rematch', async () => {
    const f = await fixture({ playerCount: 12 })
    const lobbyBots = f.first.snapshot.room.seats.filter(seat => !seat.isHuman)
    const lobbyNames = lobbyBots.map(seat => seat.name)
    const firstNames = lobbyNames.map(name => name.split(/\s+/)[0].toLowerCase())
    expect(new Set(lobbyNames).size).toBe(11)
    expect(new Set(firstNames).size).toBe(11)
    expect(firstNames).not.toContain('alice')
    expect(lobbyNames).not.toEqual(['Mara Voss', 'Theo Vale', 'June Holloway', 'Elias Reed', 'Rook Mercer', 'Cora Flint', 'Dax Rowan', 'Nadia Wren', 'Silas Grey', 'Avery Quinn', 'Lena Moss'])

    const started = await f.begin([f.first])
    expect(started.game!.players.filter(player => !player.isHuman).map(player => player.name)).toEqual(lobbyNames)

    await f.store.transaction(started.code, room => { room.game!.phase = 'game-over'; room.game!.winner = 'town' })
    await f.refresh(f.first)
    const rematched = await f.command(f.first, { type: 'rematch' })
    expect(rematched.status).toBe(200)
    const rematchNames = rematched.body.room.seats.filter(seat => !seat.isHuman).map(seat => seat.name)
    expect(rematchNames).not.toEqual(lobbyNames)

    const other = await fixture({ playerCount: 12 })
    expect(other.first.snapshot.room.seats.filter(seat => !seat.isHuman).map(seat => seat.name)).not.toEqual(lobbyNames)
  })
  it('rejects lobby speech as an unavailable action without an internal service error', async () => {
    const f = await fixture()
    expect((await f.command(f.first, { type: 'statement', payload: { text: 'Too early.' } })).body.code).toBe('CANNOT_SPEAK')
    expect((await f.command(f.first, { type: 'mafia-chat', payload: { text: 'Too early.' } })).body.code).toBe('CANNOT_SPEAK')
    expect(f.errors).toEqual([])
  })
  it('seals choices with idempotent retries and rejects commands from earlier phases', async () => {
    const f = await fixture(); await f.begin()
    await f.store.transaction(f.first.snapshot.room.code, room => { room.game!.phase = 'vote'; room.game!.phaseId = 'vote-phase'; room.game!.deadline = f.now() + 30_000 })
    await f.refresh(f.first)
    const targetId = f.first.snapshot.self.legalTargetIds[0]
    const commandId = randomUUID()
    expect((await f.command(f.first, { type: 'vote', payload: { targetId } }, commandId)).status).toBe(200)
    expect((await f.command(f.first, { type: 'vote', payload: { targetId } }, commandId)).status).toBe(200)
    expect((await f.command(f.first, { type: 'vote', payload: { targetId } })).status).toBe(409)
    const stored = (await f.store.read(f.first.snapshot.room.code))!
    expect(Object.keys(stored.game!.ballots)).toHaveLength(1)
    expect(f.first.snapshot.room.votes).toEqual([])
    const stale = { ...f.first, snapshot: { ...f.first.snapshot, room: { ...f.first.snapshot.room, phaseId: 'old-phase' } } }
    expect((await f.command(stale, { type: 'vote', payload: { targetId } })).body.code).toBe('STALE_PHASE')
  })
  it('rejects actions at the deadline even before the next timer tick advances the phase', async () => {
    const f = await fixture(); const room = await f.begin()
    await f.store.transaction(room.code, current => { current.game!.phase = 'vote'; current.game!.phaseId = 'vote-phase'; current.game!.deadline = f.now() + 100 })
    await f.refresh(f.first)
    const targetId = f.first.snapshot.self.legalTargetIds[0]
    f.setTime(f.now() + 100)
    expect((await f.command(f.first, { type: 'vote', payload: { targetId } })).body.code).toBe('PHASE_ENDED')
    expect((await f.store.read(room.code))!.game!.ballots).toEqual({})
  })
  it('never exposes another role, ledger, private message, or role seed in a public projection', async () => {
    const f = await fixture(); const bob = await f.join(); const room = await f.begin([f.first, bob])
    room.game!.players[0].role = 'villager'; room.game!.players[1].role = 'mafia'; room.game!.players[2].role = 'mafia'
    room.game!.players[1].knowledge['secret-target'] = 'mafia'
    room.game!.privateNotices[room.game!.players[1].id] = 'OTHER_PRIVATE_SENTINEL'
    room.game!.events.push({ id: 'secret', sequence: 1, round: 1, phase: 'night', createdAt: f.now(), speaker: 'Bob', text: 'TEAM_SECRET_SENTINEL', kind: 'speech', audience: [room.game!.players[1].id] })
    const snapshot = projectRoom(room, f.first.snapshot.self.seatId, f.now())
    expect(JSON.stringify(snapshot)).not.toMatch(/OTHER_PRIVATE_SENTINEL|TEAM_SECRET_SENTINEL|roleSeed|secret-target/)
    expect(JSON.stringify(snapshot)).not.toContain(room.game!.roleSeed)
    const observation = projectAgentObservation(room, room.game!.players[3].id, f.now())
    expect(JSON.stringify(observation)).not.toMatch(/TEAM_SECRET_SENTINEL|roleSeed|secret-target/)
    expect(Object.keys(snapshot.room.seats[1]).sort()).toEqual(['alive', 'avatarId', 'color', 'connected', 'controller', 'id', 'isHuman', 'name', 'ready'])
  })
  it('keeps night confirmations private, including the public revision and transcript sequence', async () => {
    const f = await fixture(); const bob = await f.join(); await f.begin([f.first, bob])
    await f.store.transaction(f.first.snapshot.room.code, room => {
      room.game!.phase = 'night'; room.game!.phaseId = 'night-phase'; room.game!.players[0].role = 'sheriff'; room.game!.players[1].role = 'villager'
    })
    await f.refresh(f.first); await f.refresh(bob)
    const before = JSON.stringify(bob.snapshot.room)
    const result = await f.command(f.first, { type: 'night', payload: { targetId: f.first.snapshot.self.legalTargetIds[0] } })
    expect(result.body.self.submitted).toBe(true)
    await f.refresh(bob)
    expect(JSON.stringify(bob.snapshot.room)).toBe(before)
  })
  it('consumes a WebSocket ticket once and sends only the authenticated snapshot', async () => {
    const f = await fixture()
    const ticket = (await f.request(`/${f.first.snapshot.room.code}/ticket`, f.first.cookie, {})).body.ticket
    const socket = new WebSocket(f.base.replace('http', 'ws') + '/api/rooms/socket')
    await new Promise<void>(resolve => socket.on('open', resolve))
    const received = new Promise<string>(resolve => socket.once('message', data => resolve(data.toString())))
    socket.send(JSON.stringify({ type: 'auth', ticket }))
    const snapshot = JSON.parse(await received)
    expect(snapshot.type).toBe('snapshot'); expect(snapshot.snapshot.self.seatId).toBe(f.first.snapshot.self.seatId)
    const replay = new WebSocket(f.base.replace('http', 'ws') + '/api/rooms/socket')
    await new Promise<void>(resolve => replay.on('open', resolve))
    const rejected = new Promise<number>(resolve => replay.once('close', code => resolve(code)))
    replay.send(JSON.stringify({ type: 'auth', ticket }))
    expect(await rejected).toBe(1008)
    socket.close()
  })
  it('reserves concurrent model and voice costs in one ledger without exceeding the cap', async () => {
    const f = await fixture(); const room = await f.begin(); const gameId = room.game!.id
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => f.service.reserveCost(room.code, gameId, index % 2 ? 'voice' : 'routine', 200_000, `parallel-${index}`)))
    const accepted = results.filter(Boolean)
    const stored = (await f.store.read(room.code))!
    expect(accepted.length).toBeLessThan(20)
    expect(stored.budget.spentUsd + stored.budget.reservedUsd).toBeLessThanOrEqual(3)
    expect(stored.budget.mode).toBe('text')
    expect(stored.game!.events.some(event => event.text.includes('continuing with free text'))).toBe(true)
    const first = accepted[0]!
    await f.service.settleCost(room.code, gameId, first.id)
    const unknown = (await f.store.read(room.code))!.budgetState.reservations.find(item => item.id === first.id)!
    expect(unknown.status).toBe('unknown'); expect(unknown.maximumMicros).toBe(200_000)
  })
  it('transfers host, activates a disconnected-seat proxy, and lets the human reclaim without changing a sealed vote', async () => {
    const f = await fixture(); const bob = await f.join(); await f.begin([f.first, bob])
    await f.store.transaction(f.first.snapshot.room.code, room => { room.members[0].disconnectedAt = f.now(); room.game!.deadline = f.now() + 300_000 })
    f.setTime(f.now() + 31_000); await f.refresh(bob); await f.service.tick()
    let stored = (await f.store.read(f.first.snapshot.room.code))!
    expect(stored.hostId).toBe(bob.snapshot.self.seatId)
    f.setTime(f.now() + 60_000); await f.refresh(bob); await f.service.tick(); await flush()
    stored = (await f.store.read(f.first.snapshot.room.code))!
    expect(stored.members[0].proxy).toBe(true)
    await f.store.transaction(stored.code, room => { room.game!.ballots[room.members[0].id] = room.game!.players[2].id })
    await f.refresh(f.first)
    stored = (await f.store.read(stored.code))!
    expect(stored.members[0].proxy).toBe(false)
    expect(stored.game!.ballots[stored.members[0].id]).toBe(stored.game!.players[2].id)
  })
  it('freezes an empty room during the reconnect grace period and restores its remaining phase time on reconnect', async () => {
    const f = await fixture(); const room = await f.begin()
    const deadline = f.now() + 45_000
    await f.store.transaction(room.code, current => {
      current.game!.phase = 'night'; current.game!.phaseId = 'night-phase'; current.game!.deadline = deadline
      current.members[0].disconnectedAt = f.now()
    })
    await f.service.tick()
    let stored = (await f.store.read(room.code))!
    expect(stored.suspendedAt).toBe(f.now())
    const remaining = deadline - f.now()
    f.setTime(f.now() + 20_000); await f.service.tick(); await flush()
    stored = (await f.store.read(room.code))!
    expect(stored.game!.phase).toBe('night')
    expect(stored.game!.nightActions).toEqual({})
    expect(stored.suspendedAt).toBeDefined()
    await f.refresh(f.first)
    stored = (await f.store.read(room.code))!
    expect(stored.suspendedAt).toBeUndefined(); expect(stored.game!.deadline).toBe(f.now() + remaining)
  })
  it('clears a lobby room immediately from the store once the last human leaves', async () => {
    const closedRooms: string[] = []
    const mediaStops: string[] = []
    const f = await fixture({
      maxRooms: 1,
      onRoomClosed: ({ code }) => { closedRooms.push(code) },
      onMediaPermissions: (event) => { if (event.stopped) mediaStops.push(event.code) },
    })
    const code = f.first.snapshot.room.code
    const ticket = (await f.request(`/${code}/ticket`, f.first.cookie, {})).body.ticket!
    const socket = new WebSocket(f.base.replace('http', 'ws') + '/api/rooms/socket')
    await new Promise<void>(resolve => socket.on('open', resolve))
    const firstSnapshot = new Promise<void>(resolve => socket.once('message', () => resolve()))
    socket.send(JSON.stringify({ type: 'auth', ticket }))
    await firstSnapshot
    const socketClosed = new Promise<number>(resolve => socket.once('close', closeCode => resolve(closeCode)))
    const extraTicket = (await f.request(`/${code}/ticket`, f.first.cookie, {})).body.ticket!

    const left = await f.command(f.first, { type: 'leave' })
    expect(left.status).toBe(200)
    expect(await socketClosed).toBe(1008)
    expect(await f.store.read(code)).toBeUndefined()
    expect(await f.store.list(f.now())).toEqual([])
    expect(closedRooms).toEqual([code])
    expect(mediaStops).toContain(code)
    expect((await f.request(`/${code}`, f.first.cookie)).status).toBe(404)
    expect((await f.request('/join', undefined, { name: 'Charlie', avatarId: 'theo', code })).status).toBe(404)

    const replaySocket = new WebSocket(f.base.replace('http', 'ws') + '/api/rooms/socket')
    await new Promise<void>(resolve => replaySocket.on('open', resolve))
    const rejected = new Promise<number>(resolve => replaySocket.once('close', closeCode => resolve(closeCode)))
    replaySocket.send(JSON.stringify({ type: 'auth', ticket: extraTicket }))
    expect(await rejected).toBe(1008)

    const replacement = await f.request('', f.first.cookie, { name: 'Alice', avatarId: 'mara', playerCount: 6, mode: 'online', voiceEnabled: false })
    expect(replacement.status).toBe(201)
    expect(f.errors).toEqual([])
  })
  it('keeps an active match alive while one human remains and clears it immediately when the last human leaves', async () => {
    const closedRooms: string[] = []
    let aborted = false
    const f = await fixture({
      maxRooms: 1,
      onRoomClosed: ({ code }) => { closedRooms.push(code) },
      agentPolicy: (_observation, context) => new Promise(() => { context.signal.addEventListener('abort', () => { aborted = true }) }),
    })
    const bob = await f.join()
    const started = await f.begin([f.first, bob])
    await f.store.transaction(started.code, room => {
      room.game!.phase = 'discussion'; room.game!.phaseId = 'discussion-phase'; room.game!.deadline = f.now() + 180_000; room.nextAgentAt = f.now()
    })
    await f.refresh(f.first); await f.refresh(bob)
    await f.service.tick(); f.setTime(f.now() + 1100); await f.refresh(f.first); await f.refresh(bob); await f.service.tick(); await flush()

    const aliceLeft = await f.command(f.first, { type: 'leave' })
    expect(aliceLeft.status).toBe(200)
    const afterAlice = (await f.store.read(started.code))!
    expect(afterAlice).toBeDefined()
    expect(afterAlice.hostId).toBe(bob.snapshot.self.seatId)
    expect(closedRooms).toEqual([])

    const staleBob = { ...bob, snapshot: { ...bob.snapshot, room: { ...bob.snapshot.room, phaseId: 'earlier-phase' } } }
    const bobLeft = await f.command(staleBob, { type: 'leave' })
    expect(bobLeft.status).toBe(200)
    expect(await f.store.read(started.code)).toBeUndefined()
    expect(await f.store.list(f.now())).toEqual([])
    expect(closedRooms).toEqual([started.code])
    expect(aborted).toBe(true)

    const replacement = await f.request('', bob.cookie, { name: 'Bob', avatarId: 'theo', playerCount: 6, mode: 'online', voiceEnabled: false })
    expect(replacement.status).toBe(201)
    expect(f.errors).toEqual([])
  })
  it('clears a disconnected lobby or game after the 30-second grace period while preserving quick reloads', async () => {
    for (const started of [false, true]) {
      const closedRooms: string[] = []
      const f = await fixture({ onRoomClosed: ({ code }) => { closedRooms.push(code) } })
      if (started) await f.begin()
      const code = f.first.snapshot.room.code
      const ticket = (await f.request(`/${code}/ticket`, f.first.cookie, {})).body.ticket!
      const socket = new WebSocket(f.base.replace('http', 'ws') + '/api/rooms/socket')
      await new Promise<void>(resolve => socket.on('open', resolve))
      const received = new Promise<void>(resolve => socket.once('message', () => resolve()))
      socket.send(JSON.stringify({ type: 'auth', ticket }))
      await received

      const closed = new Promise<void>(resolve => socket.once('close', () => resolve()))
      socket.close()
      await closed
      await flush()

      const duringGrace = (await f.store.read(code))!
      expect(duringGrace).toBeDefined()
      expect(duringGrace.expiresAt).toBe(f.now() + 30_000)
      if (started) expect(duringGrace.suspendedAt).toBe(f.now())

      f.setTime(f.now() + 29_000); await f.service.tick()
      expect(await f.store.read(code)).toBeDefined()
      expect(closedRooms).toEqual([])

      f.setTime(f.now() + 1_000); await f.service.tick()
      expect(await f.store.read(code)).toBeUndefined()
      expect(await f.store.list(f.now())).toEqual([])
      expect(closedRooms).toEqual([code])
      expect((await f.request(`/${code}`, f.first.cookie)).status).toBe(404)
      expect(f.errors).toEqual([])
    }
  })
  it('handles mixed leave and disconnect states according to remaining human grace windows', async () => {
    const f1 = await fixture(); const bob1 = await f1.join(); await f1.begin([f1.first, bob1])
    await f1.store.transaction(f1.first.snapshot.room.code, room => { room.members[1].disconnectedAt = f1.now() })
    f1.setTime(f1.now() + 31_000); await f1.refresh(f1.first)
    expect((await f1.command(f1.first, { type: 'leave' })).status).toBe(200)
    expect(await f1.store.read(f1.first.snapshot.room.code)).toBeUndefined()

    const f2 = await fixture(); const bob2 = await f2.join(); await f2.begin([f2.first, bob2])
    const disconnectedAt = f2.now()
    await f2.store.transaction(f2.first.snapshot.room.code, room => { room.members[1].disconnectedAt = disconnectedAt })
    f2.setTime(disconnectedAt + 5_000); await f2.refresh(f2.first)
    expect((await f2.command(f2.first, { type: 'leave' })).status).toBe(200)
    const waiting = (await f2.store.read(f2.first.snapshot.room.code))!
    expect(waiting).toBeDefined()
    expect(waiting.hostId).toBe(bob2.snapshot.self.seatId)
    expect(waiting.suspendedAt).toBe(disconnectedAt + 5_000)
    expect(waiting.expiresAt).toBe(disconnectedAt + 30_000)

    f2.setTime(disconnectedAt + 30_000); await f2.service.tick()
    expect(await f2.store.read(f2.first.snapshot.room.code)).toBeUndefined()
  })
  it('purges pre-existing closed or expired rooms on tick', async () => {
    const closedRooms: string[] = []
    const f = await fixture({ onRoomClosed: ({ code }) => { closedRooms.push(code) } })
    const template = (await f.store.read(f.first.snapshot.room.code))!
    await f.store.create({ ...structuredClone(template), id: randomUUID(), code: 'CLOSED1', closed: true })
    await f.store.create({ ...structuredClone(template), id: randomUUID(), code: 'EXPIRE1', expiresAt: f.now() - 1 })
    await f.store.ticket('orphan-ticket', { code: 'CLOSED1', guestHash: 'guest', expiresAt: f.now() + 60_000 })

    await f.service.tick()
    expect(await f.store.read('CLOSED1')).toBeUndefined()
    expect(await f.store.read('EXPIRE1')).toBeUndefined()
    expect(await f.store.consumeTicket('orphan-ticket', f.now())).toBeUndefined()
    expect(closedRooms.sort()).toEqual(['CLOSED1', 'EXPIRE1'])
    expect(await f.store.read(f.first.snapshot.room.code)).toBeDefined()
  })
  it('does not put unplayed voice text in public events, captions, or AI observations', async () => {
    let speech: RoomSpeech | undefined
    const f = await fixture({ voiceAvailable: true, onSpeech: value => { speech = value } }); const room = await f.begin()
    await f.store.transaction(room.code, current => { current.game!.phase = 'discussion'; current.game!.phaseId = 'discussion-phase'; current.game!.deadline = f.now() + 180_000; current.nextAgentAt = f.now() })
    await f.service.tick(); f.setTime(f.now() + 1100); await f.refresh(f.first); await f.service.tick(); await flush()
    expect(speech).toBeDefined()
    let stored = (await f.store.read(room.code))!
    expect(JSON.stringify(projectRoom(stored, f.first.snapshot.self.seatId, f.now()))).not.toContain(speech!.text)
    expect(JSON.stringify(projectAgentObservation(stored, speech!.seatId, f.now()))).not.toContain(speech!.text)
    await f.service.handleVoiceEvent({ code: room.code, gameId: room.game!.id, phaseId: 'discussion-phase', type: 'human-speaking', seatId: f.first.snapshot.self.seatId, speaking: true })
    const prefix = speech!.text.split(' ').slice(0, 4).join(' ')
    await f.service.handleVoiceEvent({ ...speech!, type: 'playback-ended', text: prefix })
    stored = (await f.store.read(room.code))!
    const spoken = stored.game!.events.filter(event => event.kind === 'speech')
    expect(spoken.at(-1)?.text).toBe(prefix); expect(spoken.at(-1)?.interrupted).toBe(true)
    expect(JSON.stringify(projectAgentObservation(stored, speech!.seatId, f.now()))).not.toContain(speech!.text)
  })
  it('finishes one bot line through speech, captions, transcripts and typed replies', async () => {
    const lines: RoomSpeech[] = []
    let cancellations = 0
    const f = await fixture({ voiceAvailable: true, onSpeech: line => { lines.push(line) },
      onSpeechCancelled: () => { cancellations++ } })
    const room = await f.begin()
    await f.store.transaction(room.code, current => {
      current.game!.phase = 'discussion'
      current.game!.phaseId = 'discussion-phase'
      current.game!.deadline = f.now() + 180_000
      current.nextAgentAt = f.now()
    })
    await f.service.tick()
    f.setTime(f.now() + 1100)
    await f.refresh(f.first)
    await f.service.tick()
    await flush()
    expect(lines).toHaveLength(1)
    const line = lines[0]
    const human = { code: room.code, gameId: line.gameId, phaseId: line.phaseId, seatId: f.first.snapshot.self.seatId }
    const deadline = (await f.store.read(room.code))!.nextAgentAt
    expect(await f.service.handleVoiceEvent({ ...line, type: 'playback-started' })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...human, type: 'human-speaking', speaking: true })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...human, type: 'human-caption', text: 'Wait' })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...human, type: 'human-transcript', text: 'Wait a minute.' })).toBe(true)
    expect((await f.command(f.first, { type: 'statement', payload: { text: 'I disagree.' } })).status).toBe(200)
    expect(await f.service.handleVoiceEvent({ ...human, type: 'human-speaking', speaking: false })).toBe(true)
    f.setTime(f.now() + 1200)
    await f.service.tick()
    await flush()
    const during = (await f.store.read(room.code))!
    expect(cancellations).toBe(0)
    expect(during.nextAgentAt).toBe(deadline)
    expect(during.floor.utteranceId).toBe(line.utteranceId)
    expect(lines).toHaveLength(1)
    expect(await f.service.handleVoiceEvent({ ...line, type: 'playback-ended' })).toBe(true)
    const after = (await f.store.read(room.code))!
    expect(after.floor.status).toBe('idle')
    expect(after.game!.events.filter(e => e.kind === 'speech').map(e => e.text)).toEqual(['Wait a minute.', 'I disagree.', line.text])
  })
  it('retains overlapping human speakers and rejects dead or stale voice events', async () => {
    const f = await fixture({ voiceAvailable: true }); const bob = await f.join(); const room = await f.begin([f.first, bob])
    await f.store.transaction(room.code, current => { current.game!.phase = 'discussion'; current.game!.phaseId = 'discussion-phase' })
    const base = { code: room.code, gameId: room.game!.id, phaseId: 'discussion-phase', type: 'human-speaking' as const, speaking: true }
    await f.service.handleVoiceEvent({ ...base, seatId: f.first.snapshot.self.seatId }); await f.service.handleVoiceEvent({ ...base, seatId: bob.snapshot.self.seatId })
    expect((await f.store.read(room.code))!.humanSpeakingIds).toHaveLength(2)
    expect(await f.service.handleVoiceEvent({ ...base, phaseId: 'stale', seatId: bob.snapshot.self.seatId })).toBe(false)
    await f.store.transaction(room.code, current => { current.game!.players[1].alive = false })
    expect(await f.service.handleVoiceEvent({ ...base, seatId: bob.snapshot.self.seatId })).toBe(false)
  })
  it('fences ownership immediately when another coordinator takes an expired lease', async () => {
    const f = await fixture(); const room = await f.store.read(f.first.snapshot.room.code)
    const first = await f.store.lease(room!.code, 'one', f.now(), 100)
    expect(await f.store.lease(room!.code, 'two', f.now(), 100)).toBeUndefined()
    const second = await f.store.lease(room!.code, 'two', f.now() + 101, 100)
    expect(second!.epoch).toBe(first!.epoch + 1)
    expect((await f.store.read(room!.code))!.coordinatorEpoch).toBe(second!.epoch)
  })
  it('allows optional Astra denials without interrupting a room or spending from its protected reserve', async () => {
    const f = await fixture(); const room = await f.begin()
    expect(await f.service.reserveCost(room.code, room.game!.id, 'astra', 300_000, 'too-expensive')).toBeUndefined()
    expect((await f.store.read(room.code))!.budget.mode).toBe('enhanced')
    expect(await f.service.reserveCost(room.code, room.game!.id, 'essential', 100_000, 'legal-vote')).toBeDefined()
  })
  it('does not reveal private night model activity through spending totals or public revisions', async () => {
    const f = await fixture(); const room = await f.begin()
    await f.store.transaction(room.code, current => { current.game!.phase = 'night'; current.game!.phaseId = 'night-phase' })
    await f.refresh(f.first)
    const publicBefore = JSON.stringify(f.first.snapshot.room)
    const reservation = await f.service.reserveCost(room.code, room.game!.id, 'essential', 100_000, 'private-night-choice')
    await f.service.settleCost(room.code, room.game!.id, reservation!.id, 50_000)
    await f.refresh(f.first)
    expect(JSON.stringify(f.first.snapshot.room)).toBe(publicBefore)
    expect((await f.store.read(room.code))!.budgetState.reservations[0].chargedMicros).toBe(50_000)
  })
  it('retains the complete public match record beyond three hundred messages', async () => {
    const f = await fixture(); const room = await f.begin()
    room.game!.events = Array.from({ length: 350 }, (_, index) => ({ id: `public-${index}`, sequence: index, round: 1, phase: 'discussion', createdAt: f.now(), speaker: 'Town', text: `Statement ${index}`, kind: 'speech', audience: 'public' }))
    const view = projectRoom(room, f.first.snapshot.self.seatId, f.now())
    expect(view.room.transcript).toHaveLength(350)
    expect(view.room.transcript[0].text).toBe('Statement 0')
  })
  it('records nothing when a cancelled utterance had no confirmed playback', async () => {
    const f = await fixture({ voiceAvailable: true }); const room = await f.begin()
    const actor = room.game!.players.find(player => !player.isHuman)!
    await f.store.transaction(room.code, current => {
      current.pendingSpeeches = { never: { gameId: room.game!.id, phaseId: 'old-discussion', round: 1, seatId: actor.id, text: 'UNHEARD_TAIL_SENTINEL', createdAt: f.now() } }
    })
    expect(await f.service.handleVoiceEvent({ code: room.code, gameId: room.game!.id, phaseId: 'old-discussion', type: 'playback-ended', utteranceId: 'never', text: '' })).toBe(true)
    const current = (await f.store.read(room.code))!
    expect(JSON.stringify(projectRoom(current, f.first.snapshot.self.seatId, f.now()))).not.toContain('UNHEARD_TAIL_SENTINEL')
    expect(current.pendingSpeeches).toEqual({})
  })
  it.each([6, 12] as const)('completes a %i-seat mixed human and agent game through the real command API', async playerCount => {
    const f = await fixture({ playerCount }); const bob = await f.join()
    const players = [f.first, bob]
    await f.begin(players)
    for (let step = 0; step < 120; step += 1) {
      for (const human of players) {
        await f.refresh(human)
        const self = human.snapshot.self
        const action: RoomAction | undefined = self.capabilities.acknowledge ? { type: 'acknowledge' }
          : self.capabilities.night ? { type: 'night', payload: { targetId: self.legalTargetIds[0] } }
            : self.capabilities.vote ? { type: 'vote', payload: { targetId: self.legalTargetIds[0] } } : undefined
        if (action) expect((await f.command(human, action)).status).toBe(200)
      }
      await f.service.tick(); await flush()
      const current = (await f.store.read(f.first.snapshot.room.code))!
      if (current.game!.phase === 'game-over') break
      f.setTime(current.game!.deadline! + 1)
      for (const human of players) await f.refresh(human)
      await f.service.tick(); await flush()
    }
    await f.refresh(f.first)
    expect(f.first.snapshot.room.phase).toBe('game-over')
    expect(['town', 'mafia']).toContain(f.first.snapshot.room.winner)
    expect(f.first.snapshot.room.seats).toHaveLength(playerCount)
    expect(f.first.snapshot.room.seats.filter(seat => seat.isHuman)).toHaveLength(2)
    expect(f.first.snapshot.room.seats.every(seat => !!seat.revealedRole)).toBe(true)
    expect(f.first.snapshot.room.transcript.some(event => event.text.startsWith('Votes:'))).toBe(true)
    expect(f.errors).toEqual([])
  })
  it.each(['statement', 'phase', 'lease', 'deadline'] as const)('discards a deferred speech result after its %s context changes', async trigger => {
    let observed: AgentObservation | undefined
    let work: { signal: AbortSignal; isCurrent: () => boolean } | undefined
    let finish: ((decision: AgentDecision) => void) | undefined
    const f = await fixture({ agentPolicy: (observation, context) => {
      observed = observation; work = context
      return new Promise(resolve => { finish = resolve })
    } })
    const initial = await f.begin()
    await f.store.transaction(initial.code, room => {
      room.game!.phase = 'discussion'; room.game!.phaseId = 'discussion-phase'; room.game!.deadline = f.now() + 180_000
      room.nextAgentAt = f.now()
    })
    await f.service.tick(); f.setTime(f.now() + 1100); await f.refresh(f.first); await f.service.tick(); await flush()
    expect(observed).toBeDefined()
    const speechObservation = observed!
    const finishSpeech = finish!
    if (trigger === 'statement') {
      expect((await f.command(f.first, { type: 'statement', payload: { text: 'My new evidence changes this discussion.' } })).status).toBe(200)
      expect(work!.signal.aborted).toBe(true)
      expect(work!.isCurrent()).toBe(false)
    } else if (trigger === 'phase') {
      await f.store.transaction(initial.code, room => { room.game!.deadline = f.now() })
      await f.service.tick()
    } else if (trigger === 'lease') {
      f.setTime(f.now() + 15_001)
      expect(await f.store.lease(initial.code, 'replacement-coordinator', f.now(), 15_000)).toBeDefined()
    } else {
      f.setTime(speechObservation.deadline!)
      expect(work!.isCurrent()).toBe(false)
    }
    finishSpeech({ gameId: speechObservation.gameId, phaseId: speechObservation.phaseId, decisionWindowId: speechObservation.decisionWindowId,
      observationVersion: speechObservation.observationVersion, seatId: speechObservation.seatId, action: { type: 'speak' },
      speechIntent: { text: 'STALE_GENERATION_SENTINEL', evidenceIds: [] }, source: 'model' })
    await flush()
    const current = (await f.store.read(initial.code))!
    expect(JSON.stringify(projectRoom(current, f.first.snapshot.self.seatId, f.now()))).not.toContain('STALE_GENERATION_SENTINEL')
    expect(f.errors).toEqual([])
  })
  it('restores serialized private state, sealed actions and unknown charges under a new coordinator', async () => {
    const f = await fixture(); const room = await f.begin()
    await f.store.transaction(room.code, current => {
      current.game!.phase = 'vote'; current.game!.phaseId = 'vote-phase'; current.game!.deadline = f.now() + 30_000
      current.game!.players[0].knowledge['known-player'] = 'not-mafia'
    })
    await f.refresh(f.first)
    const targetId = f.first.snapshot.self.legalTargetIds[0]
    const commandId = randomUUID()
    expect((await f.command(f.first, { type: 'vote', payload: { targetId } }, commandId)).status).toBe(200)
    await f.service.tick(); await flush()
    const reservation = await f.service.reserveCost(room.code, room.game!.id, 'essential', 120_000, 'request-with-uncertain-outcome')
    await f.service.saveAgentRuntime(room.code, room.game!.id, { version: 1, memories: ['PRIVATE_MEMORY_SENTINEL'] })
    const saved = JSON.parse(JSON.stringify(await f.store.read(room.code))) as StoredRoom
    const restoredStore = new MemoryRoomStore()
    await restoredStore.create(saved)
    const restored = createRoomService({ store: restoredStore, clock: f.now })
    cleanup.push(() => restored.close())
    await restored.tick(); await flush()
    const recovered = (await restoredStore.read(room.code))!
    expect(recovered.coordinatorEpoch).toBeGreaterThan(saved.coordinatorEpoch)
    expect(recovered.game!.id).toBe(saved.game!.id)
    expect(recovered.game!.roleSeed).toBe(saved.game!.roleSeed)
    expect(recovered.game!.deadline).toBe(saved.game!.deadline)
    expect(recovered.game!.players[0].knowledge).toEqual({ 'known-player': 'not-mafia' })
    expect(recovered.game!.ballots[f.first.snapshot.self.seatId]).toBe(targetId)
    expect(recovered.commandReceipts[`${f.first.snapshot.self.seatId}:${commandId}`]).toBeDefined()
    expect(recovered.agentRuntimeState).toEqual(saved.agentRuntimeState)
    expect(recovered.budgetState.reservations.find(item => item.id === reservation!.id)?.status).toBe('unknown')
    expect(recovered.budget.reservedUsd).toBe(0.12)
    expect(JSON.stringify(projectRoom(recovered, f.first.snapshot.self.seatId, f.now()))).not.toContain('PRIVATE_MEMORY_SENTINEL')
  })
  it('fences old memory writes, cost admission and degradation while accepting settlement of actual old usage', async () => {
    const f = await fixture(); const room = await f.begin()
    const first = (await f.store.lease(room.code, 'old', f.now(), 100))!
    const ledger = f.service.costLedger(room.code, room.game!.id, first.epoch)
    const reservation = (await ledger.reserve('essential', 100_000, 'dispatched-before-takeover'))!
    const second = (await f.store.lease(room.code, 'new', f.now() + 101, 100))!
    await f.service.saveAgentRuntime(room.code, room.game!.id, { memory: 'NEW' }, second.epoch)
    await f.service.saveAgentRuntime(room.code, room.game!.id, { memory: 'OLD' }, first.epoch)
    expect(await ledger.reserve('essential', 100_000, 'stale-coordinator')).toBeUndefined()
    await f.service.degradeRoom(room.code, room.game!.id, 'STALE_DEGRADATION', first.epoch)
    await ledger.settle(reservation.id, 50_000)
    const current = (await f.store.read(room.code))!
    expect(current.agentRuntimeState).toEqual({ memory: 'NEW' })
    expect(current.budget.mode).toBe('enhanced')
    expect(current.budget.spentUsd).toBe(0.05)
    expect(current.budgetState.reservations).toHaveLength(1)
    expect(current.game!.events.some(event => event.text === 'STALE_DEGRADATION')).toBe(false)
  })
  it('shows overlapping authorized human captions without adding partial words to the Town record or agent evidence', async () => {
    const f = await fixture({ voiceAvailable: true }); const bob = await f.join(); const initial = await f.begin([f.first, bob])
    await f.store.transaction(initial.code, room => { room.game!.phase = 'discussion'; room.game!.phaseId = 'discussion-phase'; room.game!.deadline = f.now() + 180_000 })
    const scope = { code: initial.code, gameId: initial.game!.id, phaseId: 'discussion-phase' }
    const aliceId = f.first.snapshot.self.seatId, bobId = bob.snapshot.self.seatId
    for (const seatId of [aliceId, bobId]) expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-speaking', seatId, speaking: true })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-caption', seatId: aliceId, text: 'ALICE_PARTIAL_SENTINEL' })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-caption', seatId: bobId, text: 'BOB_PARTIAL_SENTINEL' })).toBe(true)
    let room = (await f.store.read(initial.code))!
    expect(projectRoom(room, aliceId, f.now()).room.humanCaptions).toHaveLength(2)
    expect(JSON.stringify(projectAgentObservation(room, room.game!.players[2].id, f.now()))).not.toContain('PARTIAL_SENTINEL')
    expect(room.game!.events.some(event => event.text.includes('PARTIAL_SENTINEL'))).toBe(false)
    expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-transcript', seatId: aliceId, text: 'Alice completed this statement.' })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-speaking', seatId: bobId, speaking: false })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-caption', seatId: bobId, text: 'LATE_PARTIAL' })).toBe(false)
    room = (await f.store.read(initial.code))!
    expect(projectRoom(room, aliceId, f.now()).room.humanCaptions).toEqual([])
    expect(room.game!.events.at(-1)?.text).toBe('Alice completed this statement.')
  })
  it('rejects captions from dead or stale sources and clears live captions on phase change', async () => {
    const f = await fixture({ voiceAvailable: true }); const initial = await f.begin()
    await f.store.transaction(initial.code, room => { room.game!.round = 1; room.game!.phase = 'discussion'; room.game!.phaseId = 'discussion-phase'; room.game!.deadline = f.now() + 180_000 })
    await f.service.tick()
    const scope = { code: initial.code, gameId: initial.game!.id, phaseId: 'discussion-phase', seatId: f.first.snapshot.self.seatId }
    await f.service.handleVoiceEvent({ ...scope, type: 'human-speaking', speaking: true })
    expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-caption', text: 'Live words' })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...scope, phaseId: 'stale', type: 'human-caption', text: 'Stale words' })).toBe(false)
    await f.store.transaction(initial.code, room => { room.game!.players[0].alive = false })
    expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-caption', text: 'Dead words' })).toBe(false)
    await f.store.transaction(initial.code, room => { room.game!.players[0].alive = true; room.game!.deadline = f.now() })
    await f.service.tick()
    const current = (await f.store.read(initial.code))!
    expect(current.game!.phase).toBe('vote')
    expect(current.humanCaptions).toEqual({})
    expect(projectRoom(current, scope.seatId, f.now()).room.humanCaptions).toEqual([])
  })
  it('accepts only current monotonic playback prefixes for captions and records nothing until completion', async () => {
    const f = await fixture({ voiceAvailable: true }); const initial = await f.begin()
    const actor = initial.game!.players.find(player => !player.isHuman)!
    const text = 'CONFIRMED_PREFIX_SENTINEL and the remainder'
    await f.store.transaction(initial.code, room => {
      room.game!.phase = 'discussion'; room.game!.phaseId = 'discussion-phase'; room.game!.deadline = f.now() + 180_000
      room.floor = { speakerId: actor.id, utteranceId: 'spoken', status: 'speaking' }
      room.pendingSpeeches = { spoken: { gameId: room.game!.id, phaseId: 'discussion-phase', round: 1, seatId: actor.id, text, createdAt: f.now() } }
    })
    const event = { code: initial.code, gameId: initial.game!.id, phaseId: 'discussion-phase', utteranceId: 'spoken', type: 'playback-progress' as const }
    expect(await f.service.handleVoiceEvent({ ...event, text: 'CONFIRMED_PREFIX_SENTINEL' })).toBe(true)
    let room = (await f.store.read(initial.code))!
    expect(projectRoom(room, f.first.snapshot.self.seatId, f.now()).room.floor.caption).toBe('CONFIRMED_PREFIX_SENTINEL')
    expect(room.game!.events.some(item => item.text.includes('CONFIRMED_PREFIX_SENTINEL'))).toBe(false)
    expect(JSON.stringify(projectAgentObservation(room, actor.id, f.now()))).not.toContain('CONFIRMED_PREFIX_SENTINEL')
    for (const invalid of [{ text: 'fabricated words' }, { text: 'CONFIRMED' }, { text, utteranceId: 'other' }, { text, phaseId: 'stale' }, { text, gameId: 'other' }]) {
      expect(await f.service.handleVoiceEvent({ ...event, ...invalid })).toBe(false)
    }
    expect(await f.service.handleVoiceEvent({ ...event, type: 'playback-ended', text: 'CONFIRMED_PREFIX_SENTINEL' })).toBe(true)
    room = (await f.store.read(initial.code))!
    expect(room.game!.events.at(-1)?.text).toBe('CONFIRMED_PREFIX_SENTINEL')
    expect(room.floor.caption).toBeUndefined()
  })
  it('rotates after a discussion pass and keeps yielded seats quiet until the observation changes', async () => {
    const calledSeats: string[] = []
    const f = await fixture({ agentPolicy: async observation => {
      calledSeats.push(observation.seatId)
      return { gameId: observation.gameId, phaseId: observation.phaseId, decisionWindowId: observation.decisionWindowId,
        observationVersion: observation.observationVersion, seatId: observation.seatId, action: { type: 'pass' }, source: 'deterministic' }
    } })
    const initial = await f.begin()
    await f.store.transaction(initial.code, room => { room.game!.phase = 'discussion'; room.game!.phaseId = 'discussion-phase'; room.game!.deadline = f.now() + 180_000 })
    await f.service.tick(); f.setTime(f.now() + 1100); await f.refresh(f.first)
    for (let iteration = 0; iteration < 10; iteration++) { await f.service.tick(); await flush() }
    expect(calledSeats).toHaveLength(5)
    expect(new Set(calledSeats).size).toBe(5)
    const quiet = (await f.store.read(initial.code))!
    expect(quiet.floor).toEqual({ status: 'idle' })
    expect(quiet.game!.events.filter(event => event.kind === 'speech')).toEqual([])
    expect((await f.command(f.first, { type: 'statement', payload: { text: 'I suspect Mara because her vote changed.' } })).status).toBe(200)
    f.setTime(f.now() + 400); await f.service.tick(); await flush()
    expect(calledSeats).toHaveLength(6)
    expect(f.errors).toEqual([])
  })
  it('opens pre-night talking with voice permissions and agent speech before Night 1, then advances on majority ready quorum', async () => {
    const mediaUpdates: { phaseId: string; publishSeatIds: string[]; stopped: boolean }[] = []
    const speeches: RoomSpeech[] = []
    const f = await fixture({
      voiceAvailable: true,
      onSpeech: (speech) => { speeches.push(speech) },
      onMediaPermissions: (event) => { mediaUpdates.push({ phaseId: event.phaseId, publishSeatIds: event.publishSeatIds, stopped: event.stopped }) },
    })
    const bob = await f.join()
    const room = await f.begin([f.first, bob])
    expect(room.game!.phase).toBe('role-reveal')
    expect((await f.command(f.first, { type: 'acknowledge' })).status).toBe(200)
    expect((await f.command(bob, { type: 'acknowledge' })).status).toBe(200)
    f.setTime(f.now() + 3000)
    await f.refresh(f.first); await f.refresh(bob)
    await f.service.tick(); await flush()

    let current = (await f.store.read(room.code))!
    expect(current.game!.phase).toBe('discussion')
    expect(current.game!.round).toBe(0)
    expect(mediaUpdates.at(-1)).toMatchObject({
      phaseId: current.game!.phaseId,
      publishSeatIds: [f.first.snapshot.self.seatId, bob.snapshot.self.seatId],
      stopped: false,
    })

    await f.refresh(f.first); await f.refresh(bob)
    expect(f.first.snapshot.self.capabilities.speak).toBe(true)
    expect((await f.command(bob, { type: 'statement', payload: { text: 'Hey everyone, ready for Night 1?' } })).status).toBe(200)
    f.setTime(f.now() + 1000)
    await f.refresh(f.first); await f.refresh(bob)
    await f.service.tick(); await flush()
    current = (await f.store.read(room.code))!
    expect(current.floor.status).toBe('preparing')
    expect(current.floor.speakerId).toMatch(/^agent-/)

    // Neither guest nor host can unilaterally end Round 0; both add toward majority quorum (4 of 6).
    expect((await f.command(bob, { type: 'advance' })).status).toBe(200)
    expect((await f.command(f.first, { type: 'advance' })).status).toBe(200)
    current = (await f.store.read(room.code))!
    expect(current.game!.phase).toBe('discussion')
    expect(current.game!.round).toBe(0)
    expect(current.game!.voteCalls).toHaveLength(2)

    // Complete first bot speech and let a majority of living seats signal ready -> advances cleanly to Night 1.
    const openingSpeech = speeches[0]
    expect(await f.service.handleVoiceEvent({ ...openingSpeech, type: 'playback-started' })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...openingSpeech, type: 'playback-ended', text: openingSpeech.text })).toBe(true)
    await f.store.transaction(room.code, (r) => {
      const g = r.game!
      const extraBots = g.players.filter((p) => !p.isHuman && !(g.voteCalls ?? []).includes(p.id)).slice(0, 2)
      g.voteCalls = [...(g.voteCalls ?? []), ...extraBots.map((p) => p.id)]
    })
    f.setTime(f.now() + 2000)
    await f.service.tick(); await flush()
    current = (await f.store.read(room.code))!
    expect(current.game!.phase).toBe('night')
    expect(current.game!.round).toBe(1)
    expect(mediaUpdates.at(-1)).toMatchObject({ phaseId: current.game!.phaseId, publishSeatIds: [], stopped: false })
    expect(f.errors).toEqual([])
  })
  it('auto-advances multiplayer night to daybreak once all humans and agents with night actions complete them', async () => {
    const agentResolvers = new Map<string, (decision: AgentDecision) => void>()
    const f = await fixture({
      agentPolicy: (observation) => new Promise<AgentDecision>((resolve) => {
        agentResolvers.set(observation.seatId, resolve)
      }),
    })
    const bob = await f.join()
    const started = await f.begin([f.first, bob])
    await f.store.transaction(started.code, room => {
      const roles = ['sheriff', 'doctor', 'mafia', 'mafia', 'villager', 'villager'] as const
      room.game!.players.forEach((player, index) => { player.role = roles[index] })
      room.game!.round = 1
      room.game!.phase = 'night'
      room.game!.phaseId = 'night-1'
      room.game!.phaseStartedAt = f.now()
      room.game!.deadline = f.now() + 45_000
      room.game!.nightActions = {}
    })
    await f.refresh(f.first); await f.refresh(bob)
    await f.service.tick(); await flush()

    // Both Mafia agents are pending; humans complete their actions first.
    const mafiaIds = started.game!.players.slice(2, 4).map(player => player.id)
    expect([...agentResolvers.keys()].sort()).toEqual([...mafiaIds].sort())
    expect((await f.command(f.first, { type: 'night', payload: { targetId: mafiaIds[0] } })).status).toBe(200)
    expect((await f.command(bob, { type: 'night', payload: { targetId: bob.snapshot.self.seatId } })).status).toBe(200)

    // Still waiting for agents with night actions — must not advance yet.
    f.setTime(f.now() + 2000)
    await f.refresh(f.first); await f.refresh(bob)
    await f.service.tick(); await flush()
    expect((await f.store.read(started.code))!.game!.phase).toBe('night')

    // First Mafia agent submits; second is still pending.
    const roomBeforeAgents = (await f.store.read(started.code))!
    const firstObs = projectAgentObservation(roomBeforeAgents, mafiaIds[0], f.now())
    agentResolvers.get(mafiaIds[0])!({
      gameId: firstObs.gameId, phaseId: firstObs.phaseId, decisionWindowId: firstObs.decisionWindowId,
      observationVersion: firstObs.observationVersion, seatId: mafiaIds[0],
      action: { type: 'night', targetId: firstObs.legalActions[0].targetIds[0] }, source: 'deterministic',
    })
    await flush()
    await f.service.tick(); await flush()
    expect((await f.store.read(started.code))!.game!.phase).toBe('night')

    // Second Mafia agent submits — all players with night actions (humans + agents) are done!
    const secondObs = projectAgentObservation((await f.store.read(started.code))!, mafiaIds[1], f.now())
    agentResolvers.get(mafiaIds[1])!({
      gameId: secondObs.gameId, phaseId: secondObs.phaseId, decisionWindowId: secondObs.decisionWindowId,
      observationVersion: secondObs.observationVersion, seatId: mafiaIds[1],
      action: { type: 'night', targetId: secondObs.legalActions[0].targetIds[0] }, source: 'deterministic',
    })
    await flush()
    await f.service.tick(); await flush()

    const after = (await f.store.read(started.code))!
    expect(after.game!.phase).toBe('dawn')
    expect(f.now()).toBeLessThan(started.game!.phaseStartedAt + 45_000)
    expect(f.errors).toEqual([])
  })
  it('runs a private Mafia night audio channel with zero leaks to Town and coordinates AI Mafia partner speech and target', async () => {
    const mediaUpdates: { phaseId: string; publishSeatIds: string[]; mafiaPublishSeatIds?: string[]; stopped: boolean }[] = []
    const speeches: RoomSpeech[] = []
    const f = await fixture({
      voiceAvailable: true,
      onMediaPermissions: (event) => { mediaUpdates.push({ phaseId: event.phaseId, publishSeatIds: event.publishSeatIds, mafiaPublishSeatIds: event.mafiaPublishSeatIds, stopped: event.stopped }) },
      onSpeech: (speech) => { speeches.push(speech) },
    })
    const bob = await f.join()
    const started = await f.begin([f.first, bob])
    await f.store.transaction(started.code, room => {
      // Alice (human) and seat 2 (AI) are Mafia; Bob (human) is Villager.
      const roles = ['mafia', 'villager', 'mafia', 'sheriff', 'doctor', 'villager'] as const
      room.game!.players.forEach((player, index) => { player.role = roles[index] })
      room.game!.round = 1
      room.game!.phase = 'night'
      room.game!.phaseId = 'night-1'
      room.game!.phaseStartedAt = f.now()
      room.game!.deadline = f.now() + 45_000
      room.game!.nightActions = {}
      room.mafiaNextAgentAt = f.now() + 500
    })
    await f.service.tick(); await flush()
    await f.refresh(f.first); await f.refresh(bob)
    expect(mediaUpdates.at(-1)).toMatchObject({
      phaseId: 'night-1',
      publishSeatIds: [],
      mafiaPublishSeatIds: [f.first.snapshot.self.seatId],
      stopped: false,
    })

    const stableSnapshot = (snapshot: RoomSnapshot) => JSON.stringify({ ...snapshot, room: { ...snapshot.room, serverTime: 0 } })
    const bobBefore = stableSnapshot(bob.snapshot)
    const sheriffTarget = started.game!.players[3]

    // Non-Mafia cannot emit events on the Mafia night channel.
    expect(await f.service.handleVoiceEvent({
      code: started.code, gameId: started.game!.id, phaseId: 'night-1', channel: 'mafia',
      type: 'human-speaking', seatId: bob.snapshot.self.seatId, speaking: true,
    })).toBe(false)

    // Living human Mafia speaks privately on the Mafia night audio channel.
    const scope = { code: started.code, gameId: started.game!.id, phaseId: 'night-1', channel: 'mafia' as const, seatId: f.first.snapshot.self.seatId }
    expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-speaking', speaking: true })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-caption', text: 'MAFIA_PRIVATE_CAPTION_SENTINEL' })).toBe(true)
    await f.refresh(f.first); await f.refresh(bob)
    expect(f.first.snapshot.self.mafiaSpeakingIds).toEqual([f.first.snapshot.self.seatId])
    expect(f.first.snapshot.self.mafiaCaptions).toEqual([{ seatId: f.first.snapshot.self.seatId, text: 'MAFIA_PRIVATE_CAPTION_SENTINEL' }])
    expect(stableSnapshot(bob.snapshot)).toBe(bobBefore)
    expect(JSON.stringify(bob.snapshot)).not.toContain('MAFIA_PRIVATE_CAPTION_SENTINEL')

    expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-transcript', text: `Let us target ${sheriffTarget.name} tonight.` })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...scope, type: 'human-speaking', speaking: false })).toBe(true)
    await f.refresh(f.first); await f.refresh(bob)
    expect(f.first.snapshot.self.mafiaMessages.at(-1)?.text).toBe(`Let us target ${sheriffTarget.name} tonight.`)
    expect(stableSnapshot(bob.snapshot)).toBe(bobBefore)
    expect(JSON.stringify(bob.snapshot)).not.toContain(sheriffTarget.name + ' tonight')

    // AI Mafia partner replies privately over the Mafia voice channel and follows the human's target.
    f.setTime(f.now() + 1000)
    await f.service.tick(); await flush()
    expect(speeches).toHaveLength(1)
    expect(speeches[0].channel).toBe('mafia')
    expect(speeches[0].text).toContain(sheriffTarget.name)
    expect(await f.service.handleVoiceEvent({ ...speeches[0], type: 'playback-started' })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...speeches[0], type: 'playback-ended', text: speeches[0].text })).toBe(true)
    await f.refresh(f.first); await f.refresh(bob)
    expect(f.first.snapshot.self.mafiaMessages.at(-1)?.text).toBe(speeches[0].text)
    expect(stableSnapshot(bob.snapshot)).toBe(bobBefore)

    // Once Alice locks in her night nomination, AI Mafia partner submits the coordinated target and night advances to dawn.
    expect((await f.command(f.first, { type: 'night', payload: { targetId: sheriffTarget.id } })).status).toBe(200)
    f.setTime(f.now() + 2000)
    await f.service.tick(); await flush()
    await f.service.tick(); await flush()
    const after = (await f.store.read(started.code))!
    expect(after.game!.nightActions[started.game!.players[2].id]).toBe(sheriffTarget.id)
    expect(after.game!.phase).toBe('dawn')
    expect(mediaUpdates.at(-1)?.mafiaPublishSeatIds).toEqual([])

    // Advancing past Dawn into Day 1 Discussion restores public microphones for living humans and resumes AI agent speech.
    f.setTime(after.game!.deadline! + 100)
    await f.service.tick(); await flush()
    const day1 = (await f.store.read(started.code))!
    expect(day1.game!.phase).toBe('discussion')
    expect(day1.game!.round).toBe(1)
    expect(mediaUpdates.at(-1)).toMatchObject({
      phaseId: day1.game!.phaseId,
      publishSeatIds: [f.first.snapshot.self.seatId, bob.snapshot.self.seatId],
      mafiaPublishSeatIds: [],
      stopped: false,
    })

    // Human speech on Day 1 is accepted on the public channel.
    const day1HumanScope = { code: started.code, gameId: started.game!.id, phaseId: day1.game!.phaseId, seatId: f.first.snapshot.self.seatId }
    expect(await f.service.handleVoiceEvent({ ...day1HumanScope, type: 'human-speaking', speaking: true })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...day1HumanScope, type: 'human-transcript', text: 'Tough break overnight. Any leads?' })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...day1HumanScope, type: 'human-speaking', speaking: false })).toBe(true)

    // AI agents promptly speak on Day 1 Discussion over the public voice channel.
    f.setTime(f.now() + 1000)
    await f.service.tick(); await flush()
    const day1Speech = speeches.find((item) => item.phaseId === day1.game!.phaseId)
    expect(day1Speech).toBeDefined()
    expect(day1Speech!.channel ?? 'public').toBe('public')
    expect(await f.service.handleVoiceEvent({ ...day1Speech!, type: 'playback-started' })).toBe(true)
    expect(await f.service.handleVoiceEvent({ ...day1Speech!, type: 'playback-ended', text: day1Speech!.text })).toBe(true)
    await f.refresh(f.first); await f.refresh(bob)
    expect(bob.snapshot.room.transcript.some((event) => event.text === 'Tough break overnight. Any leads?')).toBe(true)
    expect(bob.snapshot.room.transcript.some((event) => event.text === day1Speech!.text)).toBe(true)
    expect(f.errors).toEqual([])
  })

  it('requires a majority vote-call quorum (humans + agents) to end Day discussion early instead of allowing one player to invoke Vote', async () => {
    const f = await fixture({
      agentPolicy: async (observation) => {
        if (observation.phase === 'discussion' && observation.round >= 1) {
          return {
            gameId: observation.gameId,
            phaseId: observation.phaseId,
            decisionWindowId: observation.decisionWindowId,
            observationVersion: observation.observationVersion,
            seatId: observation.seatId,
            action: { type: 'speak' },
            speechIntent: { text: `Seat ${observation.seatId.slice(-4)} ready for the ballot.`, evidenceIds: [], claimKind: 'public-evidence' },
            readyToVote: true,
            source: 'model',
          }
        }
        return deterministicDecision(observation)
      },
    })
    const bob = await f.join()
    const started = await f.begin([f.first, bob])
    // Advance cleanly from role-reveal -> round 0 -> night 1 -> dawn -> Day 1 discussion (all 6 alive, quorum = 4 of 6)
    await f.store.transaction(started.code, (room) => {
      const g = room.game!
      advanceMatch(g, f.now() + 500)  // role-reveal -> round 0
      advanceMatch(g, f.now() + 1000) // round 0 -> night 1
      advanceMatch(g, f.now() + 2000) // night 1 -> dawn
      advanceMatch(g, f.now() + 9000) // dawn -> day 1 discussion
      room.floor = { status: 'idle' }
      room.nextAgentAt = f.now() + 9000
    })
    f.setTime(f.now() + 10_000)
    await f.refresh(f.first); await f.refresh(bob)
    expect(f.first.snapshot.room.phase).toBe('discussion')
    expect(f.first.snapshot.room.round).toBe(1)
    expect(f.first.snapshot.room.voteCallQuorum).toBe(4)

    // Single human (even host!) calling the vote must NOT unilaterally end Day 1 discussion.
    expect((await f.command(f.first, { type: 'advance' })).status).toBe(200)
    await f.refresh(f.first)
    expect(f.first.snapshot.room.phase).toBe('discussion')
    expect(f.first.snapshot.room.voteCallIds).toEqual([f.first.snapshot.self.seatId])

    // Guest human can also call the vote (2 of 4 — still discussion).
    expect((await f.command(bob, { type: 'advance' })).status).toBe(200)
    await f.refresh(bob)
    expect(bob.snapshot.room.phase).toBe('discussion')
    expect(bob.snapshot.room.voteCallIds).toHaveLength(2)

    // Acquire lease + let two agents speak with readyToVote=true -> reaches 4 of 6 quorum -> smoothly advances to Vote!
    for (let i = 0; i < 4; i++) {
      f.setTime(f.now() + 6000)
      await f.service.tick(); await flush()
    }
    await f.refresh(f.first)
    expect(f.first.snapshot.room.phase).toBe('vote')
    expect(f.errors).toEqual([])
  })
})
