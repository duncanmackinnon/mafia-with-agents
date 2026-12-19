import type { MultiplayerMatch } from '../../src/domain/multiplayerEngine.js'
import type { BudgetView, FloorState, VoiceChannel } from '../../src/shared/rooms.js'
import type { BudgetState } from '../agents/budget.js'

export interface RoomMember {
  id: string
  guestHash: string
  name: string
  avatarId: string
  joinedAt: number
  ready: boolean
  lastSeenAt: number
  disconnectedAt?: number
  leftAt?: number
  proxy: boolean
  controlEpoch: number
}
/** Persisted privately. Neither this type nor a spread of it is a wire response. */
export interface StoredRoom {
  schemaVersion: 1
  id: string
  code: string
  revision: number
  hostId: string
  createdAt: number
  expiresAt: number
  mode: 'practice' | 'online'
  playerCount: 6 | 12
  voiceEnabled: boolean
  agentNameSeed?: number
  members: RoomMember[]
  game: MultiplayerMatch | null
  floor: FloorState
  pendingSpeeches?: Record<string, { gameId: string; phaseId: string; round: number; seatId: string; text: string; createdAt: number; channel?: VoiceChannel }>
  humanSpeakingIds: string[]
  humanCaptions?: Record<string, string>
  mafiaFloor?: FloorState
  mafiaHumanSpeakingIds?: string[]
  mafiaHumanCaptions?: Record<string, string>
  mafiaNextAgentAt?: number
  mafiaLastHumanSpeechAt?: number
  mafiaLastAgentSeatId?: string
  mafiaSpeechCounts?: Record<string, number>
  mafiaYieldedObservations?: Record<string, number>
  suspendedAt?: number
  remainingMs?: number
  closed?: boolean
  coordinatorEpoch: number
  nextAgentAt: number
  lastHumanSpeechAt: number
  lastAgentSeatId?: string
  speechCounts: Record<string, number>
  yieldedObservations?: Record<string, number>
  observationVersions: Record<string, number>
  budget: BudgetView
  publicBudget?: BudgetView
  budgetState: BudgetState
  agentRuntimeState?: unknown
  commandReceipts: Record<string, { gameId: string | null; phaseId: string }>
}
export interface SocketTicket { code: string; guestHash: string; expiresAt: number }
export interface RoomLease { owner: string; epoch: number; until: number }
export interface RoomStore {
  create(room: StoredRoom): Promise<boolean>
  read(code: string): Promise<StoredRoom | undefined>
  list(now: number): Promise<StoredRoom[]>
  transaction<T>(code: string, update: (room: StoredRoom) => T): Promise<{ room: StoredRoom; value: T } | undefined>
  delete(code: string): Promise<boolean>
  purgeExpired(now: number): Promise<string[]>
  ticket(hash: string, ticket: SocketTicket): Promise<void>
  consumeTicket(hash: string, now: number): Promise<SocketTicket | undefined>
  lease(code: string, owner: string, now: number, ttl: number): Promise<RoomLease | undefined>
  close(): Promise<void>
}
