type UnknownRecord = Record<string, unknown>

const USABLE_RESPONSE_EVENTS = new Set([
  'agent_response',
  'agent_chat_response_part',
  'agent_response_complete',
])

function record(value: unknown): UnknownRecord {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : {}
}

function stringArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

export type AgentReadinessIssueCode =
  | 'system_prompt_override_disabled'
  | 'llm_override_disabled'
  | 'text_only_unavailable'
  | 'response_event_unavailable'
  | 'agent_unreachable'

export interface AgentReadinessIssue {
  code: AgentReadinessIssueCode
  message: string
}

export interface AgentReadinessReport {
  ready: boolean
  issues: AgentReadinessIssue[]
  capabilities: {
    systemPromptOverride: boolean
    llmOverride: boolean
    textOnlyByDefault: boolean
    textOnlyOverride: boolean
    textOnlyAchievable: boolean
    languageOverride: boolean
    customLlmExtraBody: boolean
    responseEvents: string[]
  }
}

/**
 * Checks the minimum dashboard capabilities required by Mafia's shared
 * one-shot Agent. Language and custom LLM body overrides are reported for
 * diagnostics, but they are optional and never make the Agent unready.
 */
export function inspectElevenLabsAgentReadiness(config: unknown): AgentReadinessReport {
  const root = record(config)
  const conversationConfig = record(root.conversation_config)
  const defaultConversation = record(conversationConfig.conversation)
  const platformSettings = record(root.platform_settings)
  const overrides = record(platformSettings.overrides)
  const conversationOverride = record(overrides.conversation_config_override)
  const agentOverride = record(conversationOverride.agent)
  const promptOverride = record(agentOverride.prompt)
  const conversationSettingsOverride = record(conversationOverride.conversation)

  const systemPromptOverride = promptOverride.prompt === true
  const llmOverride = promptOverride.llm === true
  const textOnlyByDefault = defaultConversation.text_only === true
  const textOnlyOverride = conversationSettingsOverride.text_only === true
  const responseEvents = stringArray(defaultConversation.client_events)
    .filter((event) => USABLE_RESPONSE_EVENTS.has(event))

  const capabilities = {
    systemPromptOverride,
    llmOverride,
    textOnlyByDefault,
    textOnlyOverride,
    textOnlyAchievable: textOnlyByDefault || textOnlyOverride,
    languageOverride: agentOverride.language === true,
    customLlmExtraBody: overrides.custom_llm_extra_body === true,
    responseEvents,
  }

  const issues: AgentReadinessIssue[] = []
  if (!capabilities.systemPromptOverride) {
    issues.push({
      code: 'system_prompt_override_disabled',
      message: 'Enable the System prompt override in the shared Agent security settings.',
    })
  }
  if (!capabilities.llmOverride) {
    issues.push({
      code: 'llm_override_disabled',
      message: 'Enable the LLM override in the shared Agent security settings.',
    })
  }
  if (!capabilities.textOnlyAchievable) {
    issues.push({
      code: 'text_only_unavailable',
      message: 'Enable text-only mode by default or allow the Text only override.',
    })
  }
  if (!capabilities.responseEvents.length) {
    issues.push({
      code: 'response_event_unavailable',
      message: 'Enable agent_response, agent_chat_response_part, or agent_response_complete as a client event.',
    })
  }

  return { ready: issues.length === 0, issues, capabilities }
}

export interface AgentResponseState {
  streamedText: string
  completeText: string
}

export interface AgentResponseProgress {
  state: AgentResponseState
  terminal: boolean
  answer?: string
  terminalEvent?: 'agent_response' | 'agent_chat_response_part' | 'agent_response_complete'
}

export function createAgentResponseState(): AgentResponseState {
  return { streamedText: '', completeText: '' }
}

function answerFrom(state: AgentResponseState) {
  return (state.completeText || state.streamedText).trim() || undefined
}

export function normalizeAgentAnswer(value: string, maxWords = 55) {
  const clean = value
    .replace(/^[`"“”]+|[`"“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const words = clean.split(/\s+/).filter(Boolean)
  if (words.length <= maxWords) return clean

  const sentences = clean.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [clean]
  const kept: string[] = []
  let wordCount = 0
  for (const sentence of sentences.slice(0, 3)) {
    const sentenceWords = sentence.trim().split(/\s+/).filter(Boolean)
    if (wordCount + sentenceWords.length > maxWords) break
    kept.push(sentence.trim())
    wordCount += sentenceWords.length
  }

  if (kept.length) return kept.join(' ')
  return `${words.slice(0, maxWords).join(' ').replace(/[,:;—-]+$/, '')}…`
}

/**
 * Consumes only response-bearing ElevenLabs events. All three documented
 * completion shapes are terminal so a missing optional client event cannot
 * force an otherwise successful one-shot turn to wait for the 45s timeout.
 */
export function reduceAgentResponseEvent(
  previous: AgentResponseState,
  event: unknown,
): AgentResponseProgress {
  const value = record(event)
  const type = typeof value.type === 'string' ? value.type : ''

  if (type === 'agent_chat_response_part') {
    const part = record(value.text_response_part)
    const partType = typeof part.type === 'string' ? part.type : ''
    const text = typeof part.text === 'string' ? part.text : ''
    const state = partType === 'delta'
      ? { ...previous, streamedText: previous.streamedText + text }
      : previous

    if (partType === 'stop') {
      return {
        state,
        terminal: true,
        answer: answerFrom(state),
        terminalEvent: 'agent_chat_response_part',
      }
    }
    return { state, terminal: false }
  }

  if (type === 'agent_response') {
    const responseEvent = record(value.agent_response_event)
    const text = typeof responseEvent.agent_response === 'string'
      ? responseEvent.agent_response
      : ''
    const state = { ...previous, completeText: text }
    return {
      state,
      terminal: true,
      answer: answerFrom(state),
      terminalEvent: 'agent_response',
    }
  }

  if (type === 'agent_response_complete') {
    return {
      state: previous,
      terminal: true,
      answer: answerFrom(previous),
      terminalEvent: 'agent_response_complete',
    }
  }

  return { state: previous, terminal: false }
}
