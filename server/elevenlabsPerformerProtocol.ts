type UnknownRecord = Record<string, unknown>

const REQUIRED_DYNAMIC_VARIABLES = [
  'seat_name',
  'personality',
  'speaking_style',
  'voice_signature',
] as const

export const ELEVENLABS_PERFORMER_PROMPT = `You are the voice performer for one player in a live game of Mafia.

CURRENT SEAT
Name: {{seat_name}}
Personality: {{personality}}
Speaking style: {{speaking_style}}
Voice signature: {{voice_signature}}

PERFORMANCE RULES
- The user's message contains a strategic draft approved by the private game orchestrator.
- Deliver the draft as {{seat_name}} in natural first-person speech, using the personality and speaking style above.
- Preserve every player name, accusation, uncertainty, denial, role claim, and investigation fact in the draft. Never add, remove, strengthen, or reverse a game fact.
- Do not introduce yourself, greet the listener, explain the task, mention a draft, or describe stage directions.
- Return only the spoken line. Keep it to 1-3 short sentences and no more than 55 words.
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
  | 'performer_text_only'
  | 'audio_event_unavailable'
  | 'response_text_event_unavailable'
  | 'response_complete_event_unavailable'
  | 'dynamic_variables_missing'
  | 'audio_format_unsupported'
  | 'agent_unreachable'

export interface PerformerReadinessReport {
  ready: boolean
  issues: Array<{ code: PerformerReadinessIssueCode; message: string }>
  capabilities: {
    voiceOverride: boolean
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
      audioEnabled: false,
      audioFormat: '',
      responseEvents: [],
      dynamicVariables: [],
    },
  }
}

/** Checks the second shared Agent that performs a strategic draft as a voiced seat. */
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
  const missingVariables = REQUIRED_DYNAMIC_VARIABLES.filter(
    (variable) => !dynamicVariables.includes(variable),
  )
  const supportedAudioFormat = /^pcm_\d+$/.test(audioFormat) || audioFormat.startsWith('mp3_')

  const issues: PerformerReadinessReport['issues'] = []
  if (!voiceOverride) {
    issues.push({
      code: 'voice_override_disabled',
      message: 'Enable the Voice ID override in the shared performer Agent security settings.',
    })
  }
  if (!audioEnabled) {
    issues.push({
      code: 'performer_text_only',
      message: 'Disable text-only mode on the shared performer Agent.',
    })
  }
  if (!responseEvents.includes('audio')) {
    issues.push({
      code: 'audio_event_unavailable',
      message: 'Enable the audio client event on the shared performer Agent.',
    })
  }
  if (!responseEvents.some((event) => event === 'agent_response' || event === 'agent_chat_response_part')) {
    issues.push({
      code: 'response_text_event_unavailable',
      message: 'Enable agent_response or agent_chat_response_part on the shared performer Agent.',
    })
  }
  if (!responseEvents.includes('agent_response_complete')) {
    issues.push({
      code: 'response_complete_event_unavailable',
      message: 'Enable agent_response_complete on the shared performer Agent.',
    })
  }
  if (missingVariables.length) {
    issues.push({
      code: 'dynamic_variables_missing',
      message: `Add the performer prompt variables: ${missingVariables.join(', ')}.`,
    })
  }
  if (!supportedAudioFormat) {
    issues.push({
      code: 'audio_format_unsupported',
      message: 'Use a PCM or MP3 Agent output format on the shared performer Agent.',
    })
  }

  return {
    ready: issues.length === 0,
    issues,
    capabilities: { voiceOverride, audioEnabled, audioFormat, responseEvents, dynamicVariables },
  }
}
