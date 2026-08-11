import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GUIDE_VOICE_ID,
  filterReservedGuideVoice,
  guideOpeningRequest,
  GUIDE_TTS_MODEL_ID,
  GUIDE_VOICE_SETTINGS,
  guideSpeechBody,
  guideSpeechRequest,
  resolveGuideVoiceId,
} from './guideSpeech'

describe('guide speech configuration', () => {
  it('uses River by default and accepts one explicit server-side override', () => {
    expect(resolveGuideVoiceId()).toBe(DEFAULT_GUIDE_VOICE_ID)
    expect(resolveGuideVoiceId('  guide-voice  ')).toBe('guide-voice')
    expect(resolveGuideVoiceId('x'.repeat(129))).toBe(DEFAULT_GUIDE_VOICE_ID)
  })

  it('builds one fixed, calm and low-latency TTS preset', () => {
    expect(guideSpeechBody('Welcome to Mafia.')).toEqual({
      text: 'Welcome to Mafia.',
      model_id: GUIDE_TTS_MODEL_ID,
      voice_settings: GUIDE_VOICE_SETTINGS,
    })
    expect(GUIDE_VOICE_SETTINGS).toEqual(expect.objectContaining({
      stability: 0.72,
      style: 0.08,
      speed: 1.03,
    }))
  })

  it('accepts narration text only', () => {
    expect(guideSpeechRequest.safeParse({ text: 'Here is your role.' }).success).toBe(true)
    expect(guideSpeechRequest.safeParse({
      text: 'Here is your role.',
      voiceId: 'player-controlled-voice',
    }).success).toBe(false)
  })

  it('accepts only the two cacheable opening sizes', () => {
    expect(guideOpeningRequest.parse({ playerCount: '6' }).playerCount).toBe(6)
    expect(guideOpeningRequest.parse({ playerCount: '12' }).playerCount).toBe(12)
    expect(guideOpeningRequest.safeParse({ playerCount: '8' }).success).toBe(false)
    expect(guideOpeningRequest.safeParse({ playerCount: '12', text: 'override' }).success).toBe(false)
  })
})

describe('reserved guide voice filtering', () => {
  it('removes only the guide voice and preserves catalog metadata', () => {
    const input = {
      voices: [
        { voice_id: DEFAULT_GUIDE_VOICE_ID, name: 'River' },
        { voice_id: 'player-voice', name: 'Player voice' },
      ],
      has_more: false,
      total_count: 2,
    }

    expect(filterReservedGuideVoice(input, DEFAULT_GUIDE_VOICE_ID)).toEqual({
      voices: [{ voice_id: 'player-voice', name: 'Player voice' }],
      has_more: false,
      total_count: 1,
    })
    expect(input.voices).toHaveLength(2)
  })

  it('leaves an unfamiliar upstream payload intact', () => {
    const payload = { detail: 'upstream error' }
    expect(filterReservedGuideVoice(payload, DEFAULT_GUIDE_VOICE_ID)).toBe(payload)
  })
})
