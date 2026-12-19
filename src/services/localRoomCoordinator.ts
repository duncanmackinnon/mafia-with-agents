import {
  advanceMatch,
  canAdvanceEarly,
  createMultiplayerMatch,
  GameRuleError,
  hasVoteCallQuorum,
  submitMatchAction,
  submitMatchSpeech,
  submitVoteCall,
} from '../domain/multiplayerEngine'
import { rotatePersonaProfiles } from '../domain/personalities'
import { ALL_PERSONAS } from '../domain/roster'
import { createBudgetState } from '../../server/agents/budget'
import { updateSeatMemory } from '../../server/agents/memory'
import { deterministicDecision, isBeliefReadyToVote } from '../../server/agents/policy'
import type { RoomMember, StoredRoom } from '../../server/rooms/model'
import { projectAgentObservation, projectRoom, publicSeats } from '../../server/rooms/projections'
import type { CreateRoomInput, JoinRoomInput, RoomCommand, RoomSnapshot } from '../shared/rooms'

const ROOMS_STORAGE_KEY = 'mafia.local.rooms.v1'
const GUEST_STORAGE_KEY = 'mafia.local.guest'
const LOCAL_MODE_KEY = 'mafia.local.mode'
const CHANNEL_NAME = 'mafia.local.rooms.v1'
const RESUME_MS = 2 * 60 * 60 * 1000

const memoryRooms = new Map<string, StoredRoom>()
let memoryGuestId = ''
let memoryLocalMode = false
let ttsProbePromise: Promise<boolean> | null = null
let cachedServerTtsAvailable: boolean | null = null

export class LocalCoordinatorError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'LocalCoordinatorError'
  }
}

export function isLocalRoomMode(): boolean {
  if (memoryLocalMode) return true
  try {
    return sessionStorage.getItem(LOCAL_MODE_KEY) === '1'
  } catch {
    return false
  }
}

export function setLocalRoomMode(enabled: boolean): void {
  memoryLocalMode = enabled
  try {
    if (enabled) sessionStorage.setItem(LOCAL_MODE_KEY, '1')
    else sessionStorage.removeItem(LOCAL_MODE_KEY)
  } catch {
    /* Private browsing may block sessionStorage; in-memory mode still tracks state. */
  }
}

export function isServerTtsKnownAvailable(): boolean {
  return cachedServerTtsAvailable === true
}

export function probeLocalTtsAvailability(): Promise<boolean> {
  if (cachedServerTtsAvailable !== null) return Promise.resolve(cachedServerTtsAvailable)
  if (!ttsProbePromise) {
    ttsProbePromise = (async () => {
      if (typeof fetch !== 'function') return false
      try {
        const res = await fetch('/api/tts', {
          method: 'GET',
          credentials: 'same-origin',
          signal: AbortSignal.timeout(2_500),
        })
        if (!res.ok) return false
        const data = (await res.json().catch(() => null)) as { available?: boolean } | null
        cachedServerTtsAvailable = Boolean(data?.available)
        return cachedServerTtsAvailable
      } catch {
        cachedServerTtsAvailable = false
        return false
      }
    })()
  }
  return ttsProbePromise
}

function voiceSupportAvailable(): boolean {
  if (cachedServerTtsAvailable === true) return true
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) return true
  return false
}

function randomUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `id-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`
}

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < byteCount; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function randomInt(maxExclusive: number): number {
  const buf = new Uint32Array(1)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(buf)
    return buf[0] % maxExclusive
  }
  return Math.floor(Math.random() * maxExclusive)
}

function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = new Uint8Array(7)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
}

function getGuestToken(): string {
  if (memoryGuestId) return memoryGuestId
  try {
    const existing = sessionStorage.getItem(GUEST_STORAGE_KEY)
    if (existing) {
      memoryGuestId = existing
      return existing
    }
    const created = `guest-${randomHex(16)}`
    sessionStorage.setItem(GUEST_STORAGE_KEY, created)
    memoryGuestId = created
    return created
  } catch {
    memoryGuestId = `guest-${randomHex(16)}`
    return memoryGuestId
  }
}

function loadRoomsMap(): Record<string, StoredRoom> {
  const result: Record<string, StoredRoom> = {}
  for (const [code, room] of memoryRooms) result[code] = structuredClone(room)
  try {
    const raw = localStorage.getItem(ROOMS_STORAGE_KEY)
    if (!raw) return result
    const parsed = JSON.parse(raw) as Record<string, StoredRoom>
    if (parsed && typeof parsed === 'object') {
      const now = Date.now()
      for (const [code, room] of Object.entries(parsed)) {
        if (room && !room.closed && room.expiresAt > now) {
          result[code] = room
          memoryRooms.set(code, structuredClone(room))
        }
      }
    }
  } catch {
    /* Private storage disabled: use memoryRooms. */
  }
  return result
}

function saveRoom(room: StoredRoom): void {
  const normalized = room.code.toUpperCase()
  try {
    const map = loadRoomsMap()
    const now = Date.now()
    for (const [key, entry] of Object.entries(map)) {
      if (entry.closed || entry.expiresAt <= now) delete map[key]
    }
    if (room.closed) delete map[normalized]
    else map[normalized] = room
    localStorage.setItem(ROOMS_STORAGE_KEY, JSON.stringify(map))
  } catch {
    /* Keep functioning in-memory when storage quota is unavailable. */
  }
  if (room.closed) memoryRooms.delete(normalized)
  else memoryRooms.set(normalized, structuredClone(room))
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(CHANNEL_NAME)
      ch.postMessage({ type: 'room-updated', code: normalized, revision: room.revision })
      ch.close()
    } catch {
      /* BroadcastChannel optional. */
    }
  }
}

function readRoom(rawCode: string): StoredRoom | undefined {
  const code = rawCode.trim().toUpperCase()
  const all = loadRoomsMap()
  const room = all[code] ?? memoryRooms.get(code)
  if (!room || room.closed || room.expiresAt <= Date.now()) return undefined
  return structuredClone(room)
}

function countLivingHumans(room: StoredRoom): number {
  if (room.game) {
    return room.game.players.filter((player) => {
      const member = room.members.find((item) => item.id === player.id)
      return player.isHuman && player.alive && !member?.proxy && !member?.leftAt
    }).length
  }
  return room.members.filter((member) => !member.leftAt).length
}

function capSoloPhaseDeadline(room: StoredRoom, now: number): void {
  const game = room.game
  if (!game) return
  if (countLivingHumans(room) <= 1 && (game.phase === 'dawn' || game.phase === 'verdict')) {
    game.deadline = Math.min(game.deadline ?? now + 5_000, now + 5_000)
  }
}

function runSingleRoomTick(rawCode: string, guestToken: string, now = Date.now()): RoomSnapshot | null {
  const room = readRoom(rawCode)
  if (!room) return null
  const member = room.members.find((item) => item.guestHash === guestToken && !item.leftAt)
  if (!member) return null

  const previousRevision = room.revision
  const previousFloorStatus = room.floor.status
  const previousLastSeen = member.lastSeenAt
  member.lastSeenAt = now
  room.expiresAt = now + (room.game ? RESUME_MS : 30 * 60_000)

  let changed = false
  const game = room.game
  if (game && game.phase !== 'game-over') {
    const soloMode = countLivingHumans(room) <= 1
    const phaseElapsed = now - game.phaseStartedAt
    const shouldTimeoutAdvance = game.deadline !== null && now >= game.deadline
    const minElapsed = game.phase === 'night' ? 1500 : soloMode ? 900 : 3000
    const shouldEarlyAdvance = canAdvanceEarly(game)
      && phaseElapsed >= minElapsed
      && (game.phase !== 'discussion' || (room.floor.status === 'idle' && !room.humanSpeakingIds.length))

    if (shouldTimeoutAdvance || shouldEarlyAdvance) {
      advanceMatch(game, now)
      capSoloPhaseDeadline(room, now)
      room.floor = { status: 'idle' }
      room.humanSpeakingIds = []
      room.humanCaptions = {}
      room.mafiaFloor = { status: 'idle' }
      room.mafiaHumanSpeakingIds = []
      room.mafiaHumanCaptions = {}
      room.mafiaSpeechCounts = {}
      room.mafiaYieldedObservations = {}
      room.mafiaNextAgentAt = game.phase === 'night' ? now + 1200 : now + 700
      room.nextAgentAt = now + 700
      room.speechCounts = {}
      room.yieldedObservations = {}
      room.revision += 1
      changed = true
    } else if (room.floor.status !== 'idle' && now >= room.nextAgentAt) {
      room.floor = { status: 'idle' }
      room.nextAgentAt = now + 600
      room.revision += 1
      changed = true
    } else if ((room.mafiaFloor?.status ?? 'idle') !== 'idle' && now >= (room.mafiaNextAgentAt ?? 0)) {
      room.mafiaFloor = { status: 'idle' }
      room.mafiaNextAgentAt = now + 600
      changed = true
    }

    const actors = game.players.filter(
      (player) => player.alive && (!player.isHuman || room.members.find((m) => m.id === player.id)?.proxy),
    )

    if ((game.phase === 'night' || game.phase === 'vote') && phaseElapsed >= 500) {
      const kind = game.phase
      const livingHumanMafia = kind === 'night'
        ? game.players.filter((player) => player.alive && player.isHuman && player.role === 'mafia' && !room.members.find((m) => m.id === player.id)?.proxy)
        : []
      const mafiaCoordinating = kind === 'night'
        && livingHumanMafia.length > 0
        && livingHumanMafia.some((player) => !(player.id in game.nightActions))
        && (game.deadline === null || game.deadline - now > 12_000)
      for (const actor of actors) {
        if (kind === 'night' && actor.role === 'villager') continue
        if (kind === 'night' && actor.role === 'mafia' && mafiaCoordinating) continue
        const ledger = kind === 'night' ? game.nightActions : game.ballots
        if (actor.id in ledger) continue
        const observation = projectAgentObservation(room, actor.id, now)
        const decision = deterministicDecision(observation)
        const targetId = decision.action.type === kind ? decision.action.targetId ?? null : null
        try {
          submitMatchAction(game, actor.id, kind, targetId)
          if (kind === 'vote') room.revision += 1
          changed = true
        } catch {
          /* Skip invalid candidate if phase raced. */
        }
        break
      }
      if (
        mafiaCoordinating
        && (room.mafiaFloor?.status ?? 'idle') === 'idle'
        && now >= (room.mafiaNextAgentAt ?? 0)
        && now - (room.mafiaLastHumanSpeechAt ?? 0) >= 600
      ) {
        const mafiaActors = actors.filter((actor) => actor.role === 'mafia')
        const ordered = mafiaActors
          .filter((actor) => room.mafiaYieldedObservations?.[actor.id] !== projectAgentObservation(room, actor.id, now, { channel: 'mafia' }).observationVersion)
          .sort((a, b) => (room.mafiaSpeechCounts?.[a.id] ?? 0) - (room.mafiaSpeechCounts?.[b.id] ?? 0) || a.id.localeCompare(b.id))
        const nextSpeaker = ordered[0]
        if (nextSpeaker) {
          const observation = projectAgentObservation(room, nextSpeaker.id, now, { channel: 'mafia' })
          const decision = deterministicDecision(observation)
          const text = decision.action.type === 'speak' ? decision.speechIntent?.text.trim().slice(0, 1200) : undefined
          if (text) {
            if (room.mafiaYieldedObservations) delete room.mafiaYieldedObservations[nextSpeaker.id]
            submitMatchSpeech(game, nextSpeaker.id, text, now, true)
            const utteranceId = randomUuid()
            const durationMs = Math.min(5200, Math.max(2200, text.length * 38))
            room.mafiaFloor = { status: 'speaking', speakerId: nextSpeaker.id, utteranceId, caption: text }
            room.mafiaSpeechCounts ??= {}
            room.mafiaSpeechCounts[nextSpeaker.id] = (room.mafiaSpeechCounts[nextSpeaker.id] ?? 0) + 1
            room.mafiaLastAgentSeatId = nextSpeaker.id
            room.mafiaNextAgentAt = now + durationMs
            changed = true
          } else {
            room.mafiaYieldedObservations ??= {}
            room.mafiaYieldedObservations[nextSpeaker.id] = observation.observationVersion
            room.mafiaNextAgentAt = now + 200
            changed = true
          }
        }
      }
    } else if (
      game.phase === 'discussion' &&
      !canAdvanceEarly(game) &&
      !room.humanSpeakingIds.length &&
      room.floor.status === 'idle' &&
      now >= room.nextAgentAt &&
      now - room.lastHumanSpeechAt >= 700
    ) {
      const lastHuman = [...game.events]
        .reverse()
        .find((event) => event.audience === 'public' && event.speakerId && game.players.some((p) => p.id === event.speakerId && p.isHuman))
      const ordered = actors
        .filter((actor) => room.yieldedObservations?.[actor.id] !== projectAgentObservation(room, actor.id, now).observationVersion)
        .sort((a, b) => {
          const direct =
            Number(Boolean(lastHuman?.text.toLowerCase().includes(b.name.toLowerCase().split(' ')[0]))) -
            Number(Boolean(lastHuman?.text.toLowerCase().includes(a.name.toLowerCase().split(' ')[0])))
          return (
            (a.id !== room.lastAgentSeatId && b.id !== room.lastAgentSeatId ? direct : 0) ||
            (room.speechCounts[a.id] ?? 0) - (room.speechCounts[b.id] ?? 0) ||
            a.id.localeCompare(b.id)
          )
        })

      const nextSpeaker = ordered[0]
      if (nextSpeaker) {
        const observation = projectAgentObservation(room, nextSpeaker.id, now)
        const decision = deterministicDecision(observation)
        const addedCall = game.round >= 1 && decision.readyToVote ? submitVoteCall(game, nextSpeaker.id) : false
        const text = decision.action.type === 'speak' ? decision.speechIntent?.text.trim().slice(0, 1200) : undefined
        if (text) {
          if (room.yieldedObservations) delete room.yieldedObservations[nextSpeaker.id]
          submitMatchSpeech(game, nextSpeaker.id, text, now)
          const utteranceId = randomUuid()
          const durationMs = Math.min(5200, Math.max(2200, text.length * 38))
          room.floor = {
            status: 'speaking',
            speakerId: nextSpeaker.id,
            utteranceId,
            caption: text,
          }
          room.speechCounts[nextSpeaker.id] = (room.speechCounts[nextSpeaker.id] ?? 0) + 1
          room.lastAgentSeatId = nextSpeaker.id
          room.nextAgentAt = now + durationMs
          room.revision += 1
          changed = true
        } else {
          room.yieldedObservations ??= {}
          room.yieldedObservations[nextSpeaker.id] = observation.observationVersion
          room.nextAgentAt = now + 200
          if (addedCall) room.revision += 1
          changed = true
        }
      } else if (game.round >= 1) {
        const lastSpeechAt = [...game.events].reverse().find(e => e.audience === 'public' && e.kind === 'speech' && e.round === game.round)?.createdAt ?? game.phaseStartedAt
        if (now - lastSpeechAt >= 6_000 && phaseElapsed >= 15_000) {
          for (const actor of actors) {
            if ((game.voteCalls ?? []).includes(actor.id)) continue
            const obs = projectAgentObservation(room, actor.id, now)
            if (isBeliefReadyToVote(obs, updateSeatMemory(obs), true) && submitVoteCall(game, actor.id)) {
              room.revision += 1
              changed = true
            }
          }
        }
      }
    }
  }

  if (changed || room.revision !== previousRevision || room.floor.status !== previousFloorStatus || now - previousLastSeen >= 5000) {
    saveRoom(room)
  }

  return projectRoom(room, member.id, now, voiceSupportAvailable())
}

export function createLocalRoom(input: CreateRoomInput, now = Date.now()): RoomSnapshot {
  const name = input.name.trim().slice(0, 32)
  if (!name) throw new LocalCoordinatorError('Enter your name to take a seat.', 400)
  const guestToken = getGuestToken()
  const member: RoomMember = {
    id: `human-${randomUuid()}`,
    guestHash: guestToken,
    name,
    avatarId: input.avatarId || 'mara',
    joinedAt: now,
    ready: false,
    lastSeenAt: now,
    proxy: false,
    controlEpoch: 0,
  }

  let code = generateRoomCode()
  while (readRoom(code)) code = generateRoomCode()

  const room: StoredRoom = {
    schemaVersion: 1,
    id: randomUuid(),
    code,
    revision: 1,
    hostId: member.id,
    createdAt: now,
    expiresAt: now + 30 * 60_000,
    mode: input.mode,
    playerCount: input.playerCount,
    voiceEnabled: input.voiceEnabled,
    agentNameSeed: randomInt(0x7fffffff) + 1,
    members: [member],
    game: null,
    floor: { status: 'idle' },
    humanSpeakingIds: [],
    coordinatorEpoch: 0,
    nextAgentAt: 0,
    lastHumanSpeechAt: 0,
    speechCounts: {},
    observationVersions: {},
    budgetState: createBudgetState(),
    budget: { capUsd: 3, spentUsd: 0, reservedUsd: 0, mode: 'enhanced' },
    commandReceipts: {},
    publicBudget: { capUsd: 3, spentUsd: 0, reservedUsd: 0, mode: 'enhanced' },
  }

  setLocalRoomMode(true)
  saveRoom(room)
  void probeLocalTtsAvailability()
  return projectRoom(room, member.id, now, voiceSupportAvailable())
}

export function joinLocalRoom(input: JoinRoomInput, now = Date.now()): RoomSnapshot {
  const code = input.code.trim().toUpperCase()
  const room = readRoom(code)
  if (!room) {
    throw new LocalCoordinatorError(
      'That room was not found on this browser. Host a new room here to play immediately.',
      404,
    )
  }
  const guestToken = getGuestToken()
  const existing =
    room.members.find((m) => m.guestHash === guestToken && !m.leftAt) ??
    (room.game ? room.members.find((m) => m.guestHash === guestToken) : undefined)

  let seatId = existing?.id
  if (existing) {
    existing.leftAt = undefined
    existing.lastSeenAt = now
    existing.disconnectedAt = undefined
    room.revision += 1
  } else {
    if (room.mode === 'practice') {
      throw new LocalCoordinatorError('Practice is a solo table. Create an online room to play together.', 409)
    }
    if (room.game) {
      throw new LocalCoordinatorError('This game has started. Rejoin with your original player session.', 409)
    }
    const activeMembers = room.members.filter((m) => !m.leftAt)
    if (activeMembers.length >= room.playerCount - 1) {
      throw new LocalCoordinatorError('This table is full; one seat is reserved for an agent.', 409)
    }
    if (activeMembers.some((m) => m.name.toLowerCase() === input.name.trim().toLowerCase())) {
      throw new LocalCoordinatorError('Choose a different display name for this table.', 409)
    }
    const member: RoomMember = {
      id: `human-${randomUuid()}`,
      guestHash: guestToken,
      name: input.name.trim().slice(0, 32),
      avatarId: input.avatarId || 'theo',
      joinedAt: now,
      ready: false,
      lastSeenAt: now,
      proxy: false,
      controlEpoch: 0,
    }
    room.members.push(member)
    room.revision += 1
    room.expiresAt = now + 30 * 60_000
    seatId = member.id
  }

  setLocalRoomMode(true)
  saveRoom(room)
  void probeLocalTtsAvailability()
  return projectRoom(room, seatId!, now, voiceSupportAvailable())
}

export function getLocalRoomSnapshot(rawCode: string, now = Date.now()): RoomSnapshot {
  const room = readRoom(rawCode)
  if (!room) throw new LocalCoordinatorError('That room has expired. Check its code or start a new table.', 404)
  const guestToken = getGuestToken()
  const member = room.members.find((item) => item.guestHash === guestToken && !item.leftAt)
  if (!member) throw new LocalCoordinatorError('Join this room before continuing.', 403)
  member.lastSeenAt = now
  member.disconnectedAt = undefined
  saveRoom(room)
  return projectRoom(room, member.id, now, voiceSupportAvailable())
}

export function applyLocalRoomCommand(rawCode: string, command: RoomCommand, now = Date.now()): RoomSnapshot {
  const room = readRoom(rawCode)
  if (!room) throw new LocalCoordinatorError('This room was not found.', 404)
  const guestToken = getGuestToken()
  const member = room.members.find((item) => item.guestHash === guestToken && !item.leftAt)
  if (!member) throw new LocalCoordinatorError('Join this room before continuing.', 403)

  member.lastSeenAt = now
  member.disconnectedAt = undefined

  const receiptId = `${member.id}:${command.commandId}`
  if (room.commandReceipts[receiptId]) {
    return projectRoom(room, member.id, now, voiceSupportAvailable())
  }

  const currentGameId = room.game?.id ?? null
  const currentPhaseId = room.game?.phaseId ?? `${room.id}:lobby`
  if (command.type !== 'leave' && (command.gameId !== currentGameId || command.phaseId !== currentPhaseId)) {
    throw new LocalCoordinatorError('The phase changed. Your table has been refreshed; choose again.', 409)
  }

  const view = projectRoom(room, member.id, now, voiceSupportAvailable())
  const game = room.game

  try {
    if (command.type === 'ready') {
      if (!view.self.capabilities.ready) throw new GameRuleError('WRONG_PHASE', 'Readiness is only available in the lobby.')
      member.ready = command.payload.ready
    } else if (command.type === 'avatar') {
      if (game) throw new GameRuleError('WRONG_PHASE', 'Your creature can only be changed in the lobby.')
      member.avatarId = command.payload.avatarId
    } else if (command.type === 'start') {
      if (!view.self.capabilities.start) throw new GameRuleError('NOT_READY', 'The host can start once everyone is ready.')
      const personas = rotatePersonaProfiles(ALL_PERSONAS, randomInt(0x7fffffff) + 1)
      const seats = publicSeats(room, now).map((seat) => {
        const persona = !seat.isHuman ? personas.find((item) => `agent-${item.id}` === seat.id) : undefined
        return {
          id: seat.id,
          name: seat.name,
          avatarId: seat.avatarId,
          color: seat.color,
          isHuman: seat.isHuman,
          ...(persona ? { personality: persona.personality, voiceId: persona.voice.voiceId } : {}),
        }
      })
      room.game = createMultiplayerMatch({
        id: randomUuid(),
        roleSeed: randomHex(32),
        seats,
        now,
      })
      room.nextAgentAt = now + 500
      room.expiresAt = now + RESUME_MS
    } else if (command.type === 'acknowledge') {
      if (!view.self.capabilities.acknowledge) throw new GameRuleError('WRONG_PHASE', 'Your role has already been acknowledged.')
      game!.acknowledged.push(member.id)
      if (canAdvanceEarly(game!)) {
        advanceMatch(game!, now)
        room.nextAgentAt = now + 500
      }
    } else if (command.type === 'advance') {
      if (!game || game.phase !== 'discussion') {
        throw new GameRuleError('WRONG_PHASE', 'You can only call the vote during discussion.')
      }
      if (game.round === 0) {
        if (member.id !== room.hostId) {
          throw new GameRuleError('WRONG_PHASE', 'Only the host can start Night 1 during opening discussion.')
        }
        advanceMatch(game, now)
        room.floor = { status: 'idle' }
        room.humanSpeakingIds = []
        room.humanCaptions = {}
        room.mafiaFloor = { status: 'idle' }
        room.mafiaHumanSpeakingIds = []
        room.mafiaHumanCaptions = {}
        room.mafiaSpeechCounts = {}
        room.mafiaYieldedObservations = {}
        room.mafiaNextAgentAt = now + 1200
        room.nextAgentAt = now + 600
        room.speechCounts = {}
        room.yieldedObservations = {}
      } else {
        const actor = game.players.find((player) => player.id === member.id)
        if (!actor?.alive) throw new GameRuleError('WRONG_PHASE', 'Only living players can call the vote during discussion.')
        submitVoteCall(game, member.id)
        if (hasVoteCallQuorum(game) && room.floor.status === 'idle' && !room.humanSpeakingIds.length) {
          advanceMatch(game, now)
          room.floor = { status: 'idle' }
          room.humanSpeakingIds = []
          room.humanCaptions = {}
          room.mafiaFloor = { status: 'idle' }
          room.mafiaHumanSpeakingIds = []
          room.mafiaHumanCaptions = {}
          room.mafiaSpeechCounts = {}
          room.mafiaYieldedObservations = {}
          room.mafiaNextAgentAt = now + 600
          room.nextAgentAt = now + 600
          room.speechCounts = {}
          room.yieldedObservations = {}
        }
      }
    } else if (command.type === 'vote' || command.type === 'night') {
      if (!view.self.capabilities[command.type]) throw new GameRuleError('ACTION_UNAVAILABLE', 'That action is not available now.')
      submitMatchAction(game!, member.id, command.type, command.payload.targetId)
    } else if (command.type === 'statement' || command.type === 'mafia-chat') {
      if (!game) throw new GameRuleError('CANNOT_SPEAK', 'Wait for the game to begin before speaking.')
      submitMatchSpeech(game, member.id, command.payload.text, now, command.type === 'mafia-chat')
      if (command.type === 'statement') {
        room.lastHumanSpeechAt = now
        room.nextAgentAt = now + 900
        room.floor = { status: 'idle' }
      } else {
        room.mafiaLastHumanSpeechAt = now
        room.mafiaNextAgentAt = now + 700
        room.mafiaFloor = { status: 'idle' }
      }
    } else if (command.type === 'rematch') {
      if (!view.self.capabilities.rematch) throw new GameRuleError('NOT_HOST', 'Only the host can prepare the rematch after the game.')
      room.game = null
      room.agentNameSeed = randomInt(0x7fffffff) + 1
      room.floor = { status: 'idle' }
      room.humanSpeakingIds = []
      room.humanCaptions = {}
      room.mafiaFloor = { status: 'idle' }
      room.mafiaHumanSpeakingIds = []
      room.mafiaHumanCaptions = {}
      room.mafiaSpeechCounts = {}
      room.mafiaYieldedObservations = {}
      room.mafiaLastAgentSeatId = undefined
      room.members = room.members.filter((item) => !item.leftAt)
      room.members.forEach((item) => {
        item.ready = false
        item.proxy = false
        item.controlEpoch += 1
      })
      room.budgetState = createBudgetState()
      room.budget = { capUsd: 3, spentUsd: 0, reservedUsd: 0, mode: 'enhanced' }
      room.publicBudget = { ...room.budget }
      room.speechCounts = {}
      room.yieldedObservations = {}
      room.lastAgentSeatId = undefined
      room.expiresAt = now + 30 * 60_000
    } else if (command.type === 'leave') {
      member.leftAt = now
      member.disconnectedAt = now
      member.proxy = Boolean(game)
      member.controlEpoch += 1
      if (room.hostId === member.id) {
        room.hostId = room.members.find((item) => !item.leftAt)?.id ?? room.hostId
      }
      if (room.members.every((item) => item.leftAt)) room.closed = true
    }
  } catch (cause) {
    if (cause instanceof GameRuleError) {
      const status = ['NOT_A_MEMBER', 'NOT_HOST'].includes(cause.code) ? 403 : 409
      throw new LocalCoordinatorError(cause.message, status)
    }
    throw cause
  }

  room.revision += 1
  room.commandReceipts[receiptId] = { gameId: command.gameId, phaseId: command.phaseId }
  saveRoom(room)
  return projectRoom(room, member.id, now, voiceSupportAvailable())
}

export function subscribeLocalRoom(
  code: string,
  onSnapshot: (snapshot: RoomSnapshot) => void,
  onMissing: (reason: string) => void,
): () => void {
  const normalized = code.trim().toUpperCase()
  const guestToken = getGuestToken()
  let active = true
  let lastKey = ''

  const pulse = (force = false) => {
    if (!active) return
    const snap = runSingleRoomTick(normalized, guestToken)
    if (!snap) {
      active = false
      onMissing('That room has expired.')
      return
    }
    const key = `${snap.room.revision}:${snap.room.phaseId}:${snap.room.floor.status}:${snap.room.floor.utteranceId ?? ''}:${snap.self.mafiaFloor?.status ?? ''}:${snap.self.mafiaFloor?.utteranceId ?? ''}:${snap.self.mafiaMessages.length}:${snap.self.submitted}:${snap.self.roleAcknowledged}:${snap.room.voice.available}`
    if (force || key !== lastKey) {
      lastKey = key
      onSnapshot(snap)
    }
  }

  void probeLocalTtsAvailability().then((available) => {
    if (available && active) pulse(true)
  })

  pulse(true)
  const timer = setInterval(() => pulse(false), 250)

  let channel: BroadcastChannel | undefined
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME)
      channel.onmessage = (event: MessageEvent<{ type?: string; code?: string }>) => {
        if (event.data?.code === normalized) pulse()
      }
    } catch {
      /* Ignore BroadcastChannel restrictions. */
    }
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key === ROOMS_STORAGE_KEY) pulse()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage)
  }

  return () => {
    active = false
    clearInterval(timer)
    channel?.close()
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage)
    }
  }
}
