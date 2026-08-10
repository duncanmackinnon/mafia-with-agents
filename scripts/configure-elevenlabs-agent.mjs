import 'dotenv/config'

const apiKey = process.env.ELEVENLABS_API_KEY?.trim()
const agentId = process.env.ELEVENLABS_AGENT_ID?.trim()
const baseUrl = (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io').replace(/\/$/, '')
const checkOnly = process.argv.includes('--check')

if (!apiKey || !agentId) {
  console.error('ELEVENLABS_API_KEY and ELEVENLABS_AGENT_ID are required in .env.')
  process.exitCode = 1
}

const headers = {
  'xi-api-key': apiKey,
  accept: 'application/json',
}
const agentUrl = `${baseUrl}/v1/convai/agents/${encodeURIComponent(agentId)}`

async function readAgent() {
  const response = await fetch(agentUrl, { headers })
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500)
    throw new Error(`Agent lookup failed with HTTP ${response.status}. ${detail}`)
  }
  return response.json()
}

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function inspect(agent) {
  const conversationConfig = record(agent.conversation_config)
  const conversation = record(conversationConfig.conversation)
  const platformSettings = record(agent.platform_settings)
  const overrides = record(platformSettings.overrides)
  const configOverride = record(overrides.conversation_config_override)
  const agentOverride = record(configOverride.agent)
  const promptOverride = record(agentOverride.prompt)
  const events = Array.isArray(conversation.client_events) ? conversation.client_events : []
  const responseReady = events.some((event) => [
    'agent_response',
    'agent_chat_response_part',
    'agent_response_complete',
  ].includes(event))
  const issues = []
  if (promptOverride.prompt !== true) issues.push('System prompt override is disabled.')
  if (promptOverride.llm !== true) issues.push('LLM override is disabled.')
  if (conversation.text_only !== true && record(configOverride.conversation).text_only !== true) {
    issues.push('Text-only mode is unavailable.')
  }
  if (!responseReady) issues.push('No supported text response client event is enabled.')
  return { ready: issues.length === 0, issues, events }
}

try {
  const current = await readAgent()
  if (checkOnly) {
    const report = inspect(current)
    console.log(report.ready ? 'Shared Agent is ready.' : 'Shared Agent needs setup.')
    for (const issue of report.issues) console.log(`- ${issue}`)
    if (!report.ready) process.exitCode = 2
  } else {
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

    const nextOverrides = {
      ...overrides,
      conversation_config_override: {
        ...configOverride,
        agent: {
          ...agentOverride,
          prompt: {
            ...promptOverride,
            prompt: true,
            llm: true,
          },
        },
        conversation: {
          ...conversationOverride,
          text_only: true,
        },
      },
    }

    const response = await fetch(`${agentUrl}?enable_versioning_if_not_enabled=false`, {
      method: 'PATCH',
      headers: {
        ...headers,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        conversation_config: {
          ...conversationConfig,
          conversation: {
            ...conversation,
            text_only: true,
            client_events: clientEvents,
          },
        },
        platform_settings: {
          ...platformSettings,
          overrides: nextOverrides,
        },
      }),
    })

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 800)
      throw new Error(`Agent update failed with HTTP ${response.status}. ${detail}`)
    }

    const updated = await readAgent()
    const report = inspect(updated)
    if (!report.ready) {
      throw new Error(`Agent update returned, but readiness validation failed: ${report.issues.join(' ')}`)
    }

    console.log('Shared Agent configured successfully.')
    console.log('Enabled: per-turn system prompts, per-seat LLM routing, text-only reasoning, and complete text response events.')
    console.log('Voice audio remains on the separate ElevenLabs TTS path so every seat can keep a distinct voice.')
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Shared Agent setup failed.')
  process.exitCode = 1
}
