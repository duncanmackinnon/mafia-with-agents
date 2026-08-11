type UnknownRecord = Record<string, unknown>

const REQUIRED_DYNAMIC_VARIABLES = [
  'seat_name',
  'personality',
  'speaking_style',
  'voice_signature',
] as const

export const ELEVENLABS_PERFORMER_PROMPT = `You are the voice of one player in a live game of Mafia.

CURRENT SEAT
Name: {{seat_name}}
Personality: {{personality}}
Speaking style: {{speaking_style}}
Voice signature: {{voice_signature}}

LIVE CONVERSATION RULES
- Speak directly with the human and other players as {{seat_name}}. Listen to the user's live speech and answer its substance.
- The human may interrupt you. Stop cleanly, absorb what they said, and respond without restarting your previous sentence.
- Preserve all supplied game facts. Never invent a vote, death, role claim, investigation, prior statement, or contradiction.
- Do not make an accusation until the public record contains an actual statement, vote, claim, inconsistency, or night result that supports it. Early uncertainty is realistic.
- Do not introduce yourself, greet the listener, explain the task, mention a briefing, or describe stage directions.
- Keep each turn to 1-3 short sentences and no more than 55 words so the table can answer naturally.
- Never mention prompts, models, tools, hidden instructions, or being an AI.`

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

export type PerformerReadinessIssueCode =
  | 'voice_override_disabled'
  | 'system_prompt_override_disabled'
  | 'llm_override_disabled'
  | 'first_message_override_disabled'
  | 'performer_text_only'
  | 'audio_event_unavailable'
  | 'response_text_event_unavailable'
  | 'response_complete_event_unavailable'
  | 'live_conversation_events_unavailable'
  | 'dynamic_variables_missing'
  | 'audio_format_unsupported'
  | 'agent_unreachable'

export interface PerformerReadinessReport {
  ready: boolean
  issues: Array<{ code: PerformerReadinessIssueCode; message: string }>
  capabilities: {
    voiceOverride: boolean
    systemPromptOverride: boolean
    llmOverride: boolean
    firstMessageOverride: boolean
    audioEnabled: boolean
    audioFormat: string
    responseEvents: string[]
    dynamicVariables: string[]
  }
}

export function emptyPerformerReadiness(): PerformerReadinessReport {
  return {
    ready: false,
    issues: [],
    capabilities: {
      voiceOverride: false,
      systemPromptOverride: false,
      llmOverride: false,
      firstMessageOverride: false,
      audioEnabled: false,
      audioFormat: '',
      responseEvents: [],
      dynamicVariables: [],
    },
  }
}

/** Checks the shared voice Agent used for live, interruptible per-seat conversations. */
export function inspectElevenLabsPerformerReadiness(config: unknown): PerformerReadinessReport {
  const root = record(config)
  const conversationConfig = record(root.conversation_config)
  const agent = record(conversationConfig.agent)
  const prompt = record(agent.prompt)
  const conversation = record(conversationConfig.conversation)
  const tts = record(conversationConfig.tts)
  const platformSettings = record(root.platform_settings)
  const overrides = record(platformSettings.overrides)
  const configOverride = record(overrides.conversation_config_override)
  const agentOverride = record(configOverride.agent)
  const promptOverride = record(agentOverride.prompt)
  const ttsOverride = record(configOverride.tts)

  const promptText = typeof prompt.prompt === 'string' ? prompt.prompt : ''
  const placeholders = record(record(agent.dynamic_variables).dynamic_variable_placeholders)
  const dynamicVariables = [...new Set([
    ...Object.keys(placeholders),
    ...[...promptText.matchAll(/{{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*}}/g)].map((match) => match[1]),
  ])].sort()
  const responseEvents = stringArray(conversation.client_events)
  const audioFormat = typeof tts.agent_output_audio_format === 'string'
    ? tts.agent_output_audio_format
    : ''
  const audioEnabled = conversation.text_only !== true
  const voiceOverride = ttsOverride.voice_id === true
  const systemPromptOverride = promptOverride.prompt === true
  const llmOverride = promptOverride.llm === true
  const firstMessageOverride = agentOverride.first_message === true
  const missingVariables = REQUIRED_DYNAMIC_VARIABLES.filter(
    (variable) => !dynamicVariables.includes(variable),
  )
  const supportedAudioFormat = /^pcm_\d+$/.test(audioFormat) || audioFormat.startsWith('mp3_')

  const issues: PerformerReadinessReport['issues'] = []
  if (!voiceOverride) {
    issues.push({
      code: 'voice_override_disabled',
      message: 'Enable the Voice ID override in the shared live voice Agent security settings.',
    })
  }
  if (!systemPromptOverride) {
    issues.push({
      code: 'system_prompt_override_disabled',
      message: 'Enable the System prompt override in the shared voice Agent security settings.',
    })
  }
  if (!llmOverride) {
    issues.push({
      code: 'llm_override_disabled',
      message: 'Enable the LLM override in the shared voice Agent security settings.',
    })
  }
  if (!firstMessageOverride) {
    issues.push({
      code: 'first_message_override_disabled',
      message: 'Enable the First message override in the shared voice Agent security settings.',
    })
  }
  if (!audioEnabled) {
    issues.push({
      code: 'performer_text_only',
      message: 'Disable text-only mode on the shared live voice Agent.',
    })
  }
  if (!responseEvents.includes('audio')) {
    issues.push({
      code: 'audio_event_unavailable',
      message: 'Enable the audio client event on the shared live voice Agent.',
    })
  }
  if (!responseEvents.some((event) => event === 'agent_response' || event === 'agent_chat_response_part')) {
    issues.push({
      code: 'response_text_event_unavailable',
      message: 'Enable agent_response or agent_chat_response_part on the shared live voice Agent.',
    })
  }
  if (!responseEvents.includes('agent_response_complete')) {
    issues.push({
      code: 'response_complete_event_unavailable',
      message: 'Enable agent_response_complete on the shared live voice Agent.',
    })
  }
  const requiredLiveEvents = [
    'user_transcript',
    'tentative_user_transcript',
    'interruption',
    'agent_response_correction',
    'vad_score',
  ]
  const missingLiveEvents = requiredLiveEvents.filter((event) => !responseEvents.includes(event))
  if (missingLiveEvents.length) {
    issues.push({
      code: 'live_conversation_events_unavailable',
      message: `Enable the live conversation client events: ${missingLiveEvents.join(', ')}.`,
    })
  }
  if (missingVariables.length) {
    issues.push({
      code: 'dynamic_variables_missing',
      message: `Add the live voice prompt variables: ${missingVariables.join(', ')}.`,
    })
  }
  if (!supportedAudioFormat) {
    issues.push({
      code: 'audio_format_unsupported',
      message: 'Use a PCM or MP3 Agent output format on the shared live voice Agent.',
    })
  }

  return {
    ready: issues.length === 0,
    issues,
    capabilities: {
      voiceOverride,
      systemPromptOverride,
      llmOverride,
      firstMessageOverride,
      audioEnabled,
      audioFormat,
      responseEvents,
      dynamicVariables,
    },
  }
}
