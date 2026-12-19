/** Shared authoritative rules. Browser use is limited to the local fallback room coordinator. */
import { hmacSha256Hex } from '../lib/sha256.js'
import type { GamePhase, PersonalityProfile, PlayerCount, Role, Winner } from './types.js'
import type { RevealedBallot } from '../shared/rooms.js'

export interface MatchSeat {
  id: string
  name: string
  avatarId: string
  color: string
  isHuman: boolean
  personality?: PersonalityProfile
  voiceId?: string
}
export interface MatchPlayer extends MatchSeat {
  role: Role
  alive: boolean
  knowledge: Record<string, 'mafia' | 'not-mafia'>
  lastProtectedId?: string
}
export interface MatchEvent {
  id: string
  sequence: number
  round: number
  phase: GamePhase
  createdAt: number
  speakerId?: string
  speaker: string
  text: string
  kind: 'speech' | 'system'
  audience: 'public' | string[]
  interrupted?: boolean
  revealedBallots?: RevealedBallot[]
}
export interface MultiplayerMatch {
  id: string
  roleSeed: string
  round: number
  phase: GamePhase
  phaseNumber: number
  phaseId: string
  phaseStartedAt: number
  deadline: number | null
  players: MatchPlayer[]
  events: MatchEvent[]
  eventSequence: number
  publicSequence: number
  nightActions: Record<string, string | null>
  ballots: Record<string, string | null>
  revealedVotes: { voterId: string; targetId: string }[]
  acknowledged: string[]
  /** Living players who have called the vote during the current Day discussion (majority triggers Vote). */
  voteCalls?: string[]
  privateNotices: Record<string, string>
  revealedIds: string[]
  winner?: Winner
}
export class GameRuleError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = 'GameRuleError' }
}
export const PHASE_SECONDS = { 'role-reveal': 30, night: 45, dawn: 8, vote: 30, verdict: 8 } as const
export const OPENING_DISCUSSION_SECONDS: Readonly<Record<PlayerCount, number>> = { 6: 60, 12: 90 }
export const MATCH_MAFIA_COUNT: Readonly<Record<PlayerCount, number>> = { 6: 2, 12: 3 }
function keyedOrder(seed: string, purpose: string, value: string) {
  return hmacSha256Hex(seed, `${purpose}:${value}`)
}
function duration(phase: GamePhase, count: number, round: number): number | null {
  if (phase === 'game-over') return null
  if (phase === 'discussion') {
    if (round === 0) return count === 12 ? OPENING_DISCUSSION_SECONDS[12] : OPENING_DISCUSSION_SECONDS[6]
    return count === 12 ? 360 : 180
  }
  return PHASE_SECONDS[phase]
}
export function addMatchEvent(
  game: MultiplayerMatch, text: string, now: number,
  options: { speakerId?: string; audience?: 'public' | string[]; kind?: 'speech' | 'system'; revealedBallots?: RevealedBallot[] } = {},
): MatchEvent {
  const audience = options.audience ?? 'public'
  const sequence = audience === 'public' ? ++game.publicSequence : ++game.eventSequence
  const event: MatchEvent = {
    id: `${game.id}:${audience === 'public' ? 'public' : 'private'}:${sequence}`,
    sequence, round: game.round, phase: game.phase, createdAt: now,
    speakerId: options.speakerId,
    speaker: game.players.find(player => player.id === options.speakerId)?.name ?? 'Moderator',
    text, kind: options.kind ?? 'system', audience,
    ...(options.revealedBallots ? { revealedBallots: options.revealedBallots } : {}),
  }
  game.events.push(event)
  return event
}
export function createMultiplayerMatch(config: { id: string; roleSeed: string; seats: MatchSeat[]; now: number }): MultiplayerMatch {
  const seatCount = config.seats.length
  if ((seatCount !== 6 && seatCount !== 12) || new Set(config.seats.map(p => p.id)).size !== seatCount) {
    throw new GameRuleError('INVALID_SEATS', 'A game needs six or twelve unique seats.')
  }
  if (config.roleSeed.length < 32) throw new GameRuleError('INVALID_SEED', 'A private random role seed is required.')
  const roles: Role[] = [
    ...Array.from({ length: MATCH_MAFIA_COUNT[seatCount] }, () => 'mafia' as const), 'sheriff', 'doctor',
  ]
  while (roles.length < seatCount) roles.push('villager')
  const shuffledSeats = [...config.seats].sort((a, b) => keyedOrder(config.roleSeed, 'deal', a.id).localeCompare(keyedOrder(config.roleSeed, 'deal', b.id)))
  const dealt = new Map(shuffledSeats.map((seat, index) => [seat.id, roles[index]]))
  const game: MultiplayerMatch = {
    id: config.id, roleSeed: config.roleSeed, round: 0, phase: 'role-reveal', phaseNumber: 1,
    phaseId: `${config.id}:1`, phaseStartedAt: config.now, deadline: config.now + PHASE_SECONDS['role-reveal'] * 1000,
    players: config.seats.map(seat => ({ ...seat, role: dealt.get(seat.id)!, alive: true, knowledge: {} })),
    events: [], eventSequence: 0, publicSequence: 0, nightActions: {}, ballots: {}, revealedVotes: [],
    acknowledged: config.seats.filter(seat => !seat.isHuman).map(seat => seat.id), voteCalls: [], privateNotices: {}, revealedIds: [],
  }
  addMatchEvent(game, 'The table is full. Your role is yours alone; read it before the first night.', config.now)
  return game
}
export function legalMatchTargets(game: MultiplayerMatch, seatId: string, action: 'vote' | 'night'): string[] {
  const actor = game.players.find(player => player.id === seatId)
  if (!actor?.alive || game.phase !== (action === 'vote' ? 'vote' : 'night')) return []
  const allowSelf = action === 'night' && actor.role === 'doctor'
  let targets = game.players.filter(player => player.alive && (allowSelf || player.id !== seatId))
  if (action === 'vote') return targets.map(player => player.id)
  if (actor.role === 'villager') return []
  if (actor.role === 'mafia') targets = targets.filter(player => player.role !== 'mafia')
  if (actor.role === 'sheriff') {
    const fresh = targets.filter(player => !(player.id in actor.knowledge))
    if (fresh.length) targets = fresh
  }
  if (actor.role === 'doctor' && actor.lastProtectedId) {
    const different = targets.filter(player => player.id !== actor.lastProtectedId)
    if (different.length) targets = different
  }
  return targets.map(player => player.id)
}
export function submitMatchAction(game: MultiplayerMatch, actorId: string, type: 'night' | 'vote', targetId: string | null) {
  const actor = game.players.find(player => player.id === actorId)
  if (!actor?.alive || game.phase !== type) throw new GameRuleError('WRONG_PHASE', 'That action is not available now.')
  if (type === 'night' && actor.role === 'villager') throw new GameRuleError('NO_NIGHT_ACTION', 'Villagers have no night action.')
  const submissions = type === 'night' ? game.nightActions : game.ballots
  if (actorId in submissions) throw new GameRuleError('ALREADY_SUBMITTED', 'Your choice is already sealed.')
  if (targetId !== null && !legalMatchTargets(game, actorId, type).includes(targetId)) {
    throw new GameRuleError('ILLEGAL_TARGET', 'Choose one of the available targets.')
  }
  submissions[actorId] = targetId
}
export function submitMatchSpeech(game: MultiplayerMatch, actorId: string, text: string, now: number, mafiaOnly = false) {
  const actor = game.players.find(player => player.id === actorId)
  if (!actor?.alive || game.phase !== (mafiaOnly ? 'night' : 'discussion') || (mafiaOnly && actor.role !== 'mafia')) {
    throw new GameRuleError('CANNOT_SPEAK', 'You cannot speak in this channel now.')
  }
  const clean = text.trim()
  if (!clean || clean.length > 1200) throw new GameRuleError('INVALID_TEXT', 'Use between one and 1,200 characters.')
  const count = game.events.filter(event => event.kind === 'speech' && (mafiaOnly ? event.audience !== 'public' : event.audience === 'public')).length
  if (count >= (mafiaOnly ? 1000 : 2000)) throw new GameRuleError('TRANSCRIPT_LIMIT', 'This match has reached its message limit. You can still complete your game actions.')
  return addMatchEvent(game, clean, now, {
    speakerId: actorId, kind: 'speech',
    audience: mafiaOnly ? game.players.filter(player => player.alive && player.role === 'mafia').map(player => player.id) : 'public',
  })
}
export function matchWinner(game: MultiplayerMatch): Winner | undefined {
  const living = game.players.filter(player => player.alive)
  const mafia = living.filter(player => player.role === 'mafia').length
  return mafia === 0 ? 'town' : mafia >= living.length - mafia ? 'mafia' : undefined
}
export function voteCallQuorum(livingCount: number): number {
  return Math.floor(livingCount / 2) + 1
}
export function submitVoteCall(game: MultiplayerMatch, actorId: string): boolean {
  const actor = game.players.find(player => player.id === actorId)
  if (!actor?.alive || game.phase !== 'discussion') {
    throw new GameRuleError(
      'WRONG_PHASE',
      game.round === 0
        ? 'Only living players can signal ready for Night 1 during opening discussion.'
        : 'Only living players can call the vote during Day discussion.',
    )
  }
  game.voteCalls ??= []
  if (game.voteCalls.includes(actorId)) return false
  game.voteCalls.push(actorId)
  return true
}
export function hasVoteCallQuorum(game: MultiplayerMatch): boolean {
  if (game.phase !== 'discussion') return false
  const living = game.players.filter(player => player.alive)
  if (!living.length) return false
  const calls = new Set(game.voteCalls ?? [])
  const count = living.filter(player => calls.has(player.id)).length
  return count >= voteCallQuorum(living.length)
}
function enterPhase(game: MultiplayerMatch, phase: GamePhase, now: number, text: string) {
  game.phase = phase
  game.phaseId = `${game.id}:${++game.phaseNumber}`
  game.phaseStartedAt = now
  game.voteCalls = []
  const seconds = duration(phase, game.players.length, game.round)
  game.deadline = seconds === null ? null : now + seconds * 1000
  addMatchEvent(game, text, now)
}
function finishIfWon(game: MultiplayerMatch, now: number) {
  const winner = matchWinner(game)
  if (!winner) return false
  game.winner = winner
  game.revealedIds = game.players.map(player => player.id)
  enterPhase(game, 'game-over', now, winner === 'town' ? 'The last Mafia member is gone. The town wins.' : 'The Mafia controls the table. The Mafia wins.')
  return true
}
function resolveNight(game: MultiplayerMatch, now: number) {
  const living = game.players.filter(player => player.alive)
  const nominations = new Map<string, number>()
  for (const actor of living.filter(player => player.role === 'mafia')) {
    const target = game.nightActions[actor.id]
    if (target && legalMatchTargets(game, actor.id, 'night').includes(target)) nominations.set(target, (nominations.get(target) ?? 0) + 1)
  }
  const highest = Math.max(0, ...nominations.values())
  const ties = [...nominations].filter(([, count]) => count === highest).map(([id]) => id)
  const killedTarget = ties.sort((a, b) => keyedOrder(game.roleSeed, `night:${game.round}`, a).localeCompare(keyedOrder(game.roleSeed, `night:${game.round}`, b)))[0]
  const doctor = living.find(player => player.role === 'doctor')
  const sheriff = living.find(player => player.role === 'sheriff')
  const protectedId = doctor ? game.nightActions[doctor.id] : undefined
  const investigatedId = sheriff ? game.nightActions[sheriff.id] : undefined
  game.privateNotices = {}
  if (doctor && protectedId) {
    doctor.lastProtectedId = protectedId
    game.privateNotices[doctor.id] = protectedId === doctor.id
      ? 'You protected yourself.'
      : `You protected ${game.players.find(p => p.id === protectedId)?.name}.`
  } else if (doctor) doctor.lastProtectedId = undefined
  if (sheriff && investigatedId) {
    const investigated = game.players.find(player => player.id === investigatedId)!
    sheriff.knowledge[investigatedId] = investigated.role === 'mafia' ? 'mafia' : 'not-mafia'
    game.privateNotices[sheriff.id] = `Investigation result: ${investigated.name} is ${investigated.role === 'mafia' ? 'Mafia' : 'not Mafia'}.`
  }
  for (const mafia of living.filter(player => player.role === 'mafia')) {
    game.privateNotices[mafia.id] = killedTarget ? `The Mafia selected ${game.players.find(p => p.id === killedTarget)?.name}.` : 'The Mafia did not select a target.'
  }
  const victim = killedTarget && killedTarget !== protectedId ? game.players.find(player => player.id === killedTarget) : undefined
  if (victim) { victim.alive = false; game.revealedIds.push(victim.id) }
  if (victim) addMatchEvent(game, `${victim.name} did not survive the night. Their role was ${victim.role}.`, now)
  if (!finishIfWon(game, now)) enterPhase(game, 'dawn', now, victim ? 'Dawn arrives. The town gathers again.' : 'Dawn arrives. Nobody died last night.')
}
function resolveVote(game: MultiplayerMatch, now: number) {
  const totals = new Map<string, number>()
  const revealedBallots: RevealedBallot[] = []
  game.revealedVotes = []
  for (const player of game.players.filter(p => p.alive)) {
    const targetId = game.ballots[player.id]
    if (targetId && legalMatchTargets(game, player.id, 'vote').includes(targetId)) {
      game.revealedVotes.push({ voterId: player.id, targetId })
      revealedBallots.push({ voterId: player.id, targetId })
      totals.set(targetId, (totals.get(targetId) ?? 0) + 1)
    } else revealedBallots.push({ voterId: player.id, targetId: null })
  }
  const highest = Math.max(0, ...totals.values())
  const leaders = [...totals].filter(([, count]) => count === highest)
  const eliminated = leaders.length === 1 ? game.players.find(p => p.id === leaders[0][0]) : undefined
  const names = new Map(game.players.map((player) => [player.id, player.name]))
  const summary = revealedBallots.map(({ voterId, targetId }) => `${names.get(voterId)} ${targetId ? `voted for ${names.get(targetId)}` : 'abstained'}`)
  addMatchEvent(game, `Votes: ${summary.join('; ')}.`, now, { revealedBallots })
  if (eliminated) { eliminated.alive = false; game.revealedIds.push(eliminated.id) }
  addMatchEvent(game, eliminated ? `${eliminated.name} is eliminated and revealed as ${eliminated.role}.` : 'No player has a unique winning total. Nobody is eliminated.', now)
  if (!finishIfWon(game, now)) enterPhase(game, 'verdict', now, 'The votes are revealed. Take a moment to compare them.')
}
export function advanceMatch(game: MultiplayerMatch, now: number) {
  if (game.phase === 'role-reveal') {
    enterPhase(game, 'discussion', now, 'Before the first night falls, take a moment to talk around the table.')
  } else if (game.phase === 'verdict' || (game.phase === 'discussion' && game.round === 0)) {
    game.round += 1
    game.nightActions = {}; game.ballots = {}; game.privateNotices = {}; game.revealedVotes = []
    enterPhase(game, 'night', now, `Night ${game.round}. The town closes its eyes.`)
  } else if (game.phase === 'night') resolveNight(game, now)
  else if (game.phase === 'dawn') enterPhase(game, 'discussion', now, `Day ${game.round}. Compare stories and make your case.`)
  else if (game.phase === 'discussion') { game.ballots = {}; enterPhase(game, 'vote', now, 'Seal your vote. Choices will be revealed together.') }
  else if (game.phase === 'vote') resolveVote(game, now)
}
export function canAdvanceEarly(game: MultiplayerMatch) {
  if (game.phase === 'role-reveal') return game.players.every(player => game.acknowledged.includes(player.id))
  if (game.phase === 'discussion') return hasVoteCallQuorum(game)
  if (game.phase === 'night') return game.players.filter(player => player.alive && player.role !== 'villager').every(player => player.id in game.nightActions)
  if (game.phase === 'vote') return game.players.filter(player => player.alive).every(player => player.id in game.ballots)
  return false
}
