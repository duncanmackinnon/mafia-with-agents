import type { ElevenLabsVoice, Persona, VoiceMode } from '../domain/types'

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
}: {
  systemPrompt: string
  userText: string
  route: {
    gameSeed: number
    seatId: string
    seatIds: string[]
    personalityId: string
  }
  temperature: number
}) {
  const response = await fetch('/api/elevenlabs/agent-turn', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ systemPrompt, userText, route, temperature }),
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

export interface ElevenLabsAgentAudio {
  base64: string
  mimeType: 'audio/wav' | 'audio/mpeg'
}

export async function getElevenLabsAgentPerformance({
  draft,
  voiceId,
  seat,
}: {
  draft: string
  voiceId: string
  seat: {
    name: string
    personality: string
    speakingStyle: string
    voiceSignature: string
  }
}) {
  const response = await fetch('/api/elevenlabs/perform-turn', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ draft, voiceId, seat }),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const detail = typeof body.detail === 'string' && body.detail.trim()
      ? ` ${body.detail.trim()}`
      : ''
    throw new Error(`${body.error || 'ElevenLabs performer Agent turn failed.'}${detail}`)
  }
  const body = await response.json()
  if (!body.text || !body.audio?.base64 || !body.audio?.mimeType) {
    throw new Error('The ElevenLabs performer Agent returned an incomplete turn.')
  }
  return {
    text: String(body.text),
    audio: {
      base64: String(body.audio.base64),
      mimeType: String(body.audio.mimeType) as ElevenLabsAgentAudio['mimeType'],
    },
  }
}

export interface ElevenLabsTranscription {
  text: string
  languageCode?: string
  languageProbability?: number
}

export async function transcribeWithElevenLabs(audio: Blob): Promise<string> {
  if (!audio.size) throw new Error('No microphone audio was captured.')
  const response = await fetch('/api/elevenlabs/transcribe', {
    method: 'POST',
    headers: { 'content-type': audio.type || 'application/octet-stream' },
    body: audio,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body.error || 'ElevenLabs could not transcribe the recording. Try again or type your message.')
  }
  const body = (await response.json()) as ElevenLabsTranscription
  const text = String(body.text ?? '').trim()
  if (!text) throw new Error('ElevenLabs did not recognize any speech. Try again or type your message.')
  return text
}

let cancelActivePlayback: (() => void) | undefined

async function playSpeechResponse(response: Response) {
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body.error || 'ElevenLabs speech failed.')
  }
  const objectUrl = URL.createObjectURL(await response.blob())
  try {
    await new Promise<void>((resolve, reject) => {
      const audio = new Audio(objectUrl)
      cancelActivePlayback?.()
      let settled = false
      let timeout = 0
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        window.clearTimeout(timeout)
        if (cancelActivePlayback === cancel) cancelActivePlayback = undefined
        if (error) reject(error)
        else resolve()
      }
      const cancel = () => {
        audio.pause()
        finish()
      }
      timeout = window.setTimeout(() => {
        audio.pause()
        finish()
      }, 35_000)
      cancelActivePlayback = cancel
      audio.onended = () => {
        finish()
      }
      audio.onerror = () => {
        finish(new Error('The generated audio could not be played.'))
      }
      void audio.play().catch((error) => finish(
        error instanceof Error ? error : new Error('The generated audio could not be played.'),
      ))
    })
  } finally {
    URL.revokeObjectURL(objectUrl)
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

export async function playElevenLabsAgentAudio(audio: ElevenLabsAgentAudio) {
  try {
    const binary = window.atob(audio.base64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    await playSpeechResponse(new Response(new Blob([bytes], { type: audio.mimeType })))
    return { played: true, source: 'elevenlabs' as const }
  } catch (error) {
    return {
      played: false,
      source: 'silent' as const,
      error: error instanceof Error ? error.message : 'ElevenLabs Agent audio failed.',
    }
  }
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
