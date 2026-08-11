import type { ElevenLabsVoice, Persona, PlayerCount, VoiceMode } from '../domain/types'

export interface ProviderStatus {
  ok: boolean
  provider: 'demo' | 'elevenlabs'
  elevenLabsConfigured: boolean
  /** True when both shared Agent IDs are present. */
  agentCredentialsConfigured: boolean
  orchestratorCredentialsConfigured: boolean
  voiceAgentCredentialsConfigured: boolean
  orchestratorReady: boolean
  voiceAgentReady: boolean
  /** True only after both remote shared Agents pass their readiness checks. */
  agenticConfigured: boolean
  agenticIssues: string[]
}

export interface AgentSeatRoute {
  gameSeed: number
  seatId: string
  seatIds: string[]
  personalityId: string
}

export async function getProviderStatus(): Promise<ProviderStatus> {
  const response = await fetch('/api/health')
  if (!response.ok) throw new Error('The local voice service is unavailable.')
  return response.json()
}

export async function getElevenLabsVoices(): Promise<ElevenLabsVoice[]> {
  const response = await fetch('/api/elevenlabs/voices')
  if (!response.ok) throw new Error('Could not load the ElevenLabs voice library.')
  const body = await response.json()
  return body.voices ?? []
}

export function assignAvailableElevenLabsVoices(
  personas: Persona[],
  voices: ElevenLabsVoice[],
) {
  const available = voices
    .filter((voice) => voice.voice_id && voice.name)
    .sort((left, right) => left.voice_id.localeCompare(right.voice_id))
  if (!available.length) return personas

  const claimed = new Set(personas.map((persona) => persona.voice.voiceId).filter(Boolean))
  return personas.map((persona, index) => {
    if (persona.voice.voiceId) return persona

    const unclaimed = available.filter((voice) => !claimed.has(voice.voice_id))
    const preferredGender = persona.voice.browserHint.toLowerCase()
    const voice = unclaimed.find(
      (candidate) => candidate.labels?.gender?.toLowerCase() === preferredGender,
    ) ?? unclaimed[0] ?? available[index % available.length]

    claimed.add(voice.voice_id)
    return {
      ...persona,
      voice: {
        ...persona.voice,
        voiceId: voice.voice_id,
        voiceName: voice.name,
      },
    }
  })
}

export async function getElevenLabsAgentTurn({
  systemPrompt,
  userText,
  route,
  temperature,
  signal,
}: {
  systemPrompt: string
  userText: string
  route: AgentSeatRoute
  temperature: number
  signal?: AbortSignal
}) {
  const response = await fetch('/api/elevenlabs/agent-turn', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ systemPrompt, userText, route, temperature }),
    signal,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const detail = typeof body.detail === 'string' && body.detail.trim()
      ? ` ${body.detail.trim()}`
      : ''
    throw new Error(`${body.error || 'ElevenLabs Agent turn failed.'}${detail}`)
  }
  const body = await response.json()
  if (!body.text) throw new Error('The ElevenLabs Agent returned an empty turn.')
  return {
    text: String(body.text),
    llmModel: body.llmModel ? String(body.llmModel) : undefined,
  }
}

export async function getElevenLabsLiveSession(route: AgentSeatRoute, signal?: AbortSignal) {
  const response = await fetch('/api/elevenlabs/live-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ route }),
    signal,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const detail = typeof body.detail === 'string' && body.detail.trim()
      ? ` ${body.detail.trim()}`
      : ''
    throw new Error(`${body.error || 'ElevenLabs live session authorization failed.'}${detail}`)
  }
  const body = await response.json()
  if (!body.conversationToken) throw new Error('ElevenLabs returned no live conversation token.')
  return {
    conversationToken: String(body.conversationToken),
    conversationId: body.conversationId ? String(body.conversationId) : undefined,
    llmModel: body.llmModel ? String(body.llmModel) : undefined,
  }
}

let cancelActivePlayback: (() => void) | undefined
let guideAudioPlayer: HTMLAudioElement | undefined
let preparedGuideOpeningCount: PlayerCount | undefined

function guideAudioElement() {
  if (guideAudioPlayer) return guideAudioPlayer
  guideAudioPlayer = new Audio()
  guideAudioPlayer.preload = 'auto'
  return guideAudioPlayer
}

async function playAudioElement(
  audio: HTMLAudioElement,
  restart = false,
  onPlaybackStart?: () => void,
) {
  cancelActivePlayback?.()
  if (restart) {
    audio.pause()
    try {
      audio.currentTime = 0
    } catch {
      // A not-yet-buffered media element still begins at zero when play starts.
    }
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false
    let started = false
    let startupTimeout = 0
    let playbackTimeout = 0
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      window.clearTimeout(startupTimeout)
      window.clearTimeout(playbackTimeout)
      audio.onended = null
      audio.onerror = null
      audio.onplaying = null
      if (cancelActivePlayback === cancel) cancelActivePlayback = undefined
      if (error) reject(error)
      else resolve()
    }
    const cancel = () => {
      audio.pause()
      finish()
    }
    startupTimeout = window.setTimeout(() => {
      audio.pause()
      finish(new Error('The browser did not allow the Guide audio to start.'))
    }, 8_000)
    cancelActivePlayback = cancel
    audio.onended = () => finish()
    audio.onerror = () => finish(new Error('The generated audio could not be played.'))
    audio.onplaying = () => {
      if (started) return
      started = true
      window.clearTimeout(startupTimeout)
      onPlaybackStart?.()
      playbackTimeout = window.setTimeout(() => {
        audio.pause()
        finish()
      }, 60_000)
    }
    void audio.play().catch((error) => finish(
      error instanceof Error ? error : new Error('The generated audio could not be played.'),
    ))
  })
}

async function playSpeechResponse(response: Response) {
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body.error || 'ElevenLabs speech failed.')
  }
  const objectUrl = URL.createObjectURL(await response.blob())
  const audio = guideAudioElement()
  preparedGuideOpeningCount = undefined
  audio.src = objectUrl
  try {
    await playAudioElement(audio, true)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export function guideOpeningSpeechUrl(playerCount: PlayerCount) {
  return `/api/elevenlabs/guide-speech?playerCount=${playerCount}`
}

function openingAudioFor(playerCount: PlayerCount) {
  const audio = guideAudioElement()
  if (preparedGuideOpeningCount === playerCount) return audio
  audio.pause()
  audio.src = guideOpeningSpeechUrl(playerCount)
  preparedGuideOpeningCount = playerCount
  return audio
}

export function preloadGuideOpening(playerCount: PlayerCount, mode: VoiceMode) {
  if (mode === 'silent' || typeof Audio === 'undefined') return
  openingAudioFor(playerCount).load()
}

export async function speakGuideOpening(
  playerCount: PlayerCount,
  mode: VoiceMode,
  onPlaybackStart?: () => void,
) {
  if (mode === 'silent') {
    return { played: false, source: 'silent' as const }
  }

  try {
    await playAudioElement(openingAudioFor(playerCount), true, onPlaybackStart)
    return { played: true, source: 'elevenlabs' as const }
  } catch (error) {
    preparedGuideOpeningCount = undefined
    return {
      played: false,
      source: 'silent' as const,
      error: error instanceof Error ? error.message : 'ElevenLabs guide opening failed.',
    }
  }
}

async function speakGuideWithElevenLabs(text: string) {
  const response = await fetch('/api/elevenlabs/guide-speech', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  })
  await playSpeechResponse(response)
}

export async function speakGuideLine(text: string, mode: VoiceMode) {
  if (mode === 'silent') {
    return { played: false, source: 'silent' as const }
  }

  try {
    await speakGuideWithElevenLabs(text)
    return { played: true, source: 'elevenlabs' as const }
  } catch (error) {
    return {
      played: false,
      source: 'silent' as const,
      error: error instanceof Error ? error.message : 'ElevenLabs guide speech failed.',
    }
  }
}

export function stopSpeaking() {
  cancelActivePlayback?.()
  cancelActivePlayback = undefined
}
