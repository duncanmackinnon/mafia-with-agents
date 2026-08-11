import 'dotenv/config'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const PERFORMER_PROMPT = `You are the voice performer for one player in a live game of Mafia.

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

const apiKey = process.env.ELEVENLABS_API_KEY?.trim()
const orchestratorId = process.env.ELEVENLABS_AGENT_ID?.trim()
let performerId = process.env.ELEVENLABS_VOICE_AGENT_ID?.trim()
const baseUrl = (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io').replace(/\/$/, '')
const checkOnly = process.argv.includes('--check')

if (!apiKey || !orchestratorId) {
  console.error('ELEVENLABS_API_KEY and ELEVENLABS_AGENT_ID are required in .env.')
  process.exit(1)
}

const headers = { 'xi-api-key': apiKey, accept: 'application/json' }

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

async function request(path, init) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...headers, ...(init?.headers || {}) },
  })
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 800)
    throw new Error(`${init?.method || 'GET'} ${path} failed with HTTP ${response.status}. ${detail}`)
  }
  return response.json()
}

async function readAgent(agentId) {
  return request(`/v1/convai/agents/${encodeURIComponent(agentId)}`)
}

function orchestratorReport(agent) {
  const conversationConfig = record(agent.conversation_config)
  const conversation = record(conversationConfig.conversation)
  const overrides = record(record(agent.platform_settings).overrides)
  const configOverride = record(overrides.conversation_config_override)
  const agentOverride = record(configOverride.agent)
  const promptOverride = record(agentOverride.prompt)
  const events = Array.isArray(conversation.client_events) ? conversation.client_events : []
  const issues = []
  if (promptOverride.prompt !== true) issues.push('System prompt override is disabled.')
  if (promptOverride.llm !== true) issues.push('LLM override is disabled.')
  if (conversation.text_only !== true && record(configOverride.conversation).text_only !== true) {
    issues.push('Text-only mode is unavailable.')
  }
  if (!events.some((event) => ['agent_response', 'agent_chat_response_part', 'agent_response_complete'].includes(event))) {
    issues.push('No supported text response client event is enabled.')
  }
  return { ready: issues.length === 0, issues }
}

function performerReport(agent) {
  const conversationConfig = record(agent.conversation_config)
  const performer = record(conversationConfig.agent)
  const prompt = String(record(performer.prompt).prompt || '')
  const conversation = record(conversationConfig.conversation)
  const tts = record(conversationConfig.tts)
  const overrides = record(record(agent.platform_settings).overrides)
  const ttsOverride = record(record(overrides.conversation_config_override).tts)
  const events = Array.isArray(conversation.client_events) ? conversation.client_events : []
  const requiredVariables = ['seat_name', 'personality', 'speaking_style', 'voice_signature']
  const issues = []
  if (ttsOverride.voice_id !== true) issues.push('Voice ID override is disabled.')
  if (conversation.text_only === true) issues.push('The performer is still text-only.')
  if (!events.includes('audio')) issues.push('The audio client event is disabled.')
  if (!events.includes('agent_response_complete')) issues.push('The response-complete event is disabled.')
  if (!events.some((event) => event === 'agent_response' || event === 'agent_chat_response_part')) {
    issues.push('No text response event is enabled.')
  }
  const missing = requiredVariables.filter((variable) => !prompt.includes(`{{${variable}}}`))
  if (missing.length) issues.push(`Missing dynamic prompt variables: ${missing.join(', ')}.`)
  if (!/^pcm_\d+$/.test(String(tts.agent_output_audio_format || '')) && !String(tts.agent_output_audio_format || '').startsWith('mp3_')) {
    issues.push('The Agent output audio format is not PCM or MP3.')
  }
  return { ready: issues.length === 0, issues }
}

function orchestratorPatch(current) {
  const conversationConfig = record(current.conversation_config)
  const conversation = record(conversationConfig.conversation)
  const platformSettings = record(current.platform_settings)
  const overrides = structuredClone(record(platformSettings.overrides))
  const configOverride = record(overrides.conversation_config_override)
  const agentOverride = record(configOverride.agent)
  const promptOverride = record(agentOverride.prompt)
  const conversationOverride = record(configOverride.conversation)
  const clientEvents = [...new Set([
    ...(Array.isArray(conversation.client_events) ? conversation.client_events : []),
    'agent_response',
    'agent_chat_response_part',
    'agent_response_complete',
  ])]

  return {
    conversation_config: {
      ...conversationConfig,
      conversation: { ...conversation, text_only: true, client_events: clientEvents },
    },
    platform_settings: {
      ...platformSettings,
      overrides: {
        ...overrides,
        conversation_config_override: {
          ...configOverride,
          agent: {
            ...agentOverride,
            prompt: { ...promptOverride, prompt: true, llm: true },
          },
          conversation: { ...conversationOverride, text_only: true },
        },
      },
    },
  }
}

function performerPatch(current) {
  const conversationConfig = record(current.conversation_config)
  const agent = record(conversationConfig.agent)
  const prompt = record(agent.prompt)
  const dynamicVariables = record(agent.dynamic_variables)
  const placeholders = record(dynamicVariables.dynamic_variable_placeholders)
  const conversation = record(conversationConfig.conversation)
  const tts = record(conversationConfig.tts)
  const platformSettings = record(current.platform_settings)
  const overrides = structuredClone(record(platformSettings.overrides))
  const configOverride = record(overrides.conversation_config_override)
  const ttsOverride = record(configOverride.tts)
  const clientEvents = [...new Set([
    ...(Array.isArray(conversation.client_events) ? conversation.client_events : []),
    'audio',
    'agent_response',
    'agent_chat_response_part',
    'agent_response_complete',
  ])]

  return {
    conversation_config: {
      ...conversationConfig,
      agent: {
        ...agent,
        first_message: '',
        dynamic_variables: {
          ...dynamicVariables,
          dynamic_variable_placeholders: {
            ...placeholders,
            seat_name: 'Mara Voss',
            personality: 'Direct, observant, and evidence-led.',
            speaking_style: 'Natural, concise declarative speech.',
            voice_signature: 'A clean theory beats a cloud of maybes.',
          },
        },
        prompt: {
          ...prompt,
          prompt: PERFORMER_PROMPT,
          temperature: 0.4,
          max_tokens: 110,
          tool_ids: [],
          knowledge_base: [],
          tools: [],
        },
      },
      conversation: { ...conversation, text_only: false, client_events: clientEvents },
      tts: {
        ...tts,
        agent_output_audio_format: /^pcm_\d+$/.test(String(tts.agent_output_audio_format || ''))
          ? tts.agent_output_audio_format
          : 'pcm_16000',
      },
    },
    platform_settings: {
      ...platformSettings,
      overrides: {
        ...overrides,
        conversation_config_override: {
          ...configOverride,
          tts: { ...ttsOverride, voice_id: true },
        },
      },
    },
  }
}

async function patchAgent(agentId, patch) {
  await request(`/v1/convai/agents/${encodeURIComponent(agentId)}?enable_versioning_if_not_enabled=false`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

function savePerformerId(agentId) {
  const envPath = resolve(process.cwd(), '.env')
  const current = existsSync(envPath) ? readFileSync(envPath, 'utf8') : ''
  const line = `ELEVENLABS_VOICE_AGENT_ID=${agentId}`
  const next = /^ELEVENLABS_VOICE_AGENT_ID=.*$/m.test(current)
    ? current.replace(/^ELEVENLABS_VOICE_AGENT_ID=.*$/m, line)
    : `${current.replace(/\s*$/, '')}${current.trim() ? '\n' : ''}${line}\n`
  writeFileSync(envPath, next, 'utf8')
}

try {
  const orchestrator = await readAgent(orchestratorId)

  if (checkOnly) {
    const orchestratorStatus = orchestratorReport(orchestrator)
    console.log(orchestratorStatus.ready ? 'Orchestrator Agent is ready.' : 'Orchestrator Agent needs setup.')
    for (const issue of orchestratorStatus.issues) console.log(`- ${issue}`)

    if (!performerId) {
      console.log('Performer Agent needs setup.')
      console.log('- ELEVENLABS_VOICE_AGENT_ID is missing. Run npm run setup:agents.')
      process.exitCode = 2
    } else {
      const performer = await readAgent(performerId)
      const performerStatus = performerReport(performer)
      console.log(performerStatus.ready ? 'Performer Agent is ready.' : 'Performer Agent needs setup.')
      for (const issue of performerStatus.issues) console.log(`- ${issue}`)
      if (!orchestratorStatus.ready || !performerStatus.ready) process.exitCode = 2
    }
  } else {
    await patchAgent(orchestratorId, orchestratorPatch(orchestrator))

    if (!performerId) {
      const created = await request('/v1/convai/agents/create', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...performerPatch(orchestrator),
          name: 'Mafia - Shared Voice Performer',
          tags: ['mafia', 'shared-performer'],
        }),
      })
      performerId = String(created.agent_id || '').trim()
      if (!performerId) throw new Error('ElevenLabs created the performer but returned no Agent ID.')
      savePerformerId(performerId)
      console.log('Created the shared performer Agent and saved its ID to .env.')
    } else {
      const performer = await readAgent(performerId)
      await patchAgent(performerId, performerPatch(performer))
    }

    const [updatedOrchestrator, updatedPerformer] = await Promise.all([
      readAgent(orchestratorId),
      readAgent(performerId),
    ])
    const orchestratorStatus = orchestratorReport(updatedOrchestrator)
    const performerStatus = performerReport(updatedPerformer)
    if (!orchestratorStatus.ready || !performerStatus.ready) {
      throw new Error(`Readiness validation failed. ${[
        ...orchestratorStatus.issues.map((issue) => `Orchestrator: ${issue}`),
        ...performerStatus.issues.map((issue) => `Performer: ${issue}`),
      ].join(' ')}`)
    }

    console.log('Both shared Mafia Agents are configured successfully.')
    console.log('Orchestrator: private text reasoning with per-seat prompt and LLM routing.')
    console.log('Performer: Agent-native audio with dynamic personality variables and per-turn voice overrides.')
    console.log(`Set ELEVENLABS_VOICE_AGENT_ID=${performerId} in Vercel Preview and Production, then redeploy.`)
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Shared Agent setup failed.')
  process.exitCode = 1
}
