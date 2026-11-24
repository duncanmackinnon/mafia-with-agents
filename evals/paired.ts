/** Free, deterministic whole-game comparison. This module has no provider or credential path. */
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { appendTranscript, generateAgentStatement, resolveNight, resolveVote } from '../src/domain/gameEngine.js'
import { advanceMatch, createMultiplayerMatch, submitMatchAction, submitMatchSpeech, type MultiplayerMatch } from '../src/domain/multiplayerEngine.js'
import { HUMAN_PERSONALITY, rotatePersonaProfiles } from '../src/domain/personalities.js'
import { ALL_PERSONAS } from '../src/domain/roster.js'
import type { GameState, Persona, Player, Role, Winner } from '../src/domain/types.js'
import type { AgentDecision, AgentObservation } from '../src/shared/rooms.js'
import { updateSeatMemory, type SeatMemory } from '../server/agents/memory.js'
import { decisionEnvelope, deterministicDecision } from '../server/agents/policy.js'
import { projectAgentObservation } from '../server/rooms/projections.js'
import type { StoredRoom } from '../server/rooms/model.js'

const ROLES: readonly Role[] = ['villager', 'sheriff', 'doctor', 'mafia']
const COUNTS = [6, 12] as const
const MAX_ROUNDS = 20
const BOOTSTRAP_SAMPLES = 2000
type CastMember = Persona & { personality: NonNullable<Persona['personality']> }
export type ScopedPolicy = (observation: AgentObservation) => AgentDecision
export type PolicyFactory = (context: { seed: number; cast: CastMember[] }) => ScopedPolicy
export interface PairedOptions { pairs: number; seed: number }
export interface PairResult {
  seedCluster: number
  playerCount: 6 | 12
  focalRole: Role
  focalSeatId: string
  candidate: GameResult
  legacy: GameResult
}
export interface GameResult {
  winner: Winner | 'draw'
  focalWon: boolean
  rounds: number
  decisions: number
  focalDecisions: number
  fallbacks: number
  focalFallbacks: number
  passes: number
}

function hashText(value: string) {
  return value.split('').reduce((hash, character, index) => hash + character.charCodeAt(0) * (index + 11), 0)
}
/** Same initial suspicion noise as the original game engine; unrelated to the private role seed. */
function legacyNoise(salt: number, value: string) {
  let mixed = (salt ^ Math.imul(hashText(value), 0x45d9f3b)) >>> 0
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b) >>> 0
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b) >>> 0
  mixed ^= mixed >>> 16
  return (mixed >>> 0) / 4294967295
}
function rng(seed: number) {
  let state = seed >>> 0
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296 }
}

/**
 * Reuses the original heuristics rather than an invented weaker baseline.
 * Every legacy instance contains only one seat's actual role/knowledge. Other
 * living roles are placeholders; Mafia partners are the one authorized exception.
 * The inert dead observer only satisfies the old solo engine's userId contract.
 */
export const createLegacyPolicy: PolicyFactory = ({ seed, cast }) => {
  const histories = new Map<string, { state: GameState; seen: Set<string> }>()
  return observation => {
    const previous = histories.get(observation.seatId)
    if (previous && previous.state.id !== observation.gameId) throw new Error('Legacy private memory cannot cross games.')
    const remembered = previous?.state.players.find(player => player.id === observation.seatId)
    const players: Player[] = observation.players.map(seat => {
      const persona = cast.find(item => item.id === seat.id) ?? { ...ALL_PERSONAS[0], id: seat.id, name: seat.name, personality: HUMAN_PERSONALITY }
      const own = seat.id === observation.seatId
      const role = own ? observation.ownKnowledge.role
        : observation.ownKnowledge.mafiaPartnerIds.includes(seat.id) ? 'mafia' : seat.revealedRole ?? 'villager'
      const traits = persona.personality.traits
      const suspicion = own && remembered ? { ...remembered.suspicion } : Object.fromEntries(observation.players.filter(target => target.id !== seat.id).map(target => [
        target.id, Math.round(41 + (50 - traits.socialTrust) * 0.12 + legacyNoise(seed + hashText(seat.id), target.id) * (18 + traits.volatility * 0.12)),
      ]))
      if (own) {
        for (const id of observation.ownKnowledge.mafiaPartnerIds) suspicion[id] = 0
        for (const [id, result] of Object.entries(observation.ownKnowledge.investigations)) suspicion[id] = result === 'mafia' ? 100 : 0
      }
      return { ...persona, id: seat.id, name: seat.name, alive: seat.alive, role, isHuman: false,
        agentRuntime: { temperature: 0.5 }, suspicion, knowledge: own ? { ...observation.ownKnowledge.investigations } : {},
        ...(own && observation.ownKnowledge.lastProtectedId ? { lastProtectedId: observation.ownKnowledge.lastProtectedId } : {}) }
    })
    // The original centralized Mafia choice uses the first Mafia seat. Here the
    // actor nominates for itself; teammate roles remain scoped private knowledge.
    players.sort((left, right) => Number(right.id === observation.seatId) - Number(left.id === observation.seatId))
    const observer: Player = { ...players[0], id: '__inert_observer__', name: 'Inert observer', alive: false, role: 'villager', isHuman: true, knowledge: {}, suspicion: {} }
    let state: GameState = { id: observation.gameId, seed, round: observation.round, phase: observation.phase,
      players: [...players, observer], userId: observer.id, transcript: previous?.state.transcript ?? [],
      revealedIds: observation.players.filter(player => !!player.revealedRole).map(player => player.id), dawnProtected: false, votes: [] }
    const seen = previous?.seen ?? new Set<string>()
    for (const event of observation.publicEvents) {
      if (seen.has(event.id)) continue
      seen.add(event.id)
      if (event.kind === 'speech') {
        state = appendTranscript({ ...state, phase: event.phase === 'lobby' ? 'discussion' : event.phase, round: event.round }, event.speaker, event.text, 'speech', event.speakerId)
        // Generated legacy event IDs contain wall time; retain the authoritative ID.
        state.transcript[state.transcript.length - 1] = { ...event, phase: event.phase === 'lobby' ? 'discussion' : event.phase }
      } else state.transcript = [...state.transcript, { ...event, phase: event.phase === 'lobby' ? 'discussion' : event.phase }]
    }
    state.phase = observation.phase; state.round = observation.round
    histories.set(observation.seatId, { state, seen })
    const actor = state.players.find(player => player.id === observation.seatId)!
    const envelope = decisionEnvelope(observation)
    if (!actor.alive) return { ...envelope, action: { type: 'pass' }, source: 'deterministic' }
    if (observation.phase === 'discussion') {
      return { ...envelope, action: { type: 'speak' }, speechIntent: { text: generateAgentStatement(state, actor), evidenceIds: [] }, source: 'deterministic' }
    }
    let targetId: string | undefined
    if (observation.phase === 'vote') targetId = resolveVote(state).votes.find(vote => vote.voterId === actor.id)?.targetId
    else if (observation.phase === 'night' && actor.role !== 'villager') {
      const resolution = resolveNight(state)
      const updated = resolution.players.find(player => player.id === actor.id)!
      if (actor.role === 'mafia') targetId = resolution.dawnVictimId
      else if (actor.role === 'doctor') targetId = updated.lastProtectedId
      else targetId = Object.keys(updated.knowledge).find(id => !(id in actor.knowledge))
    }
    return { ...envelope, action: targetId ? { type: observation.phase === 'night' ? 'night' : 'vote', targetId } : { type: 'pass' }, source: 'deterministic' }
  }
}

const createCandidatePolicy: PolicyFactory = () => {
  const memories = new Map<string, SeatMemory>()
  return observation => {
    const memory = updateSeatMemory(observation, memories.get(observation.seatId))
    memories.set(observation.seatId, memory)
    return deterministicDecision(observation, memory)
  }
}

/** The real allowlist projection is used; these inert room fields have no runtime or spending effects. */
function observationRoom(game: MultiplayerMatch): StoredRoom {
  return { schemaVersion: 1, id: game.id, code: 'OFFLINE', revision: 0, hostId: '', createdAt: 0, expiresAt: Number.MAX_SAFE_INTEGER,
    mode: 'practice', playerCount: game.players.length as 6 | 12, voiceEnabled: false, members: [], game,
    floor: { status: 'idle' }, humanSpeakingIds: [], coordinatorEpoch: 0, nextAgentAt: 0, lastHumanSpeechAt: 0,
    speechCounts: {}, observationVersions: {}, commandReceipts: {}, budget: { capUsd: 0, spentUsd: 0, reservedUsd: 0, mode: 'text' },
    budgetState: { version: 1, currency: 'USD', limitMicros: 0, essentialReserveMicros: 0, overheadReserveMicros: 0, sequence: 0, reservations: [] } }
}
function legalDecision(observation: AgentObservation, decision: AgentDecision) {
  if (Object.entries(decisionEnvelope(observation)).some(([key, value]) => decision[key as keyof AgentDecision] !== value)) return false
  if (decision.action.type === 'pass') return true
  const action = observation.legalActions.find(legal => legal.type === decision.action.type)
  if (!action) return false
  if (action.type === 'speak') return !!decision.speechIntent?.text.trim() && decision.speechIntent.text.length <= 1200
  return !!decision.action.targetId && action.targetIds.includes(decision.action.targetId)
}

function simulate(initial: MultiplayerMatch, focalSeatId: string, focalPolicy: ScopedPolicy, opponentPolicy: ScopedPolicy, orderSeed: number): GameResult {
  const game = structuredClone(initial)
  const room = observationRoom(game)
  let decisions = 0, focalDecisions = 0, fallbacks = 0, focalFallbacks = 0, passes = 0
  function act(seatId: string) {
    const observation = projectAgentObservation(room, seatId, game.phaseStartedAt)
    decisions++; if (seatId === focalSeatId) focalDecisions++
    let decision: AgentDecision
    try {
      decision = (seatId === focalSeatId ? focalPolicy : opponentPolicy)(structuredClone(observation))
      if (!legalDecision(observation, decision)) throw new Error('Illegal scoped policy result.')
    } catch {
      fallbacks++; if (seatId === focalSeatId) focalFallbacks++
      // Count failures; never quietly replace them with another strategic policy.
      decision = { ...decisionEnvelope(observation), action: { type: 'pass' }, source: 'deterministic' }
    }
    if (decision.action.type === 'pass') passes++
    if (game.phase === 'discussion') {
      if (decision.action.type === 'speak') submitMatchSpeech(game, seatId, decision.speechIntent!.text, game.phaseStartedAt)
    } else submitMatchAction(game, seatId, game.phase as 'night' | 'vote', decision.action.type === 'pass' ? null : decision.action.targetId ?? null)
  }
  for (let step = 0; step < MAX_ROUNDS * 6 && game.phase !== 'game-over'; step++) {
    if (game.round > MAX_ROUNDS) break
    if (game.phase === 'discussion') {
      // Fixed equal speaking opportunities; the same schedule applies to both arms.
      for (let pass = 0; pass < 2; pass++) {
        const speakers = game.players.filter(player => player.alive).sort((left, right) => legacyNoise(orderSeed + game.round * 37 + pass * 1009, left.id) - legacyNoise(orderSeed + game.round * 37 + pass * 1009, right.id))
        for (const speaker of speakers) act(speaker.id)
      }
    } else if (game.phase === 'night' || game.phase === 'vote') {
      for (const actor of game.players.filter(player => player.alive && (game.phase === 'vote' || player.role !== 'villager'))) act(actor.id)
    }
    advanceMatch(game, (game.deadline ?? game.phaseStartedAt) + 1)
  }
  const focal = game.players.find(player => player.id === focalSeatId)!
  return { winner: game.winner ?? 'draw', focalWon: game.winner === (focal.role === 'mafia' ? 'mafia' : 'town'),
    rounds: Math.min(game.round, MAX_ROUNDS), decisions, focalDecisions, fallbacks, focalFallbacks, passes }
}

export function pairedOptions(args: string[]): PairedOptions {
  const values: Record<string, number> = {}
  for (let index = 0; index < args.length; index += 2) {
    if (!['--pairs', '--seed'].includes(args[index]) || args[index] in values) throw new Error(`Unknown or repeated argument: ${args[index]}`)
    values[args[index]] = Number(args[index + 1])
  }
  const result = { pairs: values['--pairs'] ?? 8, seed: values['--seed'] ?? 20260913 }
  validateOptions(result)
  return result
}
function validateOptions(options: PairedOptions) {
  if (!Number.isInteger(options.pairs) || options.pairs < 8 || options.pairs > 200 || options.pairs % 8) throw new Error('--pairs must be a multiple of 8 between 8 and 200, balancing every role and table size.')
  if (!Number.isSafeInteger(options.seed) || options.seed < 1 || options.seed > 2147483646) throw new Error('--seed must be an integer between 1 and 2147483646.')
}
function balanced(rows: PairResult[], field: 'candidate' | 'legacy') {
  const cells = COUNTS.flatMap(count => ROLES.map(role => rows.filter(row => row.playerCount === count && row.focalRole === role)))
  if (cells.some(cell => !cell.length)) throw new Error('Every table-size/role cell is required for a balanced estimate.')
  return cells.reduce((sum, cell) => sum + cell.filter(row => row[field].focalWon).length / cell.length, 0) / cells.length
}
export function pairedBootstrap(rows: PairResult[], seed = 12345) {
  const clusters = [...new Set(rows.map(row => row.seedCluster))].map(id => rows.filter(row => row.seedCluster === id))
  if (clusters.length < 2) return { seedClusters: clusters.length, samples: 0, lower95: null, upper95: null }
  const random = rng(seed)
  const estimates = Array.from({ length: BOOTSTRAP_SAMPLES }, () => {
    const sample = Array.from({ length: clusters.length }, () => clusters[Math.floor(random() * clusters.length)]).flat()
    return balanced(sample, 'candidate') - balanced(sample, 'legacy')
  }).sort((left, right) => left - right)
  return { seedClusters: clusters.length, samples: BOOTSTRAP_SAMPLES, lower95: estimates[Math.floor(BOOTSTRAP_SAMPLES * 0.025)], upper95: estimates[Math.ceil(BOOTSTRAP_SAMPLES * 0.975) - 1] }
}

export function runPairedEvaluation(options: PairedOptions = pairedOptions([]), candidateFactory: PolicyFactory = createCandidatePolicy) {
  validateOptions(options)
  const rows: PairResult[] = []
  for (let cluster = 0; cluster < options.pairs / 8; cluster++) {
    const seed = options.seed + cluster
    for (const playerCount of COUNTS) {
      const extra: Persona = { ...ALL_PERSONAS[0], id: 'guest', name: 'Quinn Frost', monogram: 'QF' }
      const cast = rotatePersonaProfiles([extra, ...ALL_PERSONAS].slice(0, playerCount), seed)
      const initial = createMultiplayerMatch({ id: `paired-${seed}-${playerCount}`, roleSeed: createHash('sha256').update(`paired-private-world-v1:${seed}:${playerCount}`).digest('hex'), now: 1000,
        seats: cast.map(persona => ({ id: persona.id, name: persona.name, avatarId: persona.id, color: persona.color, personality: persona.personality, isHuman: false })) })
      for (const focalRole of ROLES) {
        const eligible = initial.players.filter(player => player.role === focalRole)
        const focalSeatId = eligible[cluster % eligible.length].id
        const context = { seed, cast }
        rows.push({ seedCluster: seed, playerCount, focalRole, focalSeatId,
          candidate: simulate(initial, focalSeatId, candidateFactory(context), createLegacyPolicy(context), seed),
          legacy: simulate(initial, focalSeatId, createLegacyPolicy(context), createLegacyPolicy(context), seed) })
      }
    }
  }
  const candidateWinRate = balanced(rows, 'candidate'), legacyWinRate = balanced(rows, 'legacy')
  const interval = pairedBootstrap(rows, options.seed ^ 0x70616972)
  const fallbackCount = rows.reduce((sum, row) => sum + row.candidate.fallbacks + row.legacy.fallbacks, 0)
  return {
    mode: 'free deterministic whole-game comparison', seed: options.seed, pairs: rows.length, games: rows.length * 2,
    candidatePolicy: candidateFactory === createCandidatePolicy ? 'current deterministic policy with seat-private memory' : 'injected synchronous test policy',
    opponentPolicy: 'original deterministic policy through a scoped legacy adapter',
    roleBalancedWinRate: { candidate: candidateWinRate, legacy: legacyWinRate, difference: candidateWinRate - legacyWinRate },
    paired95PercentInterval: interval,
    roles: ROLES.map(role => {
      const selected = rows.filter(row => row.focalRole === role)
      return { role, pairs: selected.length, candidateWinRate: selected.filter(row => row.candidate.focalWon).length / selected.length, legacyWinRate: selected.filter(row => row.legacy.focalWon).length / selected.length }
    }),
    draws: { candidate: rows.filter(row => row.candidate.winner === 'draw').length, legacy: rows.filter(row => row.legacy.winner === 'draw').length },
    fallbacks: { candidate: rows.reduce((sum, row) => sum + row.candidate.fallbacks, 0), legacy: rows.reduce((sum, row) => sum + row.legacy.fallbacks, 0) },
    providerCalls: 0, costUsd: 0,
    acceptanceGate: { scope: 'offline policy comparison only', requiredDifference: 0.08, minimumPairs: 200,
      passed: rows.length >= 200 && candidateWinRate - legacyWinRate >= 0.08 && interval.lower95 !== null && interval.lower95 > 0 && fallbackCount === 0 },
    limitations: [
      'Only one focal seat changes policy in a pair. Roles, cast, private world seed, opponents and speaking schedule are otherwise identical.',
      'Legacy speech, vote and night choices call the original engine; its initial suspicion formula is reproduced. Unknown roles are placeholders and only the focal seat\'s own knowledge is supplied.',
      'The old centralized Mafia selector is adapted to individual nominations, and solo-human first-night immunity is absent. Both arms use the same authoritative multiplayer rules.',
      'Each living player receives two scripted speaking opportunities per day. There are no humans, voice interruptions, private Mafia chat or paid models in this benchmark.',
      'Draws at the 20-round safety bound count as non-wins. Invalid or failed decisions count as fallbacks and pass; they are never silently replaced by another strategy.',
      'Confidence intervals resample whole original seed clusters, preserving all roles and both sizes. A single cluster has no interval; a small number of clusters is weak evidence.',
      'A positive result against this fixed legacy population does not establish live-AI superiority, strength against heterogeneous or human opponents, or deployed latency.',
    ], rows,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(runPairedEvaluation(pairedOptions(process.argv.slice(2))), null, 2)) }
  catch (error) { console.error(error instanceof Error ? error.message : 'Paired evaluation failed.'); process.exitCode = 1 }
}
