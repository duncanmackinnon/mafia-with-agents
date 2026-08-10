export type Role = 'mafia' | 'sheriff' | 'doctor' | 'villager'

export type GamePhase =
  | 'role-reveal'
  | 'night'
  | 'dawn'
  | 'discussion'
  | 'vote'
  | 'verdict'
  | 'game-over'

export type Winner = 'town' | 'mafia'

export type VoiceMode = 'silent' | 'elevenlabs'

export interface VoiceConfig {
  voiceId: string
  voiceName: string
  /** ElevenLabs speech model; this is separate from the agent's reasoning LLM. */
  ttsModelId: string
  browserHint: string
}

export interface AgentRuntimeConfig {
  /** Model selected by the automatic server-side router after the first live turn. */
  llmModel?: string
  /** Seeded from the personality traits and sent as a bounded generation setting. */
  temperature: number
}

export interface PersonalityTraits {
  /** How readily the agent states and commits to a conclusion. */
  assertiveness: number
  /** Appetite for noisy, provocative, or non-consensus plays. */
  riskTolerance: number
  /** Willingness to update from another player's argument. */
  socialTrust: number
  /** Size of belief changes after new public claims. */
  volatility: number
  /** Preference for an independently reached read over the room's read. */
  independence: number
  /** Preference for converging on a defensible group decision. */
  consensusSeeking: number
  /** Reliance on consistency and evidence rather than instinct. */
  evidenceFocus: number
  /** Desire to challenge or remove influential players. */
  influenceSeeking: number
}

export interface PersonalityRoleStrategies {
  mafia: string
  sheriff: string
  doctor: string
  villager: string
}

export interface PersonalityProfile {
  id: string
  archetypeId: string
  label: string
  summary: string
  reasoningLens: string
  socialTactic: string
  speakingStyle: string
  signature: string
  traits: PersonalityTraits
  roleStrategies: PersonalityRoleStrategies
  openingFrames: readonly string[]
  discussionFrames: readonly string[]
}

export interface Persona {
  id: string
  name: string
  monogram: string
  title: string
  color: string
  bio: string
  temperament: string
  negotiationStyle: string
  signature: string
  /** Assigned at game creation; base roster personas may omit it. */
  personality?: PersonalityProfile
  voice: VoiceConfig
}

export interface Player extends Persona {
  personality: PersonalityProfile
  agentRuntime: AgentRuntimeConfig
  isHuman: boolean
  alive: boolean
  role: Role
  suspicion: Record<string, number>
  knowledge: Record<string, 'mafia' | 'not-mafia'>
  lastProtectedId?: string
}

export type TranscriptKind = 'speech' | 'system' | 'private'

export interface TranscriptItem {
  id: string
  round: number
  phase: GamePhase
  speakerId?: string
  speaker: string
  text: string
  kind: TranscriptKind
}

export interface VoteRecord {
  voterId: string
  targetId: string
}

export interface GameState {
  id: string
  seed: number
  round: number
  phase: GamePhase
  players: Player[]
  userId: string
  transcript: TranscriptItem[]
  activeSpeakerId?: string
  revealedIds: string[]
  dawnVictimId?: string
  dawnProtected: boolean
  votes: VoteRecord[]
  winner?: Winner
  privateNotice?: string
}

export interface GameConfig {
  userName: string
  voiceMode: VoiceMode
  pace: 'measured' | 'lively'
  personas: Persona[]
  seed?: number
}

export interface ElevenLabsVoice {
  voice_id: string
  name: string
  category?: string
  preview_url?: string
  labels?: Record<string, string>
}
