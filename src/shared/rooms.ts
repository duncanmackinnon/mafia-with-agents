import type { GamePhase, PersonalityProfile, PlayerCount, Role, Winner } from '../domain/types'

/** Wire types intentionally contain no complete player or game state. */
export type RoomPhase = 'lobby' | GamePhase
export type ConnectionState = 'offline' | 'connecting' | 'connected' | 'reconnecting'
export type VoiceChannel = 'public' | 'mafia'
export interface PublicSeat {
  id: string
  name: string
  avatarId: string
  color: string
  isHuman: boolean
  alive: boolean
  connected: boolean
  ready: boolean
  controller: 'human' | 'agent' | 'proxy'
  revealedRole?: Role
}
export interface RevealedBallot {
  voterId: string
  targetId: string | null
}
export interface PublicEvent {
  id: string
  sequence: number
  round: number
  phase: RoomPhase
  speakerId?: string
  speaker: string
  text: string
  kind: 'speech' | 'system'
  createdAt: number
  interrupted?: boolean
  revealedBallots?: RevealedBallot[]
}
export interface FloorState {
  utteranceId?: string
  speakerId?: string
  status: 'idle' | 'preparing' | 'speaking' | 'interrupted'
  caption?: string
}
export interface BudgetView {
  capUsd: number
  spentUsd: number
  reservedUsd: number
  mode: 'enhanced' | 'text'
  reason?: string
}
export interface RoomView {
  id: string
  code: string
  gameId: string | null
  revision: number
  phaseId: string
  phase: RoomPhase
  round: number
  playerCount: PlayerCount
  seats: PublicSeat[]
  hostId: string
  deadline: number | null
  serverTime: number
  transcript: PublicEvent[]
  floor: FloorState
  humanSpeakingIds: string[]
  /** Ephemeral recognized words; never evidence until the identified stream commits. */
  humanCaptions?: { seatId: string; text: string }[]
  votes: { voterId: string; targetId: string }[]
  voteSubmissionCount: number
  /** Living seat IDs that have called the vote during the current Day discussion. */
  voteCallIds?: string[]
  /** Majority count required to end Day discussion early and open the ballot. */
  voteCallQuorum?: number
  winner?: Winner
  suspended: boolean
  voice: { enabled: boolean; available: boolean }
  budget: BudgetView
}
export interface SelfView {
  seatId: string
  role?: Role
  teammates: { id: string; name: string }[]
  investigations: { targetId: string; result: 'mafia' | 'not-mafia' }[]
  lastProtectedId?: string
  nightTargetId?: string
  privateNotice?: string
  legalTargetIds: string[]
  submitted: boolean
  roleAcknowledged: boolean
  mafiaMessages: PublicEvent[]
  /** Populated only for living Mafia during night; omitted from non-Mafia snapshots. */
  mafiaFloor?: FloorState
  mafiaSpeakingIds?: string[]
  mafiaCaptions?: { seatId: string; text: string }[]
  capabilities: {
    ready: boolean
    start: boolean
    acknowledge: boolean
    speak: boolean
    vote: boolean
    night: boolean
    mafiaChat: boolean
    rematch: boolean
  }
}
export interface RoomSnapshot { room: RoomView; self: SelfView }
export interface CreateRoomInput {
  name: string
  avatarId: string
  playerCount: PlayerCount
  mode: 'practice' | 'online'
  voiceEnabled: boolean
}
export interface JoinRoomInput { code: string; name: string; avatarId: string }
export type RoomAction =
  | { type: 'ready'; payload: { ready: boolean } }
  | { type: 'avatar'; payload: { avatarId: string } }
  | { type: 'start' | 'acknowledge' | 'advance' | 'rematch' | 'leave'; payload?: undefined }
  | { type: 'vote' | 'night'; payload: { targetId: string } }
  | { type: 'statement' | 'mafia-chat'; payload: { text: string } }
export type RoomCommand = RoomAction & { commandId: string; gameId: string | null; phaseId: string }
export interface RoomError { error: string; code?: string }

/** Constructed by room authority; never include a role seed or another seat's memory. */
export interface AgentObservation {
  roomId: string
  gameId: string
  phaseId: string
  decisionWindowId: string
  observationVersion: number
  seatId: string
  round: number
  phase: GamePhase
  deadline: number | null
  players: PublicSeat[]
  publicEvents: PublicEvent[]
  ownKnowledge: {
    role: Role
    investigations: Record<string, 'mafia' | 'not-mafia'>
    mafiaPartnerIds: string[]
    lastProtectedId?: string
    mafiaMessages: PublicEvent[]
  }
  legalActions: { type: 'vote' | 'night' | 'speak' | 'pass'; targetIds: string[] }[]
  personality?: PersonalityProfile
}
export interface PublicSpeechIntent {
  text: string
  evidenceIds: string[]
  targetId?: string
  claimKind?: 'public-evidence' | 'authorized-role-claim' | 'deliberate-bluff' | 'question'
}
export interface AgentDecision {
  gameId: string
  phaseId: string
  decisionWindowId: string
  observationVersion: number
  seatId: string
  action: { type: 'vote' | 'night' | 'speak' | 'pass'; targetId?: string }
  speechIntent?: PublicSpeechIntent
  /** True when the agent considers discussion ready to move to a vote (P2-3 Option A). */
  readyToVote?: boolean
  beliefs?: { targetId: string; mafiaProbability: number; evidenceIds: string[] }[]
  justification?: string
  source: 'model' | 'deterministic'
}
export interface AudioUiState {
  available: boolean
  connected: boolean
  connecting: boolean
  channel?: VoiceChannel
  micEnabled: boolean
  playbackEnabled: boolean
  pushToTalk: boolean
  error: string
  microphones: { deviceId: string; label: string }[]
  selectedMicrophoneId: string
}
