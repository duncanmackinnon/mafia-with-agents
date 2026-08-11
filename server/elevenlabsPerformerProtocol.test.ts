import { describe, expect, it } from 'vitest'
import {
  ELEVENLABS_PERFORMER_PROMPT,
  inspectElevenLabsPerformerReadiness,
} from './elevenlabsPerformerProtocol'

function performerConfig({
  textOnly = false,
  voiceOverride = true,
  prompt = ELEVENLABS_PERFORMER_PROMPT,
  clientEvents = ['audio', 'agent_response', 'agent_response_complete'],
  audioFormat = 'pcm_16000',
} = {}) {
  return {
    conversation_config: {
      agent: {
        prompt: { prompt },
        dynamic_variables: { dynamic_variable_placeholders: {} },
      },
      conversation: { text_only: textOnly, client_events: clientEvents },
      tts: { agent_output_audio_format: audioFormat },
    },
    platform_settings: {
      overrides: {
        conversation_config_override: { tts: { voice_id: voiceOverride } },
      },
    },
  }
}

describe('ElevenLabs performer Agent readiness', () => {
  it('accepts Agent-native audio, completion events, variables, and voice overrides', () => {
    const report = inspectElevenLabsPerformerReadiness(performerConfig())
    expect(report.ready).toBe(true)
    expect(report.capabilities.dynamicVariables).toEqual([
      'personality',
      'seat_name',
      'speaking_style',
      'voice_signature',
    ])
  })

  it('reports every missing capability instead of silently using standalone TTS', () => {
    const report = inspectElevenLabsPerformerReadiness(performerConfig({
      textOnly: true,
      voiceOverride: false,
      prompt: 'A static prompt with no variables.',
      clientEvents: ['agent_response'],
      audioFormat: 'ulaw_8000',
    }))

    expect(report.ready).toBe(false)
    expect(report.issues.map((issue) => issue.code)).toEqual([
      'voice_override_disabled',
      'performer_text_only',
      'audio_event_unavailable',
      'response_complete_event_unavailable',
      'dynamic_variables_missing',
      'audio_format_unsupported',
    ])
  })

  it('keeps role strategy and hidden information out of the performer template', () => {
    expect(ELEVENLABS_PERFORMER_PROMPT).not.toMatch(/confirmed investigation|living mafia teammate/i)
    expect(ELEVENLABS_PERFORMER_PROMPT).toContain('{{personality}}')
  })
})
