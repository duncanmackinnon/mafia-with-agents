import { describe, expect, it } from 'vitest'
import {
  createAgentResponseState,
  inspectElevenLabsAgentReadiness,
  normalizeAgentAnswer,
  reduceAgentResponseEvent,
} from './elevenlabsAgentProtocol'

function agentConfig({
  prompt = true,
  llm = true,
  textOnlyDefault = true,
  textOnlyOverride = false,
  language = false,
  customBody = false,
  clientEvents = ['agent_response'],
}: {
  prompt?: boolean
  llm?: boolean
  textOnlyDefault?: boolean
  textOnlyOverride?: boolean
  language?: boolean
  customBody?: boolean
  clientEvents?: string[]
} = {}) {
  return {
    conversation_config: {
      conversation: {
        text_only: textOnlyDefault,
        client_events: clientEvents,
      },
    },
    platform_settings: {
      overrides: {
        custom_llm_extra_body: customBody,
        conversation_config_override: {
          conversation: { text_only: textOnlyOverride },
          agent: {
            language,
            prompt: { prompt, llm },
          },
        },
      },
    },
  }
}

describe('ElevenLabs shared Agent readiness', () => {
  it('accepts the minimum live configuration without requiring optional language or custom-body overrides', () => {
    const report = inspectElevenLabsAgentReadiness(agentConfig())

    expect(report.ready).toBe(true)
    expect(report.issues).toEqual([])
    expect(report.capabilities).toEqual(expect.objectContaining({
      languageOverride: false,
      customLlmExtraBody: false,
      textOnlyAchievable: true,
      responseEvents: ['agent_response'],
    }))
  })

  it('reports disabled prompt and LLM overrides instead of claiming the Agent is ready', () => {
    const report = inspectElevenLabsAgentReadiness(agentConfig({
      prompt: false,
      llm: false,
      language: false,
      customBody: false,
    }))

    expect(report.ready).toBe(false)
    expect(report.issues.map((issue) => issue.code)).toEqual([
      'system_prompt_override_disabled',
      'llm_override_disabled',
    ])
  })

  it('accepts text-only via an allowed override and any supported terminal event', () => {
    const report = inspectElevenLabsAgentReadiness(agentConfig({
      textOnlyDefault: false,
      textOnlyOverride: true,
      clientEvents: ['agent_response_complete'],
    }))

    expect(report.ready).toBe(true)
    expect(report.capabilities.textOnlyAchievable).toBe(true)
  })

  it('rejects a configuration with no usable response event', () => {
    const report = inspectElevenLabsAgentReadiness(agentConfig({
      clientEvents: ['audio', 'user_transcript'],
    }))

    expect(report.ready).toBe(false)
    expect(report.issues.map((issue) => issue.code)).toContain('response_event_unavailable')
  })
})

describe('ElevenLabs one-shot response protocol', () => {
  it('treats agent_response as terminal without waiting for response_complete', () => {
    const progress = reduceAgentResponseEvent(createAgentResponseState(), {
      type: 'agent_response',
      agent_response_event: { agent_response: '  I suspect Rowan.  ' },
    })

    expect(progress).toEqual({
      state: { streamedText: '', completeText: '  I suspect Rowan.  ' },
      terminal: true,
      answer: 'I suspect Rowan.',
      terminalEvent: 'agent_response',
    })
  })

  it('accumulates streaming deltas and treats the streaming stop marker as terminal', () => {
    const first = reduceAgentResponseEvent(createAgentResponseState(), {
      type: 'agent_chat_response_part',
      text_response_part: { type: 'delta', text: 'I suspect ' },
    })
    const second = reduceAgentResponseEvent(first.state, {
      type: 'agent_chat_response_part',
      text_response_part: { type: 'delta', text: 'Rowan.' },
    })
    const stopped = reduceAgentResponseEvent(second.state, {
      type: 'agent_chat_response_part',
      text_response_part: { type: 'stop', text: '' },
    })

    expect(first.terminal).toBe(false)
    expect(second.terminal).toBe(false)
    expect(stopped).toEqual({
      state: { streamedText: 'I suspect Rowan.', completeText: '' },
      terminal: true,
      answer: 'I suspect Rowan.',
      terminalEvent: 'agent_chat_response_part',
    })
  })

  it('uses accumulated text when response_complete is the terminal event', () => {
    const streamed = reduceAgentResponseEvent(createAgentResponseState(), {
      type: 'agent_chat_response_part',
      text_response_part: { type: 'delta', text: 'Rowan changed their story.' },
    })
    const completed = reduceAgentResponseEvent(streamed.state, {
      type: 'agent_response_complete',
      agent_response_complete_event: { event_id: 42 },
    })

    expect(completed).toEqual({
      state: { streamedText: 'Rowan changed their story.', completeText: '' },
      terminal: true,
      answer: 'Rowan changed their story.',
      terminalEvent: 'agent_response_complete',
    })
  })
})

describe('Agent dialogue normalization', () => {
  it('keeps short natural dialogue unchanged', () => {
    const line = 'I distrust Rowan. Rowan, what changed after the vote?'
    expect(normalizeAgentAnswer(line)).toBe(line)
  })

  it('keeps complete sentences under the spoken word limit', () => {
    const line = [
      'I track who commits before pressure lands.',
      'That gives the town a record we can test later.',
      'Rowan, tell me whose opening felt rehearsed and why.',
      'This intentionally long fourth sentence should never reach the spoken output because a Mafia table needs turns, not monologues.',
    ].join(' ')

    expect(normalizeAgentAnswer(line, 24)).toBe(
      'I track who commits before pressure lands. That gives the town a record we can test later.',
    )
  })
})
