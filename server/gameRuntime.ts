import 'dotenv/config'
import type { AgentObservation } from '../src/shared/rooms.js'
import { createRoomService } from './rooms/index.js'
import { createAgentRuntime, createOpenAIProvider, type AgentRuntime, type AgentRuntimeSnapshot } from './agents/index.js'
import { createVoiceBridge } from './voiceBridge.js'
import { createCharacterVoices } from './characterVoices.js'

export const voiceBridge = createVoiceBridge()
const characterVoices = createCharacterVoices()
const advancedEnabled = process.env.ADVANCED_AGENTS_ENABLED === 'true' && process.env.PROVIDER_RATES_VERIFIED === 'true' && Boolean(process.env.OPENAI_API_KEY)
const voiceSharesOpenAIBudget = process.env.VOICE_SHARES_OPENAI_BUDGET === 'true'
const provider = advancedEnabled ? createOpenAIProvider({ apiKey: process.env.OPENAI_API_KEY! }) : undefined
const runtimes = new Map<string, { runtime: AgentRuntime; code: string; epoch: number; touchedAt: number }>()
const starting = new Map<string, Promise<AgentRuntime>>()

async function voiceFor(code: string, gameId: string, seatId: string) {
  if (!voiceBridge.configured) return undefined
  const current = await roomService.store.read(code)
  const existing = current?.game?.id === gameId ? current.game.players.find((seat) => seat.id === seatId)?.voiceId : undefined
  if (existing) return existing
  const assigned = await characterVoices.forSeat(seatId)
  const result = await roomService.store.transaction(code, (room) => {
    const seat = room.game?.id === gameId ? room.game.players.find((player) => player.id === seatId) : undefined
    if (!seat) return undefined
    seat.voiceId ||= assigned
    return seat.voiceId
  })
  return result?.value
}

export async function prepareGameRuntime() {
  if (voiceBridge.configured) await characterVoices.prepare()
}

async function runtimeFor(observation: AgentObservation) {
  const existing = runtimes.get(observation.gameId)
  if (existing) {
    const stored = await roomService.store.read(existing.code)
    if (stored?.game?.id === observation.gameId && stored.coordinatorEpoch === existing.epoch) { existing.touchedAt = Date.now(); return existing.runtime }
    if (runtimes.get(observation.gameId) === existing) { existing.runtime.cancelGame(observation.gameId); runtimes.delete(observation.gameId) }
  }
  const pending = starting.get(observation.gameId)
  if (pending) return pending
  const task = initializeRuntime(observation)
  starting.set(observation.gameId, task)
  try { return await task } finally { starting.delete(observation.gameId) }
}

async function initializeRuntime(observation: AgentObservation) {
  const stored = (await roomService.store.list(Date.now())).find((room) => room.id === observation.roomId && room.game?.id === observation.gameId)
  if (!stored) throw new Error('Game no longer exists.')
  const runtime = createAgentRuntime({
    provider, costLedger: roomService.costLedger(stored.code, observation.gameId, stored.coordinatorEpoch),
    snapshot: stored.agentRuntimeState as AgentRuntimeSnapshot | undefined,
    persist: (state) => roomService.saveAgentRuntime(stored.code, observation.gameId, state, stored.coordinatorEpoch),
    allowAstra: true,
    enableBackgroundExtractor: true,
    enablePhaseReflections: true,
    upcomingVoiceMicros: voiceSharesOpenAIBudget && voiceBridge.configured ? Math.ceil(700 * Number(process.env.TTS_MAX_MICROS_PER_CHARACTER || 0)) : 0,
    onStatus: (gameId, status) => { void roomService.degradeRoom(stored.code, gameId, status.reason, stored.coordinatorEpoch) },
    onMetric: (metric) => {
      if (process.env.AGENT_METRICS === 'true') console.info(JSON.stringify({ type: 'agent_metric', ...metric }))
    },
  })
  runtimes.set(observation.gameId, { runtime, code: stored.code, epoch: stored.coordinatorEpoch, touchedAt: Date.now() })
  for (const [id, entry] of runtimes) {
    if (Date.now() - entry.touchedAt > 2 * 60 * 60 * 1000) { entry.runtime.forgetGame(id); runtimes.delete(id) }
  }
  return runtime
}

export const roomService = createRoomService({
  voiceAvailable: voiceBridge.configured,
  voiceBudgetDecoupled: !voiceSharesOpenAIBudget,
  publicWsUrl: process.env.ROOM_PUBLIC_WS_URL,
  maxRooms: Number(process.env.MAX_ACTIVE_ROOMS || 10),
  onPhaseChanged: async (event) => {
    if (!provider || !event.observations.length) return
    const runtime = await runtimeFor(event.observations[0])
    const boundary = event.phase === 'verdict' ? 'verdict' : 'dawn'
    await Promise.allSettled(event.observations.map((obs) => runtime.reflectPhase(obs, boundary)))
  },
  onPublicSpeech: async (event) => {
    if (!provider) return
    const runtime = await runtimeFor(event.observation)
    void runtime.observePublicEvent(event.observation)
  },
  agentPolicy: async (observation, options) => {
    const runtime = await runtimeFor(observation)
    const mafiaSpeech = observation.phase === 'night' && observation.ownKnowledge.role === 'mafia' && observation.legalActions.some((action) => action.type === 'speak')
    if (observation.phase === 'discussion' || mafiaSpeech) {
      const entry = runtimes.get(observation.gameId)
      if (entry) {
        const voiceId = await voiceFor(entry.code, observation.gameId, observation.seatId)
        if (voiceId) voiceBridge.warmVoice({ code: entry.code, gameId: observation.gameId, phaseId: observation.phaseId, voiceId, channel: mafiaSpeech ? 'mafia' : 'public' })
      }
    }
    const decision = await runtime.decide(observation, options)
    if (decision.action.type !== 'speak') return decision
    const spoken = await runtime.speak(observation, decision, options)
    return { ...decision, speechIntent: spoken.intent, source: spoken.source }
  },
  onSpeech: async (speech) => voiceBridge.onSpeech({ ...speech, voiceId: speech.voiceId || await voiceFor(speech.code, speech.gameId, speech.seatId) }),
  onSpeechCancelled: (event) => {
    for (const [id, entry] of runtimes) if (entry.code === event.code) entry.runtime.interruptSpeech(id)
    voiceBridge.onSpeechCancelled(event)
  },
  onMediaPermissions: (event) => voiceBridge.onMediaPermissions(event),
  onRoomClosed: (event) => {
    for (const [id, entry] of runtimes) {
      if (entry.code === event.code) {
        entry.runtime.forgetGame(id)
        runtimes.delete(id)
      }
    }
  },
  onError: (error) => console.error('Room operation failed:', error instanceof Error ? error.message : 'Unknown error'),
})
voiceBridge.setHost(roomService)

export async function closeGameRuntime() {
  for (const [id, entry] of runtimes) entry.runtime.cancelGame(id)
  runtimes.clear()
  starting.clear()
  await voiceBridge.close()
  await roomService.close()
}
