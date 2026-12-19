import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import type { IncomingMessage, Server } from 'node:http'
import express, { type Request, type Response } from 'express'
import { WebSocket, WebSocketServer } from 'ws'
import { z } from 'zod'
import {
  addMatchEvent, advanceMatch, canAdvanceEarly, createMultiplayerMatch, GameRuleError,
  hasVoteCallQuorum, legalMatchTargets, submitMatchAction, submitMatchSpeech, submitVoteCall,
} from '../../src/domain/multiplayerEngine.js'
import { rotatePersonaProfiles } from '../../src/domain/personalities.js'
import { ALL_PERSONAS } from '../../src/domain/roster.js'
import type { GamePhase } from '../../src/domain/types.js'
import type { AgentDecision, AgentObservation, BudgetView, RoomCommand, RoomSnapshot, VoiceChannel } from '../../src/shared/rooms.js'
import { createBudgetState, FREE_TEXT_NOTICE, GameBudget, type BudgetPurpose } from '../agents/budget.js'
import { updateSeatMemory } from '../agents/memory.js'
import { deterministicDecision, isBeliefReadyToVote } from '../agents/policy.js'
import type { RoomMember, RoomStore, StoredRoom } from './model.js'
import { isPresent, projectAgentObservation, projectRoom, publicSeats } from './projections.js'
import { MemoryRoomStore, PostgresRoomStore } from './store.js'

export { MemoryRoomStore, PostgresRoomStore, projectAgentObservation, projectRoom }
export type { RoomStore, StoredRoom } from './model.js'

const COOKIE_NAME = 'mafia_guest'
const RESUME_MS = 2 * 60 * 60 * 1000
const EMPTY_ROOM_GRACE_MS = 30_000
const nameSchema = z.string().trim().min(1).max(32).refine(value => !/[\u0000-\u001f\u007f]/.test(value), 'Names cannot contain control characters.')
const avatarSchema = z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/)
const createSchema = z.object({ name: nameSchema, avatarId: avatarSchema, playerCount: z.union([z.literal(6), z.literal(12)]), mode: z.enum(['practice', 'online']), voiceEnabled: z.boolean() }).strict()
const joinSchema = z.object({ code: z.string().trim().min(6).max(8), name: nameSchema, avatarId: avatarSchema }).strict()
const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), payload: z.object({ ready: z.boolean() }).strict() }),
  z.object({ type: z.literal('avatar'), payload: z.object({ avatarId: avatarSchema }).strict() }),
  ...(['start', 'acknowledge', 'advance', 'rematch', 'leave'] as const).map(type => z.object({ type: z.literal(type), payload: z.undefined().optional() })),
  ...(['vote', 'night'] as const).map(type => z.object({ type: z.literal(type), payload: z.object({ targetId: z.string().min(1).max(100) }).strict() })),
  ...(['statement', 'mafia-chat'] as const).map(type => z.object({ type: z.literal(type), payload: z.object({ text: z.string().trim().min(1).max(1200) }).strict() })),
])
const commandSchema = z.object({ commandId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/), gameId: z.string().max(100).nullable(), phaseId: z.string().min(1).max(150) }).and(actionSchema)
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const normalizeCode = (value: string) => value.trim().toUpperCase()
function roomCode() { const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return Array.from(randomBytes(7), n => alphabet[n % alphabet.length]).join('') }
function cookieToken(request: IncomingMessage) {
  const cookie = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1)
  return cookie && /^[a-f0-9]{64}$/.test(cookie) ? cookie : undefined
}
function publicBudget(budget: GameBudget, previous: BudgetView): BudgetView {
  const summary = budget.summary()
  return { ...previous, capUsd: summary.limitMicros / 1e6, spentUsd: summary.spentMicros / 1e6, reservedUsd: summary.reservedMicros / 1e6 }
}
function memberFor(room: StoredRoom, guestHash: string) { return room.members.find(member => member.guestHash === guestHash && !member.leftAt) }
function requireMember(room: StoredRoom, guestHash: string) {
  const member = memberFor(room, guestHash)
  if (!member) throw new GameRuleError('NOT_A_MEMBER', 'Join this room before continuing.')
  return member
}
function memberDisconnectedAt(member: RoomMember, currentTime: number): number | undefined {
  if (member.leftAt) return member.leftAt
  if (member.disconnectedAt !== undefined) return member.disconnectedAt
  if (currentTime - member.lastSeenAt >= 25_000) return member.lastSeenAt + 25_000
  return undefined
}
function emptyRoomDeadline(room: StoredRoom, currentTime: number, graceMs: number): number | undefined {
  const remaining = room.members.filter(member => !member.leftAt)
  if (remaining.length === 0) return currentTime
  if (remaining.some(member => isPresent(member, currentTime))) return undefined
  const lastDisconnectedAt = Math.max(...remaining.map(member => memberDisconnectedAt(member, currentTime) ?? currentTime))
  return lastDisconnectedAt + graceMs
}
function shouldClearRoom(room: StoredRoom, currentTime: number, graceMs: number): boolean {
  const remaining = room.members.filter(member => !member.leftAt)
  if (remaining.length === 0) return true
  const deadline = emptyRoomDeadline(room, currentTime, graceMs)
  return deadline !== undefined && currentTime >= deadline
}

export interface RoomSpeech {
  code: string; roomId: string; gameId: string; phaseId: string; utteranceId: string; seatId: string; text: string; voiceId?: string; channel?: VoiceChannel
}
export interface VoiceEvent {
  code: string; gameId: string; phaseId: string; channel?: VoiceChannel
  type: 'human-speaking' | 'human-caption' | 'human-transcript' | 'playback-started' | 'playback-progress' | 'playback-ended'
  seatId?: string; speaking?: boolean; text?: string; utteranceId?: string
}
export interface RoomServiceOptions {
  store?: RoomStore
  databaseUrl?: string
  clock?: () => number
  allowedOrigins?: string[]
  publicWsUrl?: string
  voiceAvailable?: boolean
  voiceBudgetDecoupled?: boolean
  agentPolicy?: (observation: AgentObservation, options: { signal: AbortSignal; isCurrent: () => boolean }) => Promise<AgentDecision>
  onPhaseChanged?: (event: { code: string; gameId: string; phase: GamePhase; round: number; observations: AgentObservation[] }) => Promise<void> | void
  onPublicSpeech?: (event: { code: string; gameId: string; observation: AgentObservation }) => Promise<void> | void
  onSpeech?: (speech: RoomSpeech) => Promise<void> | void
  onSpeechCancelled?: (event: { code: string; utteranceId?: string; channel?: VoiceChannel }) => Promise<void> | void
  onMediaPermissions?: (event: { code: string; roomId?: string; gameId: string | null; phaseId: string; publishSeatIds: string[]; mafiaPublishSeatIds?: string[]; stopped: boolean }) => Promise<void> | void
  onRoomClosed?: (event: { code: string; gameId: string | null }) => Promise<void> | void
  onError?: (error: unknown) => void
  maxRooms?: number
  emptyRoomGraceMs?: number
}
interface SocketClient { socket: WebSocket; code: string; guestHash: string; seatId: string; lastPong: number }

export function createRoomService(options: RoomServiceOptions = {}) {
  const now = options.clock ?? Date.now
  const emptyRoomGraceMs = options.emptyRoomGraceMs ?? EMPTY_ROOM_GRACE_MS
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL
  const store: RoomStore = options.store ?? (databaseUrl ? new PostgresRoomStore(databaseUrl) : new MemoryRoomStore())
  const router = express.Router()
  router.use(express.json({ limit: '16kb' }))
  const owner = randomUUID()
  const clients = new Set<SocketClient>()
  const pending = new Map<string, { controller: AbortController; phaseId: string; epoch: number; observationVersion: number }>()
  const mediaSignatures = new Map<string, string>()
  const rateCounters = new Map<string, { count: number; until: number }>()
  const origins = new Set(options.allowedOrigins ?? (process.env.ROOM_ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean))
  let timer: ReturnType<typeof setInterval> | undefined
  let ticking = false
  let closed = false
  let lastPingAt = 0
  let nextPurgeAt = 0
  let webSockets: WebSocketServer | undefined
  let attachedServer: Server | undefined
  let upgradeHandler: ((request: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void) | undefined
  const report = (error: unknown) => options.onError?.(error)
  function rateLimit(request: Request, name: string, limit: number, milliseconds: number) {
    const key = `${request.ip ?? request.socket.remoteAddress}:${name}`
    const current = rateCounters.get(key)
    const counter = current && current.until > now() ? current : { count: 0, until: now() + milliseconds }
    counter.count += 1; rateCounters.set(key, counter)
    if (rateCounters.size > 4000) for (const [id, value] of rateCounters) if (value.until <= now()) rateCounters.delete(id)
    if (counter.count > limit) throw new GameRuleError('RATE_LIMITED', 'Please wait a moment before trying again.')
  }
  function checkOrigin(request: IncomingMessage) {
    const origin = request.headers.origin
    if (!origin) return true
    if (origins.has(origin)) return true
    const host = request.headers.host
    return origin === `https://${host}` || origin === `http://${host}`
  }
  function guest(request: Request, response?: Response) {
    let token = cookieToken(request)
    if (!token && response) {
      token = randomBytes(32).toString('hex')
      response.append('Set-Cookie', `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${request.secure || request.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production' ? '; Secure' : ''}`)
    }
    if (!token) throw new GameRuleError('SESSION_REQUIRED', 'Join a room to create your player session.')
    return hash(token)
  }
  function checkRoom(room: StoredRoom | undefined): asserts room is StoredRoom {
    if (!room) throw new GameRuleError('ROOM_NOT_FOUND', 'That room was not found. Check its code.')
    if (room.closed || room.expiresAt <= now()) throw new GameRuleError('ROOM_CLOSED', 'This room has expired.')
  }
  function cancelWork(code: string, phaseOnly?: string) {
    for (const [key, work] of pending) if (key.startsWith(`${code}:`) && (!phaseOnly || work.phaseId === phaseOnly)) { work.controller.abort(); pending.delete(key) }
  }
  // New evidence invalidates a reply still being drafted, never audio already dispatched.
  function cancelDraft(code: string, channel?: VoiceChannel) {
    const keys = channel ? [`${code}:${channel === 'mafia' ? 'mafia-speech' : 'speech'}`] : [`${code}:speech`, `${code}:mafia-speech`]
    for (const key of keys) {
      pending.get(key)?.controller.abort()
      pending.delete(key)
    }
  }
  function cancelSpeech(code: string, utteranceId?: string, channel?: VoiceChannel) {
    cancelDraft(code, channel)
    void Promise.resolve(options.onSpeechCancelled?.({ code, utteranceId, ...(channel ? { channel } : {}) })).catch(report)
  }
  function clearMafiaVoiceState(room: StoredRoom) {
    room.mafiaFloor = { status: 'idle' }
    room.mafiaHumanSpeakingIds = []
    room.mafiaHumanCaptions = {}
    room.mafiaSpeechCounts = {}
    room.mafiaYieldedObservations = {}
    room.mafiaLastHumanSpeechAt = 0
    room.mafiaLastAgentSeatId = undefined
  }
  function broadcastMafia(room: StoredRoom) {
    for (const player of room.game?.players.filter(player => player.alive && player.role === 'mafia') ?? []) {
      broadcast(room, player.id)
    }
  }
  function schedulePurge(at: number) {
    if (at < nextPurgeAt) nextPurgeAt = at
  }
  function cleanupClosedRoom(code: string, room?: StoredRoom) {
    cancelWork(code)
    cancelSpeech(code)
    mediaSignatures.delete(code)
    void Promise.resolve(options.onMediaPermissions?.({
      code,
      roomId: room?.id,
      gameId: room?.game?.id ?? null,
      phaseId: room?.game?.phaseId ?? (room ? `${room.id}:lobby` : 'closed'),
      publishSeatIds: [],
      mafiaPublishSeatIds: [],
      stopped: true,
    })).catch(report)
    void Promise.resolve(options.onRoomClosed?.({ code, gameId: room?.game?.id ?? null })).catch(report)
    for (const client of clients) {
      if (client.code === code && client.socket.readyState === WebSocket.OPEN) {
        client.socket.close(1008, 'Room closed')
      }
    }
  }
  function mediaPermissions(room: StoredRoom) {
    const voiceActive = !room.suspendedAt && room.voiceEnabled && room.budget.mode === 'enhanced'
    const publishSeatIds = room.game?.phase === 'discussion' && voiceActive
      ? room.game.players.filter(player => player.isHuman && player.alive && room.members.some(member => member.id === player.id && !member.proxy && isPresent(member, now()))).map(player => player.id) : []
    const mafiaPublishSeatIds = room.game?.phase === 'night' && voiceActive
      ? room.game.players.filter(player => player.isHuman && player.alive && player.role === 'mafia' && room.members.some(member => member.id === player.id && !member.proxy && isPresent(member, now()))).map(player => player.id) : []
    const phaseId = room.game?.phaseId ?? `${room.id}:lobby`
    const stopped = !!room.suspendedAt || room.budget.mode === 'text' || !room.game || room.game.phase === 'game-over' || !room.members.some(member => isPresent(member, now()))
    const signature = `${room.game?.id}:${phaseId}:${stopped}:${publishSeatIds.join(',')}:${mafiaPublishSeatIds.join(',')}`
    if (mediaSignatures.get(room.code) === signature) return
    mediaSignatures.set(room.code, signature)
    void Promise.resolve(options.onMediaPermissions?.({ code: room.code, roomId: room.id, gameId: room.game?.id ?? null, phaseId, publishSeatIds, mafiaPublishSeatIds, stopped })).catch(report)
  }
  function broadcast(room: StoredRoom, onlySeatId?: string) {
    for (const client of clients) {
      if (client.code !== room.code || (onlySeatId && client.seatId !== onlySeatId) || client.socket.readyState !== WebSocket.OPEN) continue
      if (!memberFor(room, client.guestHash)) { client.socket.close(1008, 'Membership ended'); continue }
      client.socket.send(JSON.stringify({ type: 'snapshot', snapshot: projectRoom(room, client.seatId, now(), !!options.voiceAvailable) }))
    }
    if (!onlySeatId) mediaPermissions(room)
  }
  function touch(room: StoredRoom, member: RoomMember) {
    const wasAbsent = !isPresent(member, now())
    member.lastSeenAt = now(); member.disconnectedAt = undefined
    if (member.proxy) { member.proxy = false; member.controlEpoch += 1; room.revision += 1; cancelWork(room.code) }
    if (wasAbsent) room.revision += 1
    if (room.suspendedAt) {
      if (room.game && room.game.deadline !== null) room.game.deadline = now() + Math.max(0, room.remainingMs ?? 0)
      room.suspendedAt = undefined; room.remainingMs = undefined; room.revision += 1; room.nextAgentAt = now() + 1000
    }
    room.expiresAt = now() + (room.game ? RESUME_MS : 30 * 60_000)
  }
  async function authorize(request: Request, rawCode: string) {
    const code = normalizeCode(rawCode)
    const guestHash = guest(request)
    const result = await store.transaction(code, room => { checkRoom(room); const member = requireMember(room, guestHash); touch(room, member); return member.id })
    checkRoom(result?.room)
    const snapshot = projectRoom(result.room, result!.value, now(), !!options.voiceAvailable)
    broadcast(result.room)
    return { seatId: result!.value, snapshot }
  }
  function route(handler: (request: Request, response: Response) => Promise<void>) {
    return (request: Request, response: Response) => {
      response.setHeader('Cache-Control', 'no-store')
      if (!checkOrigin(request)) { response.status(403).json({ error: 'This origin is not allowed.', code: 'ORIGIN_DENIED' }); return }
      void handler(request, response).catch(error => {
        if (error instanceof GameRuleError) {
          const status = ['SESSION_REQUIRED', 'NOT_A_MEMBER', 'NOT_HOST', 'ORIGIN_DENIED'].includes(error.code) ? 403 : error.code === 'ROOM_NOT_FOUND' ? 404 : error.code === 'RATE_LIMITED' ? 429 : error.code === 'ROOM_CLOSED' ? 410 : 409
          response.status(status).json({ error: error.message, code: error.code })
        } else if (error instanceof z.ZodError) response.status(400).json({ error: 'Check the supplied room details.', code: 'INVALID_REQUEST' })
        else { report(error); response.status(503).json({ error: 'The room service is temporarily unavailable.', code: 'SERVICE_UNAVAILABLE' }) }
      })
    }
  }
  router.post('/', route(async (request, response) => {
    rateLimit(request, 'create', 10, 60 * 60_000)
    const input = createSchema.parse(request.body)
    if (input.mode === 'online' && process.env.NODE_ENV === 'production' && !databaseUrl && !options.store) throw new GameRuleError('PERSISTENCE_REQUIRED', 'Online rooms need the persistent room service.')
    const guestHash = guest(request, response)
    const active = await store.list(now())
    if (active.length >= (options.maxRooms ?? 100)) throw new GameRuleError('ROOM_LIMIT', 'All tables are currently occupied. Try again shortly.')
    if (active.filter(room => room.members.some(member => member.guestHash === guestHash && !member.leftAt)).length >= 3) throw new GameRuleError('ROOM_LIMIT', 'Leave an existing room before creating another.')
    const member: RoomMember = { id: `human-${randomUUID()}`, guestHash, name: input.name, avatarId: input.avatarId, joinedAt: now(), ready: false, lastSeenAt: now(), proxy: false, controlEpoch: 0 }
    let room: StoredRoom
    do {
      room = { schemaVersion: 1, id: randomUUID(), code: roomCode(), revision: 1, hostId: member.id, createdAt: now(), expiresAt: now() + 30 * 60_000,
        mode: input.mode, playerCount: input.playerCount, voiceEnabled: input.voiceEnabled, agentNameSeed: randomInt(1, 0x7fffffff), members: [member], game: null,
        floor: { status: 'idle' }, humanSpeakingIds: [], coordinatorEpoch: 0, nextAgentAt: 0, lastHumanSpeechAt: 0,
        speechCounts: {}, observationVersions: {}, budgetState: createBudgetState(),
        budget: { capUsd: 3, spentUsd: 0, reservedUsd: 0, mode: 'enhanced' }, commandReceipts: {},
        publicBudget: { capUsd: 3, spentUsd: 0, reservedUsd: 0, mode: 'enhanced' },
      }
    } while (!await store.create(room))
    response.status(201).json(projectRoom(room, member.id, now(), !!options.voiceAvailable))
  }))
  router.post('/join', route(async (request, response) => {
    rateLimit(request, 'join', 30, 10 * 60_000)
    const input = joinSchema.parse(request.body)
    const guestHash = guest(request, response)
    const result = await store.transaction(normalizeCode(input.code), room => {
      checkRoom(room)
      const current = memberFor(room, guestHash) ?? (room.game ? room.members.find(member => member.guestHash === guestHash) : undefined)
      if (current) { current.leftAt = undefined; touch(room, current); return current.id }
      if (room.mode === 'practice') throw new GameRuleError('PRACTICE_PRIVATE', 'Practice is a solo table. Create an online room to play together.')
      if (room.game) throw new GameRuleError('GAME_STARTED', 'This game has started. Rejoin with your original player session.')
      const members = room.members.filter(member => !member.leftAt)
      if (members.length >= room.playerCount - 1) throw new GameRuleError('ROOM_FULL', 'This table is full; one seat is reserved for an agent.')
      if (members.some(member => member.name.toLowerCase() === input.name.toLowerCase())) throw new GameRuleError('NAME_TAKEN', 'Choose a different display name for this table.')
      const member: RoomMember = { id: `human-${randomUUID()}`, guestHash, name: input.name, avatarId: input.avatarId, joinedAt: now(), ready: false, lastSeenAt: now(), proxy: false, controlEpoch: 0 }
      room.members.push(member); room.revision += 1; room.expiresAt = now() + 30 * 60_000
      return member.id
    })
    checkRoom(result?.room); broadcast(result.room)
    response.json(projectRoom(result.room, result!.value, now(), !!options.voiceAvailable))
  }))
  router.get('/:code', route(async (request, response) => { rateLimit(request, 'read', 300, 60_000); response.json((await authorize(request, String(request.params.code))).snapshot) }))
  router.post('/:code/ticket', route(async (request, response) => {
    rateLimit(request, 'ticket', 60, 60_000)
    const code = normalizeCode(String(request.params.code)); await authorize(request, code)
    const ticket = randomBytes(32).toString('hex')
    await store.ticket(hash(ticket), { code, guestHash: guest(request), expiresAt: now() + 60_000 })
    response.json({ ticket, ...((options.publicWsUrl ?? process.env.ROOM_PUBLIC_WS_URL) ? { wsUrl: options.publicWsUrl ?? process.env.ROOM_PUBLIC_WS_URL } : {}) })
  }))

  async function applyCommand(code: string, guestHash: string, command: RoomCommand) {
    let wasPublic = command.type !== 'night' && command.type !== 'mafia-chat'
    let cancelledUtterance: string | undefined
    let cancelledMafiaUtterance: string | undefined
    let becameSuspended = false
    const result = await store.transaction(code, room => {
      checkRoom(room); const member = requireMember(room, guestHash)
      if (command.type !== 'leave') touch(room, member)
      const receiptId = `${member.id}:${command.commandId}`
      if (room.commandReceipts[receiptId]) return member.id
      if (command.type !== 'leave' && (command.gameId !== (room.game?.id ?? null) || command.phaseId !== (room.game?.phaseId ?? `${room.id}:lobby`))) {
        throw new GameRuleError('STALE_PHASE', 'The phase changed. Your table has been refreshed; choose again.')
      }
      if (room.game?.deadline != null && now() >= room.game.deadline && ['acknowledge', 'vote', 'night', 'statement', 'mafia-chat'].includes(command.type)) {
        throw new GameRuleError('PHASE_ENDED', 'This phase has ended. Wait for the next phase.')
      }
      const view = projectRoom(room, member.id, now(), !!options.voiceAvailable)
      const game = room.game
      if (command.type === 'ready') {
        if (!view.self.capabilities.ready) throw new GameRuleError('WRONG_PHASE', 'Readiness is only available in the lobby.')
        member.ready = command.payload.ready
      } else if (command.type === 'avatar') {
        if (game) throw new GameRuleError('WRONG_PHASE', 'Your creature can only be changed in the lobby.')
        member.avatarId = command.payload.avatarId
      } else if (command.type === 'start') {
        if (!view.self.capabilities.start) throw new GameRuleError('NOT_READY', 'The host can start once everyone is ready.')
        const personas = rotatePersonaProfiles(ALL_PERSONAS, randomInt(1, 0x7fffffff))
        const seats = publicSeats(room, now()).map(seat => {
          const persona = !seat.isHuman ? personas.find(item => `agent-${item.id}` === seat.id) : undefined
          return { id: seat.id, name: seat.name, avatarId: seat.avatarId, color: seat.color, isHuman: seat.isHuman,
            ...(persona ? { personality: persona.personality, voiceId: persona.voice.voiceId } : {}) }
        })
        room.game = createMultiplayerMatch({ id: randomUUID(), roleSeed: randomBytes(32).toString('hex'), seats, now: now() })
        clearMafiaVoiceState(room)
        room.nextAgentAt = now() + 500; room.expiresAt = now() + RESUME_MS
      } else if (command.type === 'acknowledge') {
        if (!view.self.capabilities.acknowledge) throw new GameRuleError('WRONG_PHASE', 'Your role has already been acknowledged.')
        game!.acknowledged.push(member.id)
      } else if (command.type === 'advance') {
        if (!game || game.phase !== 'discussion') {
          throw new GameRuleError('WRONG_PHASE', 'You can only call the vote during discussion.')
        }
        if (game.round === 0) {
          if (member.id !== room.hostId) {
            throw new GameRuleError('WRONG_PHASE', 'Only the host can start Night 1 during opening discussion.')
          }
          cancelledUtterance = room.floor.utteranceId
          cancelledMafiaUtterance = room.mafiaFloor?.utteranceId
          advanceMatch(game, now()); cancelWork(room.code); room.floor = { status: 'idle' }; room.humanSpeakingIds = []; room.humanCaptions = {}
          clearMafiaVoiceState(room)
          room.mafiaNextAgentAt = now() + 2500
          room.nextAgentAt = now() + 500; room.speechCounts = {}; room.yieldedObservations = {}
        } else {
          // P2-3 Option A: any living player calls the vote toward majority quorum; no single player ends Day unilaterally.
          const actor = game.players.find(player => player.id === member.id)
          if (!actor?.alive) throw new GameRuleError('WRONG_PHASE', 'Only living players can call the vote during discussion.')
          submitVoteCall(game, member.id)
          if (hasVoteCallQuorum(game) && room.floor.status === 'idle' && !room.humanSpeakingIds.length) {
            cancelledUtterance = room.floor.utteranceId
            cancelledMafiaUtterance = room.mafiaFloor?.utteranceId
            advanceMatch(game, now()); cancelWork(room.code); room.floor = { status: 'idle' }; room.humanSpeakingIds = []; room.humanCaptions = {}
            clearMafiaVoiceState(room)
            room.nextAgentAt = now() + 500; room.speechCounts = {}; room.yieldedObservations = {}
          }
        }
      } else if (command.type === 'vote' || command.type === 'night') {
        if (!view.self.capabilities[command.type]) throw new GameRuleError('ACTION_UNAVAILABLE', 'That action is not available now.')
        submitMatchAction(game!, member.id, command.type, command.payload.targetId)
        wasPublic = command.type === 'vote'
      } else if (command.type === 'statement' || command.type === 'mafia-chat') {
        if (!game) throw new GameRuleError('CANNOT_SPEAK', 'Wait for the game to begin before speaking.')
        submitMatchSpeech(game, member.id, command.payload.text, now(), command.type === 'mafia-chat')
        wasPublic = command.type === 'statement'
        if (wasPublic) {
          room.lastHumanSpeechAt = now()
          if (room.floor.status === 'idle') room.nextAgentAt = now() + 400
        } else {
          room.mafiaLastHumanSpeechAt = now()
          if ((room.mafiaFloor?.status ?? 'idle') === 'idle') room.mafiaNextAgentAt = now() + 400
        }
      } else if (command.type === 'rematch') {
        if (!view.self.capabilities.rematch) throw new GameRuleError('NOT_HOST', 'Only the host can prepare the rematch after the game.')
        cancelWork(code); room.game = null; room.agentNameSeed = randomInt(1, 0x7fffffff); room.floor = { status: 'idle' }; room.humanSpeakingIds = []; room.humanCaptions = {}
        clearMafiaVoiceState(room)
        room.members = room.members.filter(item => !item.leftAt)
        room.members.forEach(item => { item.ready = false; item.proxy = false; item.controlEpoch += 1 })
        room.budgetState = createBudgetState(); room.budget = { capUsd: 3, spentUsd: 0, reservedUsd: 0, mode: 'enhanced' }
        room.publicBudget = { ...room.budget }; room.pendingSpeeches = {}
        room.agentRuntimeState = undefined; room.speechCounts = {}; room.yieldedObservations = {}; room.lastAgentSeatId = undefined; room.expiresAt = now() + 30 * 60_000
      } else if (command.type === 'leave') {
        member.leftAt = now(); member.disconnectedAt = now(); member.proxy = !!game; member.controlEpoch += 1
        room.humanSpeakingIds = room.humanSpeakingIds.filter(id => id !== member.id)
        if (room.humanCaptions) delete room.humanCaptions[member.id]
        if (room.mafiaHumanSpeakingIds) room.mafiaHumanSpeakingIds = room.mafiaHumanSpeakingIds.filter(id => id !== member.id)
        if (room.mafiaHumanCaptions) delete room.mafiaHumanCaptions[member.id]
        if (room.hostId === member.id) {
          const remaining = room.members.filter(item => !item.leftAt)
          const nextHost = remaining.filter(item => isPresent(item, now())).sort((a, b) => a.joinedAt - b.joinedAt)[0]
            ?? remaining.sort((a, b) => a.joinedAt - b.joinedAt)[0]
          if (nextHost) room.hostId = nextHost.id
        }
        if (shouldClearRoom(room, now(), emptyRoomGraceMs)) {
          cancelledUtterance = room.floor.utteranceId
          cancelledMafiaUtterance = room.mafiaFloor?.utteranceId
          room.closed = true
        } else if (!room.members.some(item => isPresent(item, now()))) {
          const graceDeadline = emptyRoomDeadline(room, now(), emptyRoomGraceMs)
          if (graceDeadline !== undefined) room.expiresAt = Math.min(room.expiresAt, graceDeadline)
          if (game && !room.suspendedAt) {
            becameSuspended = true
            room.suspendedAt = now(); room.remainingMs = Math.max(0, (game.deadline ?? now()) - now())
            cancelledUtterance = room.floor.utteranceId; cancelledMafiaUtterance = room.mafiaFloor?.utteranceId
            room.floor = { status: 'idle' }; room.humanSpeakingIds = []; room.humanCaptions = {}
            clearMafiaVoiceState(room)
          }
        }
      }
      if (wasPublic) room.revision += 1
      room.commandReceipts[receiptId] = { gameId: command.gameId, phaseId: command.phaseId }
      const receiptKeys = Object.keys(room.commandReceipts)
      if (receiptKeys.length > 2000) for (const key of receiptKeys.slice(0, receiptKeys.length - 2000)) delete room.commandReceipts[key]
      return member.id
    })
    if (!result) throw new GameRuleError('ROOM_NOT_FOUND', 'This room was not found.')
    if (result.room.closed) {
      cleanupClosedRoom(code, result.room)
      return projectRoom(result.room, result.value, now(), !!options.voiceAvailable)
    }
    if (command.type !== 'leave') checkRoom(result.room)
    schedulePurge(result.room.expiresAt)
    if (command.type === 'statement' && result.room.floor.status === 'idle') cancelDraft(code, 'public')
    if (command.type === 'mafia-chat' && (result.room.mafiaFloor?.status ?? 'idle') === 'idle') cancelDraft(code, 'mafia')
    if (cancelledUtterance || becameSuspended) {
      cancelSpeech(code, cancelledUtterance, becameSuspended ? undefined : 'public')
      if (becameSuspended) cancelWork(code)
    }
    if (cancelledMafiaUtterance && !becameSuspended) cancelSpeech(code, cancelledMafiaUtterance, 'mafia')
    if (wasPublic) broadcast(result.room)
    else if (command.type === 'mafia-chat') broadcastMafia(result.room)
    else broadcast(result.room, result!.value)
    if (command.type === 'statement' && result.room.game && options.onPublicSpeech) {
      const bot = result.room.game.players.find((p) => p.alive && !p.isHuman)
      if (bot) void Promise.resolve(options.onPublicSpeech({ code: result.room.code, gameId: result.room.game.id, observation: projectAgentObservation(result.room, bot.id, now()) })).catch(report)
    }
    return projectRoom(result.room, result!.value, now(), !!options.voiceAvailable)
  }
  router.post('/:code/commands', route(async (request, response) => {
    rateLimit(request, 'commands', 100, 60_000)
    const command = commandSchema.parse(request.body) as RoomCommand
    response.json(await applyCommand(normalizeCode(String(request.params.code)), guest(request), command))
  }))

  function basicDecision(observation: AgentObservation): AgentDecision {
    return deterministicDecision(observation)
  }
  async function launchAgent(room: StoredRoom, seatId: string, speaking: boolean, leaseEpoch: number, channel: VoiceChannel = 'public') {
    const mafiaSpeech = speaking && channel === 'mafia'
    const key = `${room.code}:${speaking ? (mafiaSpeech ? 'mafia-speech' : 'speech') : seatId}`
    if (pending.has(key) || !room.game) return
    const observation = projectAgentObservation(room, seatId, now(), mafiaSpeech ? { channel: 'mafia' } : undefined)
    const memberEpoch = room.members.find(member => member.id === seatId)?.controlEpoch ?? 0
    const controller = new AbortController()
    const work = { controller, phaseId: observation.phaseId, epoch: leaseEpoch, observationVersion: observation.observationVersion }
    pending.set(key, work)
    let timedOut = false
    const isCurrent = () => pending.get(key) === work && !controller.signal.aborted && (observation.deadline === null || now() < observation.deadline)
    const timeout = setTimeout(() => { timedOut = true; controller.abort() }, speaking ? 8_000 : 16_000)
    timeout.unref?.()
    try {
      let decision: AgentDecision
      try {
        decision = options.agentPolicy && room.budget.mode === 'enhanced'
          ? await options.agentPolicy(observation, { signal: controller.signal, isCurrent }) : basicDecision(observation)
      } catch (error) {
        if (controller.signal.aborted) {
          if (speaking || !timedOut || pending.get(key) !== work || (observation.deadline !== null && now() >= observation.deadline)) return
          decision = basicDecision(observation)
        } else {
          report(error); decision = basicDecision(observation)
        }
      }
      if (!timedOut && !isCurrent()) return
      if (timedOut && (pending.get(key) !== work || (observation.deadline !== null && now() >= observation.deadline))) return
      const result = await store.transaction(room.code, current => {
        const game = current.game
        if (!game || game.id !== observation.gameId || game.phaseId !== observation.phaseId || current.coordinatorEpoch !== leaseEpoch || current.suspendedAt || (game.deadline !== null && now() >= game.deadline)) return undefined
        const actor = game.players.find(player => player.id === seatId)
        const member = current.members.find(item => item.id === seatId)
        if (!actor?.alive || (actor.isHuman && !member?.proxy) || (member?.controlEpoch ?? 0) !== memberEpoch) return undefined
        const fresh = projectAgentObservation(current, seatId, now(), mafiaSpeech ? { channel: 'mafia' } : undefined)
        if (fresh.observationVersion !== observation.observationVersion || decision.gameId !== game.id || decision.phaseId !== game.phaseId || decision.seatId !== seatId || decision.decisionWindowId !== observation.decisionWindowId || decision.observationVersion !== observation.observationVersion) return undefined
        if (mafiaSpeech) {
          if (actor.role !== 'mafia' || game.phase !== 'night' || current.mafiaHumanSpeakingIds?.length || now() - (current.mafiaLastHumanSpeechAt ?? 0) < 400 || (current.mafiaFloor?.status ?? 'idle') !== 'idle') return undefined
          const text = decision.action.type === 'speak' ? decision.speechIntent?.text.trim().slice(0, 1200) : undefined
          if (!text) {
            current.mafiaYieldedObservations ??= {}
            current.mafiaYieldedObservations[seatId] = observation.observationVersion
            current.mafiaNextAgentAt = now()
            return undefined
          }
          if (current.mafiaYieldedObservations) delete current.mafiaYieldedObservations[seatId]
          const utteranceId = randomUUID()
          const voice = options.voiceAvailable && current.voiceEnabled && current.budget.mode === 'enhanced'
          if (voice) {
            current.pendingSpeeches ??= {}
            current.pendingSpeeches[utteranceId] = { gameId: game.id, phaseId: game.phaseId, round: game.round, seatId, text, createdAt: now(), channel: 'mafia' }
          } else submitMatchSpeech(game, seatId, text, now(), true)
          current.mafiaFloor = { status: voice ? 'preparing' : 'speaking', speakerId: seatId, utteranceId, ...(!voice ? { caption: text } : {}) }
          current.mafiaSpeechCounts ??= {}
          current.mafiaSpeechCounts[seatId] = (current.mafiaSpeechCounts[seatId] ?? 0) + 1
          current.mafiaLastAgentSeatId = seatId
          current.mafiaNextAgentAt = now() + (voice ? 25_000 : 5000)
          return { code: current.code, roomId: current.id, gameId: game.id, phaseId: game.phaseId, utteranceId, seatId, text, voiceId: actor.voiceId, channel: 'mafia' as const } satisfies RoomSpeech
        }
        if (speaking) {
          if (current.humanSpeakingIds.length || now() - current.lastHumanSpeechAt < 400 || game.phase !== 'discussion') return undefined
          const addedVoteCall = game.round >= 1 && decision.readyToVote ? submitVoteCall(game, seatId) : false
          const text = decision.action.type === 'speak' ? decision.speechIntent?.text.trim().slice(0, 1200) : undefined
          if (!text) {
            current.yieldedObservations ??= {}
            current.yieldedObservations[seatId] = observation.observationVersion
            current.nextAgentAt = now()
            if (addedVoteCall) current.revision += 1
            return undefined
          }
          if (current.yieldedObservations) delete current.yieldedObservations[seatId]
          const utteranceId = randomUUID()
          const voice = options.voiceAvailable && current.voiceEnabled && current.budget.mode === 'enhanced'
          if (voice) {
            current.pendingSpeeches ??= {}
            current.pendingSpeeches[utteranceId] = { gameId: game.id, phaseId: game.phaseId, round: game.round, seatId, text, createdAt: now(), channel: 'public' }
          } else submitMatchSpeech(game, seatId, text, now())
          current.floor = { status: voice ? 'preparing' : 'speaking', speakerId: seatId, utteranceId, ...(!voice ? { caption: text } : {}) }
          current.speechCounts[seatId] = (current.speechCounts[seatId] ?? 0) + 1; current.lastAgentSeatId = seatId
          current.nextAgentAt = now() + (options.voiceAvailable && current.voiceEnabled && current.budget.mode === 'enhanced' ? 25_000 : 5000)
          current.revision += 1
          return { code: current.code, roomId: current.id, gameId: game.id, phaseId: game.phaseId, utteranceId, seatId, text, voiceId: actor.voiceId } satisfies RoomSpeech
        }
        const kind = game.phase === 'night' ? 'night' : 'vote'
        if (game.phase !== 'night' && game.phase !== 'vote') return undefined
        if (seatId in (kind === 'night' ? game.nightActions : game.ballots)) return undefined
        const targetId = decision.action.type === kind ? decision.action.targetId ?? null : null
        submitMatchAction(game, seatId, kind, targetId)
        if (kind === 'vote') current.revision += 1
        return undefined
      })
      if (!result) return
      if (mafiaSpeech) {
        if (result.value) broadcastMafia(result.room)
      } else if (speaking || result.room.game?.phase === 'vote') broadcast(result.room)
      if (speaking && !mafiaSpeech && result.value && result.room.game && options.onPublicSpeech && !(options.voiceAvailable && result.room.voiceEnabled && result.room.budget.mode === 'enhanced')) {
        void Promise.resolve(options.onPublicSpeech({ code: result.room.code, gameId: result.room.game.id, observation: projectAgentObservation(result.room, seatId, now()) })).catch(report)
      }
      if (result.value && options.voiceAvailable && result.room.voiceEnabled && result.room.budget.mode === 'enhanced') {
        try { await options.onSpeech?.(result.value) } catch (error) { report(error); await degradeRoom(room.code, observation.gameId, 'Voice is unavailable — continuing with free text bots.') }
      }
    } catch (error) { report(error) }
    finally { clearTimeout(timeout); if (pending.get(key) === work) pending.delete(key) }
  }
  async function tickRoom(before: StoredRoom) {
    const lease = await store.lease(before.code, owner, now(), 15_000)
    if (!lease) return
    let cancelledUtterance: string | undefined
    let cancelledMafiaUtterance: string | undefined
    let mafiaChanged = false
    const result = await store.transaction(before.code, room => {
      if (room.closed || room.expiresAt <= now()) { room.closed = true; return }
      if (before.coordinatorEpoch !== lease.epoch) {
        room.coordinatorEpoch = lease.epoch; room.floor = { status: 'idle' }; room.humanSpeakingIds = []; room.humanCaptions = {}; room.nextAgentAt = now() + 1000
        clearMafiaVoiceState(room)
        const budget = new GameBudget(room.budgetState); budget.recoverInFlight(); room.budgetState = budget.snapshot(); room.budget = publicBudget(budget, room.budget)
        room.revision += 1
      }
      for (const member of room.members) {
        if (!member.leftAt && !member.disconnectedAt && now() - member.lastSeenAt >= 25_000) { member.disconnectedAt = member.lastSeenAt + 25_000; room.revision += 1 }
        if (room.game && member.disconnectedAt && now() - member.disconnectedAt >= 90_000 && !member.proxy) { member.proxy = true; member.controlEpoch += 1; room.revision += 1 }
      }
      if (shouldClearRoom(room, now(), emptyRoomGraceMs)) {
        cancelledUtterance = room.floor.utteranceId
        cancelledMafiaUtterance = room.mafiaFloor?.utteranceId
        room.closed = true
        return
      }
      const host = room.members.find(member => member.id === room.hostId)
      const present = room.members.filter(member => isPresent(member, now()))
      if ((!host || host.leftAt || (host.disconnectedAt && now() - host.disconnectedAt >= 30_000)) && present.length) { room.hostId = present.sort((a, b) => a.joinedAt - b.joinedAt)[0].id; room.revision += 1 }
      if (!present.length) {
        const graceDeadline = emptyRoomDeadline(room, now(), emptyRoomGraceMs)
        if (graceDeadline !== undefined) room.expiresAt = Math.min(room.expiresAt, graceDeadline)
        if (room.game && !room.suspendedAt) {
          room.suspendedAt = now(); room.remainingMs = Math.max(0, (room.game.deadline ?? now()) - now())
          cancelledUtterance = room.floor.utteranceId; cancelledMafiaUtterance = room.mafiaFloor?.utteranceId
          room.floor = { status: 'idle' }; room.humanSpeakingIds = []; room.humanCaptions = {}; clearMafiaVoiceState(room); room.revision += 1
        }
        return
      }
      if (room.suspendedAt || !room.game) return
      for (const [id, speech] of Object.entries(room.pendingSpeeches ?? {})) if (now() - speech.createdAt > 120_000) delete room.pendingSpeeches![id]
      const game = room.game
      if (room.floor.status !== 'idle' && now() >= room.nextAgentAt) { cancelledUtterance = room.floor.utteranceId; room.floor = { status: 'idle' }; room.revision += 1 }
      const earlyAdvanceDelayMs = game.phase === 'night' ? 1500 : game.phase === 'discussion' ? 1200 : 3000
      const canEarlyAdvanceNow = canAdvanceEarly(game)
        && now() - game.phaseStartedAt >= earlyAdvanceDelayMs
        && (game.phase !== 'discussion' || (room.floor.status === 'idle' && !room.humanSpeakingIds.length))
      if ((game.deadline !== null && now() >= game.deadline) || canEarlyAdvanceNow) {
        cancelledUtterance = room.floor.utteranceId
        cancelledMafiaUtterance = room.mafiaFloor?.utteranceId
        advanceMatch(game, now()); room.publicBudget = { ...room.budget }; room.floor = { status: 'idle' }; room.humanSpeakingIds = []; room.humanCaptions = {}; clearMafiaVoiceState(room)
        if (game.phase === 'night') room.mafiaNextAgentAt = now() + 2500
        room.nextAgentAt = now() + 800; room.speechCounts = {}; room.yieldedObservations = {}; room.revision += 1
        cancelWork(room.code)
      }
      if ((room.mafiaFloor?.status ?? 'idle') !== 'idle' && now() >= (room.mafiaNextAgentAt ?? 0)) {
        cancelledMafiaUtterance = room.mafiaFloor?.utteranceId
        room.mafiaFloor = { status: 'idle' }
        mafiaChanged = true
      }
      const authorized = new Set(game.players.filter(player => player.alive && player.isHuman && present.some(member => member.id === player.id && !member.proxy)).map(player => player.id))
      room.humanSpeakingIds = room.humanSpeakingIds.filter(id => authorized.has(id))
      for (const id of Object.keys(room.humanCaptions ?? {})) if (!authorized.has(id)) delete room.humanCaptions![id]
      const authorizedMafia = game.phase === 'night'
        ? new Set(game.players.filter(player => player.alive && player.isHuman && player.role === 'mafia' && present.some(member => member.id === player.id && !member.proxy)).map(player => player.id))
        : new Set<string>()
      if (room.mafiaHumanSpeakingIds?.length) {
        const filtered = room.mafiaHumanSpeakingIds.filter(id => authorizedMafia.has(id))
        if (filtered.length !== room.mafiaHumanSpeakingIds.length) { room.mafiaHumanSpeakingIds = filtered; mafiaChanged = true }
      }
      for (const id of Object.keys(room.mafiaHumanCaptions ?? {})) {
        if (!authorizedMafia.has(id)) { delete room.mafiaHumanCaptions![id]; mafiaChanged = true }
      }
    })
    if (!result) return
    const room = result.room
    if (room.closed) { cleanupClosedRoom(room.code, room); return }
    schedulePurge(room.expiresAt)
    const becameSuspended = !before.suspendedAt && Boolean(room.suspendedAt)
    if (cancelledUtterance || becameSuspended) { cancelSpeech(room.code, cancelledUtterance, becameSuspended ? undefined : 'public'); if (becameSuspended) cancelWork(room.code) }
    if (cancelledMafiaUtterance && !becameSuspended) cancelSpeech(room.code, cancelledMafiaUtterance, 'mafia')
    if (room.revision !== before.revision) broadcast(room)
    else if (mafiaChanged) broadcastMafia(room)
    if (!room.game || room.suspendedAt || room.game.phase === 'game-over') return
    const actors = room.game.players.filter(player => player.alive && (!player.isHuman || room.members.find(member => member.id === player.id)?.proxy))
    if (options.onPhaseChanged && before.game?.phaseId !== room.game.phaseId && (room.game.phase === 'dawn' || room.game.phase === 'verdict')) {
      // P2-2 Option B: at Dawn reflect for all living bots; at Verdict reflect only for Night-active roles (skip Villagers).
      const reflectActors = room.game.phase === 'verdict' ? actors.filter((actor) => actor.role !== 'villager') : actors
      const observations = reflectActors.map((actor) => projectAgentObservation(room, actor.id, now()))
      if (observations.length) {
        void Promise.resolve(options.onPhaseChanged({ code: room.code, gameId: room.game.id, phase: room.game.phase, round: room.game.round, observations })).catch(report)
      }
    }
    if (room.game.phase === 'night' || room.game.phase === 'vote') {
      const presentMembers = room.members.filter(member => isPresent(member, now()))
      const livingHumanMafia = room.game.phase === 'night'
        ? room.game.players.filter(player => player.alive && player.isHuman && player.role === 'mafia' && presentMembers.some(member => member.id === player.id && !member.proxy))
        : []
      const mafiaCoordinating = room.game.phase === 'night'
        && livingHumanMafia.length > 0
        && livingHumanMafia.some(player => !(player.id in room.game!.nightActions))
        && (room.game.deadline === null || room.game.deadline - now() > 12_000)
      for (const actor of actors) {
        const type = room.game.phase
        if (type === 'night' && actor.role === 'villager') continue
        if (type === 'night' && actor.role === 'mafia' && mafiaCoordinating) continue
        if (!(actor.id in (type === 'night' ? room.game.nightActions : room.game.ballots))) void launchAgent(room, actor.id, false, lease.epoch)
      }
      if (
        mafiaCoordinating
        && !(room.mafiaHumanSpeakingIds?.length)
        && (room.mafiaFloor?.status ?? 'idle') === 'idle'
        && now() >= (room.mafiaNextAgentAt ?? 0)
        && now() - (room.mafiaLastHumanSpeechAt ?? 0) >= 400
      ) {
        const mafiaActors = actors.filter(actor => actor.role === 'mafia')
        const ordered = mafiaActors
          .filter(actor => room.mafiaYieldedObservations?.[actor.id] !== projectAgentObservation(room, actor.id, now(), { channel: 'mafia' }).observationVersion)
          .sort((a, b) => (room.mafiaSpeechCounts?.[a.id] ?? 0) - (room.mafiaSpeechCounts?.[b.id] ?? 0) || a.id.localeCompare(b.id))
        if (ordered[0]) void launchAgent(room, ordered[0].id, true, lease.epoch, 'mafia')
      }
    } else if (room.game.phase === 'discussion' && !canAdvanceEarly(room.game) && !room.humanSpeakingIds.length && room.floor.status === 'idle' && now() >= room.nextAgentAt && now() - room.lastHumanSpeechAt >= 400) {
      const lastHuman = [...room.game.events].reverse().find(event => event.audience === 'public' && event.speakerId && room.game!.players.some(player => player.id === event.speakerId && player.isHuman))
      const ordered = actors.filter(actor => room.yieldedObservations?.[actor.id] !== projectAgentObservation(room, actor.id, now()).observationVersion).sort((a, b) => {
        const direct = Number(!!lastHuman?.text.toLowerCase().includes(b.name.toLowerCase().split(' ')[0])) - Number(!!lastHuman?.text.toLowerCase().includes(a.name.toLowerCase().split(' ')[0]))
        return (a.id !== room.lastAgentSeatId && b.id !== room.lastAgentSeatId ? direct : 0) || (room.speechCounts[a.id] ?? 0) - (room.speechCounts[b.id] ?? 0) || a.id.localeCompare(b.id)
      })
      if (ordered[0]) void launchAgent(room, ordered[0].id, true, lease.epoch)
      else if (room.game.round >= 1) {
        // When every living bot has yielded and the table stays quiet, let ready bots register vote calls toward quorum.
        const lastSpeechAt = [...room.game.events].reverse().find(e => e.audience === 'public' && e.kind === 'speech' && e.round === room.game!.round)?.createdAt ?? room.game.phaseStartedAt
        if (now() - lastSpeechAt >= 8_000 && now() - room.game.phaseStartedAt >= 20_000) {
          const readyIds = actors
            .filter(actor => !(room.game!.voteCalls ?? []).includes(actor.id))
            .filter(actor => {
              const obs = projectAgentObservation(room, actor.id, now())
              return isBeliefReadyToVote(obs, updateSeatMemory(obs), true)
            })
            .map(actor => actor.id)
          if (readyIds.length) {
            const updated = await store.transaction(room.code, current => {
              const g = current.game
              if (!g || g.phaseId !== room.game!.phaseId || g.phase !== 'discussion' || g.round < 1) return false
              let changed = false
              for (const id of readyIds) if (submitVoteCall(g, id)) changed = true
              if (changed) current.revision += 1
              return changed
            })
            if (updated?.value) broadcast(updated.room)
          }
        }
      }
    }
  }
  async function purgeExpiredRooms() {
    const purged = await store.purgeExpired(now())
    for (const code of purged) cleanupClosedRoom(code)
    nextPurgeAt = now() + 60_000
  }
  async function tick() {
    if (ticking || closed) return
    ticking = true
    try {
      if (now() >= nextPurgeAt) await purgeExpiredRooms()
      for (const room of await store.list(now())) {
        schedulePurge(room.expiresAt)
        await tickRoom(room)
      }
      if (now() - lastPingAt >= 10_000) {
        lastPingAt = now()
        for (const client of clients) {
          if (now() - client.lastPong > 25_000) client.socket.terminate()
          else if (client.socket.readyState === WebSocket.OPEN) client.socket.ping()
        }
      }
    } catch (error) { report(error) } finally { ticking = false }
  }
  function start() { if (!timer && !closed) { timer = setInterval(() => void tick(), 250); timer.unref?.() } }

  async function handleVoiceEvent(event: VoiceEvent) {
    const channel: VoiceChannel = event.channel === 'mafia' ? 'mafia' : 'public'
    const result = await store.transaction(normalizeCode(event.code), room => {
      const game = room.game
      if (!game || game.id !== event.gameId) return false
      if (channel === 'mafia') {
        if (event.type === 'playback-ended') {
          const speech = event.utteranceId ? room.pendingSpeeches?.[event.utteranceId] : undefined
          if (!speech || speech.channel !== 'mafia' || speech.phaseId !== event.phaseId) return false
          const confirmed = event.text?.trim() ?? ''
          if (confirmed && !speech.text.startsWith(confirmed)) return false
          if (confirmed) {
            const audience = game.players.filter(player => player.alive && player.role === 'mafia').map(player => player.id)
            if (audience.length) {
              const line = addMatchEvent(game, confirmed, now(), { speakerId: speech.seatId, kind: 'speech', audience })
              line.round = speech.round; line.phase = 'night'
              if (confirmed !== speech.text) line.interrupted = true
            }
          }
          delete room.pendingSpeeches![event.utteranceId!]
          if (room.mafiaFloor?.utteranceId === event.utteranceId) { room.mafiaFloor = { status: 'idle' }; room.mafiaNextAgentAt = now() + 500 }
          return true
        }
        if (game.phaseId !== event.phaseId || game.phase !== 'night' || room.suspendedAt) return false
        if (event.type === 'human-speaking' || event.type === 'human-caption' || event.type === 'human-transcript') {
          const actor = game.players.find(player => player.id === event.seatId)
          const member = room.members.find(item => item.id === event.seatId)
          if (!actor?.isHuman || !actor.alive || actor.role !== 'mafia' || !member || member.proxy || !isPresent(member, now()) || !room.voiceEnabled || room.budget.mode !== 'enhanced') return false
          room.mafiaHumanSpeakingIds ??= []
          if (event.type === 'human-speaking') {
            if (event.speaking) { if (!room.mafiaHumanSpeakingIds.includes(actor.id)) room.mafiaHumanSpeakingIds.push(actor.id) }
            else { room.mafiaHumanSpeakingIds = room.mafiaHumanSpeakingIds.filter(id => id !== actor.id); if (room.mafiaHumanCaptions) delete room.mafiaHumanCaptions[actor.id] }
            room.mafiaLastHumanSpeechAt = now()
          } else if (event.type === 'human-caption') {
            if (!room.mafiaHumanSpeakingIds.includes(actor.id)) return false
            const text = event.text?.trim().slice(0, 1200) ?? ''
            room.mafiaHumanCaptions ??= {}
            if (text) room.mafiaHumanCaptions[actor.id] = text
            else delete room.mafiaHumanCaptions[actor.id]
          } else {
            if (!event.text?.trim()) return false
            submitMatchSpeech(game, actor.id, event.text, now(), true); room.mafiaLastHumanSpeechAt = now()
            if (room.mafiaHumanCaptions) delete room.mafiaHumanCaptions[actor.id]
          }
          if ((room.mafiaFloor?.status ?? 'idle') === 'idle') room.mafiaNextAgentAt = now() + 500
        } else {
          if (!event.utteranceId || room.mafiaFloor?.utteranceId !== event.utteranceId) return false
          if (event.type === 'playback-started') room.mafiaFloor.status = 'speaking'
          else if (event.type === 'playback-progress') {
            const pendingSpeech = room.pendingSpeeches?.[event.utteranceId]
            const text = event.text?.trim() ?? ''
            if (!pendingSpeech || pendingSpeech.channel !== 'mafia' || pendingSpeech.gameId !== game.id || pendingSpeech.phaseId !== game.phaseId || !text || !pendingSpeech.text.startsWith(text)) return false
            if (room.mafiaFloor.caption && !text.startsWith(room.mafiaFloor.caption)) return false
            room.mafiaFloor.caption = text
          }
        }
        return true
      }
      if (event.type === 'playback-ended') {
        const speech = event.utteranceId ? room.pendingSpeeches?.[event.utteranceId] : undefined
        if (!speech || (speech.channel ?? 'public') !== 'public' || speech.phaseId !== event.phaseId) return false
        const confirmed = event.text?.trim() ?? ''
        if (confirmed && !speech.text.startsWith(confirmed)) return false
        if (confirmed) {
          const line = addMatchEvent(game, confirmed, now(), { speakerId: speech.seatId, kind: 'speech' })
          line.round = speech.round; line.phase = 'discussion'
          if (confirmed !== speech.text) line.interrupted = true
        }
        delete room.pendingSpeeches![event.utteranceId!]
        if (room.floor.utteranceId === event.utteranceId) { room.floor = { status: 'idle' }; room.nextAgentAt = now() + 400 }
        room.revision += 1; return true
      }
      if (game.phaseId !== event.phaseId || game.phase !== 'discussion' || room.suspendedAt) return false
      if (event.type === 'human-speaking' || event.type === 'human-caption' || event.type === 'human-transcript') {
        const actor = game.players.find(player => player.id === event.seatId)
        const member = room.members.find(item => item.id === event.seatId)
        if (!actor?.isHuman || !actor.alive || !member || member.proxy || !isPresent(member, now()) || !room.voiceEnabled || room.budget.mode !== 'enhanced') return false
        if (event.type === 'human-speaking') {
          if (event.speaking) { if (!room.humanSpeakingIds.includes(actor.id)) room.humanSpeakingIds.push(actor.id) }
          else { room.humanSpeakingIds = room.humanSpeakingIds.filter(id => id !== actor.id); if (room.humanCaptions) delete room.humanCaptions[actor.id] }
          room.lastHumanSpeechAt = now()
        } else if (event.type === 'human-caption') {
          if (!room.humanSpeakingIds.includes(actor.id)) return false
          const text = event.text?.trim().slice(0, 1200) ?? ''
          room.humanCaptions ??= {}
          if (text) room.humanCaptions[actor.id] = text
          else delete room.humanCaptions[actor.id]
        } else {
          if (!event.text?.trim()) return false
          submitMatchSpeech(game, actor.id, event.text, now()); room.lastHumanSpeechAt = now()
          if (room.humanCaptions) delete room.humanCaptions[actor.id]
        }
        // During playback nextAgentAt is the worker timeout. Only defer new turns.
        if (room.floor.status === 'idle') room.nextAgentAt = now() + 400
      } else {
        if (!event.utteranceId || room.floor.utteranceId !== event.utteranceId) return false
        if (event.type === 'playback-started') room.floor.status = 'speaking'
        else if (event.type === 'playback-progress') {
          const pendingSpeech = room.pendingSpeeches?.[event.utteranceId]
          const text = event.text?.trim() ?? ''
          if (!pendingSpeech || (pendingSpeech.channel ?? 'public') !== 'public' || pendingSpeech.gameId !== game.id || pendingSpeech.phaseId !== game.phaseId || !text || !pendingSpeech.text.startsWith(text)) return false
          if (room.floor.caption && !text.startsWith(room.floor.caption)) return false
          room.floor.caption = text
        }
      }
      room.revision += 1; return true
    })
    if (result?.value) {
      if (channel === 'mafia') {
        if ((result.room.mafiaFloor?.status ?? 'idle') === 'idle' && (event.speaking || event.type === 'human-transcript')) cancelDraft(result.room.code, 'mafia')
        broadcastMafia(result.room)
      } else {
        if (result.room.floor.status === 'idle' && (event.speaking || event.type === 'human-transcript')) cancelDraft(result.room.code, 'public')
        broadcast(result.room)
        if ((event.type === 'human-transcript' || event.type === 'playback-ended') && result.room.game && options.onPublicSpeech) {
          const bot = result.room.game.players.find((p) => p.alive && !p.isHuman)
          if (bot) void Promise.resolve(options.onPublicSpeech({ code: result.room.code, gameId: result.room.game.id, observation: projectAgentObservation(result.room, bot.id, now()) })).catch(report)
        }
      }
    }
    return result?.value ?? false
  }
  async function degradeRoom(code: string, gameId: string, reason = FREE_TEXT_NOTICE, expectedCoordinatorEpoch?: number) {
    const result = await store.transaction(code, room => {
      if (room.game?.id !== gameId || (expectedCoordinatorEpoch !== undefined && room.coordinatorEpoch !== expectedCoordinatorEpoch)) return false
      if (room.budget.mode === 'text') return false
      room.budget.mode = 'text'; room.budget.reason = reason; addMatchEvent(room.game, reason, now()); room.revision += 1
      room.floor = { status: 'idle' }; room.humanSpeakingIds = []; room.humanCaptions = {}; clearMafiaVoiceState(room); room.nextAgentAt = now() + 400; return true
    })
    if (result?.value) { cancelSpeech(code); cancelWork(code); broadcast(result.room) }
  }
  async function reserveCost(code: string, gameId: string, purpose: BudgetPurpose, maximumMicros: number, reference: string, expectedCoordinatorEpoch?: number) {
    let degraded = false
    const result = await store.transaction(code, room => {
      if (room.game?.id !== gameId || room.budget.mode === 'text' || room.suspendedAt || room.game.phase === 'game-over' || (expectedCoordinatorEpoch !== undefined && room.coordinatorEpoch !== expectedCoordinatorEpoch)) return undefined
      const budget = new GameBudget(room.budgetState)
      const reservation = budget.reserve(purpose, maximumMicros, reference, now())
      room.budgetState = budget.snapshot(); room.budget = publicBudget(budget, room.budget)
      if (!reservation && purpose !== 'astra' && purpose !== 'routine') {
        degraded = true
        room.budget.mode = 'text'; room.budget.reason = FREE_TEXT_NOTICE
        addMatchEvent(room.game, FREE_TEXT_NOTICE, now()); room.floor = { status: 'idle' }; room.humanSpeakingIds = []; room.humanCaptions = {}; clearMafiaVoiceState(room); room.nextAgentAt = now() + 400; room.revision += 1
      }
      return reservation ? { id: reservation.id } : undefined
    })
    if (result && degraded) { cancelSpeech(code); cancelWork(code); broadcast(result.room) }
    return result?.value
  }
  async function settleCost(code: string, gameId: string, id: string, chargedMicros?: number, undispatched = false) {
    const result = await store.transaction(code, room => {
      if (room.game?.id !== gameId) throw new GameRuleError('STALE_GAME', 'This spending reservation belongs to another game.')
      const budget = new GameBudget(room.budgetState)
      const previousMode = room.budget.mode
      if (undispatched) budget.releaseUndispatched(id)
      else if (chargedMicros === undefined) budget.markUnknown(id)
      else budget.settle(id, chargedMicros)
      room.budgetState = budget.snapshot(); room.budget = publicBudget(budget, room.budget)
      if (budget.summary().exhausted && room.budget.mode !== 'text') {
        room.budget.mode = 'text'; room.budget.reason = FREE_TEXT_NOTICE; addMatchEvent(room.game, FREE_TEXT_NOTICE, now())
        room.floor = { status: 'idle' }; room.humanSpeakingIds = []; room.humanCaptions = {}; clearMafiaVoiceState(room); room.nextAgentAt = now() + 400
      }
      const visibleChange = room.game.phase !== 'night' || previousMode !== room.budget.mode
      if (visibleChange) room.revision += 1
      return { visibleChange, degraded: previousMode !== room.budget.mode }
    })
    if (result) { if (result.value.degraded) { cancelSpeech(code); cancelWork(code) }; if (result.value.visibleChange) broadcast(result.room) }
  }
  function costLedger(code: string, gameId: string, expectedCoordinatorEpoch?: number) {
    return {
      reserve: (purpose: BudgetPurpose, maximumMicros: number, reference: string) => reserveCost(code, gameId, purpose, maximumMicros, reference, expectedCoordinatorEpoch),
      settle: (id: string, chargedMicros: number) => settleCost(code, gameId, id, chargedMicros),
      markUnknown: (id: string) => settleCost(code, gameId, id),
      releaseUndispatched: (id: string) => settleCost(code, gameId, id, undefined, true),
      summary: async () => { const room = await store.read(code); if (room?.game?.id !== gameId) throw new Error('Budget game is unavailable.'); return new GameBudget(room.budgetState).summary() },
    }
  }
  function attachWebSockets(server: Server) {
    if (attachedServer) { if (attachedServer === server) return; throw new Error('Room WebSockets are already attached.') }
    attachedServer = server
    webSockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 })
    upgradeHandler = (request, socket, head) => {
      if (request.url?.split('?')[0] !== '/api/rooms/socket') return
      if (!checkOrigin(request)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return }
      webSockets!.handleUpgrade(request, socket, head, websocket => webSockets!.emit('connection', websocket, request))
    }
    server.on('upgrade', upgradeHandler)
    webSockets.on('connection', socket => {
      let client: SocketClient | undefined
      let authenticating = false
      const authTimeout = setTimeout(() => socket.close(1008, 'Authenticate first'), 5000)
      authTimeout.unref?.()
      socket.on('message', raw => {
        void (async () => {
          if (client) { socket.close(1008, 'Send commands over the authenticated HTTP endpoint'); return }
          if (authenticating) { socket.close(1008, 'Authentication is already in progress'); return }
          authenticating = true
          let message: { type?: string; ticket?: string }
          try { message = JSON.parse(raw.toString()) as typeof message } catch { socket.close(1008, 'Invalid message'); return }
          if (message.type !== 'auth' || typeof message.ticket !== 'string' || !/^[a-f0-9]{64}$/.test(message.ticket)) { socket.close(1008, 'Invalid ticket'); return }
          const ticket = await store.consumeTicket(hash(message.ticket), now())
          if (!ticket) { socket.close(1008, 'Ticket expired or already used'); return }
          const result = await store.transaction(ticket.code, room => { checkRoom(room); const member = requireMember(room, ticket.guestHash); touch(room, member); return member.id })
          if (!result || socket.readyState !== WebSocket.OPEN) { socket.close(1008, 'Room unavailable'); return }
          for (const previous of clients) if (previous.code === ticket.code && previous.seatId === result.value) previous.socket.close(4001, 'Connected in another tab')
          client = { socket, code: ticket.code, guestHash: ticket.guestHash, seatId: result.value, lastPong: now() }
          clients.add(client); clearTimeout(authTimeout); broadcast(result.room)
        })().catch(error => { report(error); socket.close(1011, 'Room connection unavailable') })
      })
      socket.on('pong', () => {
        if (!client) return
        client.lastPong = now()
        const connected = client
        let beforeRevision = 0
        void store.transaction(connected.code, room => {
          beforeRevision = room.revision
          const member = memberFor(room, connected.guestHash)
          if (member) touch(room, member)
        }).then(result => {
          if (result && result.room.revision !== beforeRevision) broadcast(result.room)
        }).catch(report)
      })
      socket.on('close', () => {
        clearTimeout(authTimeout)
        if (!client) return
        const disconnected = client; clients.delete(disconnected)
        if ([...clients].some(other => other.code === disconnected.code && other.seatId === disconnected.seatId)) return
        let cancelledUtterance: string | undefined
        let becameSuspended = false
        void store.transaction(disconnected.code, room => {
          const member = memberFor(room, disconnected.guestHash)
          if (!member) return
          member.disconnectedAt = now()
          room.humanSpeakingIds = room.humanSpeakingIds.filter(id => id !== member.id)
          if (room.humanCaptions) delete room.humanCaptions[member.id]
          if (room.mafiaHumanSpeakingIds) room.mafiaHumanSpeakingIds = room.mafiaHumanSpeakingIds.filter(id => id !== member.id)
          if (room.mafiaHumanCaptions) delete room.mafiaHumanCaptions[member.id]
          room.revision += 1
          if (shouldClearRoom(room, now(), emptyRoomGraceMs)) {
            cancelledUtterance = room.floor.utteranceId
            room.closed = true
            return
          }
          if (!room.members.some(item => isPresent(item, now()))) {
            const graceDeadline = emptyRoomDeadline(room, now(), emptyRoomGraceMs)
            if (graceDeadline !== undefined) room.expiresAt = Math.min(room.expiresAt, graceDeadline)
            if (room.game && !room.suspendedAt) {
              becameSuspended = true
              room.suspendedAt = now()
              room.remainingMs = Math.max(0, (room.game.deadline ?? now()) - now())
              cancelledUtterance = room.floor.utteranceId
              room.floor = { status: 'idle' }
              room.humanSpeakingIds = []
              room.humanCaptions = {}
              clearMafiaVoiceState(room)
            }
          }
        }).then(result => {
          if (!result) return
          if (result.room.closed) { cleanupClosedRoom(result.room.code, result.room); return }
          schedulePurge(result.room.expiresAt)
          if (cancelledUtterance || becameSuspended) {
            cancelSpeech(result.room.code, cancelledUtterance)
            if (becameSuspended) cancelWork(result.room.code)
          }
          broadcast(result.room)
        }).catch(report)
      })
      socket.on('error', report)
    })
  }
  async function close() {
    closed = true; if (timer) clearInterval(timer)
    for (const work of pending.values()) work.controller.abort(); pending.clear()
    for (const client of clients) client.socket.terminate(); clients.clear()
    if (attachedServer && upgradeHandler) attachedServer.off('upgrade', upgradeHandler)
    webSockets?.close(); await store.close()
  }
  return {
    router, store, start, tick, close, attachWebSockets, authorize, handleVoiceEvent, degradeRoom, costLedger, reserveCost, settleCost,
    reserveVoiceCost: async (code: string, gameId: string, maximumMicros: number, reference: string) => {
      if (options.voiceBudgetDecoupled) return { reservationId: `decoupled-voice:${randomUUID()}` }
      const reservation = await reserveCost(normalizeCode(code), gameId, 'voice', maximumMicros, reference)
      return reservation ? { reservationId: reservation.id } : null
    },
    settleVoiceCost: (code: string, gameId: string, id: string, chargedMicros?: number) => {
      if (options.voiceBudgetDecoupled && id.startsWith('decoupled-voice:')) return Promise.resolve()
      return settleCost(normalizeCode(code), gameId, id, chargedMicros)
    },
    getBudget: async (code: string) => (await store.read(normalizeCode(code)))?.budget,
    saveAgentRuntime: async (code: string, gameId: string, state: unknown, expectedCoordinatorEpoch?: number) => {
      await store.transaction(code, room => { if (room.game?.id === gameId && (expectedCoordinatorEpoch === undefined || room.coordinatorEpoch === expectedCoordinatorEpoch)) room.agentRuntimeState = structuredClone(state) })
    },
  }
}
export type RoomService = ReturnType<typeof createRoomService>
