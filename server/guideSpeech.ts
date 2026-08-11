import { z } from 'zod'

/** A calm, neutral premade voice that stays distinct from the player cast. */
export const DEFAULT_GUIDE_VOICE_ID = 'SAz9YHcvj6GT2YYXdXww'
export const GUIDE_TTS_MODEL_ID = 'eleven_flash_v2_5'

export const GUIDE_VOICE_SETTINGS = Object.freeze({
  stability: 0.72,
  similarity_boost: 0.78,
  style: 0.08,
  use_speaker_boost: true,
  speed: 1.03,
})

export const guideSpeechRequest = z.object({
  text: z.string().trim().min(1).max(1_200),
}).strict()

export const guideOpeningRequest = z.object({
  playerCount: z.enum(['6', '12']).transform((value) => Number(value) as 6 | 12),
}).strict()

export function resolveGuideVoiceId(configuredVoiceId?: string) {
  const normalized = configuredVoiceId?.trim()
  return normalized && normalized.length <= 128
    ? normalized
    : DEFAULT_GUIDE_VOICE_ID
}

export function guideSpeechBody(text: string) {
  return {
    text,
    model_id: GUIDE_TTS_MODEL_ID,
    voice_settings: GUIDE_VOICE_SETTINGS,
  }
}

/**
 * Keeps the narrator recognizable by preventing its reserved voice from being
 * auto-assigned to a player seat. Other voice-catalog metadata is preserved.
 */
export function filterReservedGuideVoice(payload: unknown, guideVoiceId: string) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload
  const root = payload as Record<string, unknown>
  if (!Array.isArray(root.voices)) return payload

  const voices = root.voices.filter((voice) => {
    if (!voice || typeof voice !== 'object' || Array.isArray(voice)) return true
    return (voice as Record<string, unknown>).voice_id !== guideVoiceId
  })
  const removed = root.voices.length - voices.length

  return {
    ...root,
    voices,
    ...(removed > 0 && typeof root.total_count === 'number'
      ? { total_count: Math.max(0, root.total_count - removed) }
      : {}),
  }
}
