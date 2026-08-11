import 'dotenv/config'
import express from 'express'
import WebSocket from 'ws'
import { z } from 'zod'
import { modelForStableAgentSeat } from '../src/domain/agentRouting.js'
import { makePlayableAgentAudio, type PlayableAgentAudio } from './agentAudio.js'
import {
  createAgentResponseState,
  inspectElevenLabsAgentReadiness,
  normalizeAgentAnswer,
  reduceAgentResponseEvent,
  type AgentReadinessReport,
} from './elevenlabsAgentProtocol.js'
import {
  emptyPerformerReadiness,
  inspectElevenLabsPerformerReadiness,
  type PerformerReadinessReport,
} from './elevenlabsPerformerProtocol.js'
import {
  filterReservedGuideVoice,
  guideSpeechBody,
  guideSpeechRequest,
  resolveGuideVoiceId,
} from './guideSpeech.js'

export const app = express()
const elevenLabsBaseUrl = (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io').replace(/\/$/, '')
const elevenLabsApiKey = process.env.ELEVENLABS_API_KEY?.trim()
const elevenLabsAgentId = process.env.ELEVENLABS_AGENT_ID?.trim()
const elevenLabsVoiceAgentId = process.env.ELEVENLABS_VOICE_AGENT_ID?.trim()
const elevenLabsGuideVoiceId = resolveGuideVoiceId(process.env.ELEVENLABS_GUIDE_VOICE_ID)
const configuredAgentLlmModels = [...new Set(
  (process.env.ELEVENLABS_LLM_MODELS || '')
    .split(',')
    .map((model) => model.trim())
    .filter((model) => model.length > 0 && model.length <= 128),
)].slice(0, 64)

app.disable('x-powered-by')
app.use(express.json({ limit: '64kb' }))

function requireElevenLabs(res: express.Response) {
  if (elevenLabsApiKey) return true
  res.status(503).json({
    error: 'ElevenLabs is not configured. Add ELEVENLABS_API_KEY to the server environment or use Demo voices.',
  })
  return false
}

function requireAgenticElevenLabs(res: express.Response) {
  if (!requireElevenLabs(res)) return false
  if (elevenLabsAgentId && elevenLabsVoiceAgentId) return true
  res.status(503).json({
    error: 'The two shared ElevenLabs Agents are not configured. Add ELEVENLABS_AGENT_ID and ELEVENLABS_VOICE_AGENT_ID to the server environment.',
  })
  return false
}

interface CachedAgentReadiness {
  checkedAt: number
  report: AgentReadinessReport
}

let agentReadinessCache: CachedAgentReadiness | undefined
let performerReadinessCache: { checkedAt: number; report: PerformerReadinessReport } | undefined

async function getSharedAgentReadiness(force = false): Promise<AgentReadinessReport> {
  if (!elevenLabsApiKey || !elevenLabsAgentId) {
    return {
      ready: false,
      issues: [],
      capabilities: {
        systemPromptOverride: false,
        llmOverride: false,
        textOnlyByDefault: false,
        textOnlyOverride: false,
        textOnlyAchievable: false,
        languageOverride: false,
        customLlmExtraBody: false,
        responseEvents: [],
      },
    }
  }

  if (!force && agentReadinessCache && Date.now() - agentReadinessCache.checkedAt < 30_000) {
    return agentReadinessCache.report
  }

  try {
    const result = await elevenLabsFetch(`/v1/convai/agents/${encodeURIComponent(elevenLabsAgentId)}`)
    if (!result.ok) {
      throw new Error(`Agent lookup returned HTTP ${result.status}.`)
    }
    const report = inspectElevenLabsAgentReadiness(await result.json())
    agentReadinessCache = { checkedAt: Date.now(), report }
    return report
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The Agent lookup failed.'
    return {
      ready: false,
      issues: [{
        code: 'agent_unreachable',
        message: `The shared Agent could not be verified. ${message}`,
      }],
      capabilities: {
        systemPromptOverride: false,
        llmOverride: false,
        textOnlyByDefault: false,
        textOnlyOverride: false,
        textOnlyAchievable: false,
        languageOverride: false,
        customLlmExtraBody: false,
        responseEvents: [],
      },
    }
  }
}

async function getPerformerAgentReadiness(force = false): Promise<PerformerReadinessReport> {
  if (!elevenLabsApiKey || !elevenLabsVoiceAgentId) return emptyPerformerReadiness()

  if (!force && performerReadinessCache && Date.now() - performerReadinessCache.checkedAt < 30_000) {
    return performerReadinessCache.report
  }

  try {
    const result = await elevenLabsFetch(`/v1/convai/agents/${encodeURIComponent(elevenLabsVoiceAgentId)}`)
    if (!result.ok) throw new Error(`Performer Agent lookup returned HTTP ${result.status}.`)
    const report = inspectElevenLabsPerformerReadiness(await result.json())
    performerReadinessCache = { checkedAt: Date.now(), report }
    return report
  } catch (error) {
    const report = emptyPerformerReadiness()
    report.issues.push({
      code: 'agent_unreachable',
      message: `The shared performer Agent could not be verified. ${error instanceof Error ? error.message : 'The Agent lookup failed.'}`,
    })
    return report
  }
}

async function elevenLabsFetch(path: string, init?: RequestInit, timeoutMs = 20_000) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(`${elevenLabsBaseUrl}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        'xi-api-key': elevenLabsApiKey || '',
        ...(init?.headers || {}),
      },
    })
  } finally {
    clearTimeout(timeout)
  }
}

app.get('/api/health', async (_request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  const orchestratorCredentialsConfigured = Boolean(elevenLabsApiKey && elevenLabsAgentId)
  const voiceAgentCredentialsConfigured = Boolean(elevenLabsApiKey && elevenLabsVoiceAgentId)
  const [orchestratorReadiness, performerReadiness] = await Promise.all([
    orchestratorCredentialsConfigured ? getSharedAgentReadiness() : undefined,
    voiceAgentCredentialsConfigured ? getPerformerAgentReadiness() : undefined,
  ])
  const agenticConfigured = Boolean(orchestratorReadiness?.ready && performerReadiness?.ready)
  response.json({
    ok: true,
    provider: elevenLabsApiKey ? 'elevenlabs' : 'demo',
    elevenLabsConfigured: Boolean(elevenLabsApiKey),
    agentCredentialsConfigured: orchestratorCredentialsConfigured && voiceAgentCredentialsConfigured,
    orchestratorCredentialsConfigured,
    voiceAgentCredentialsConfigured,
    orchestratorReady: Boolean(orchestratorReadiness?.ready),
    voiceAgentReady: Boolean(performerReadiness?.ready),
    agenticConfigured,
    agenticIssues: [
      ...(orchestratorCredentialsConfigured
        ? orchestratorReadiness?.issues.map((issue) => `Orchestrator: ${issue.message}`) ?? []
        : ['Orchestrator: ELEVENLABS_AGENT_ID is missing.']),
      ...(voiceAgentCredentialsConfigured
        ? performerReadiness?.issues.map((issue) => `Performer: ${issue.message}`) ?? []
        : ['Performer: ELEVENLABS_VOICE_AGENT_ID is missing.']),
    ],
  })
})

const microphoneAudioBody = express.raw({
  type: ['audio/*', 'application/octet-stream'],
  // Vercel Functions accept request bodies up to 4.5 MB. Keep this lower so
  // callers receive a clear JSON error from the app rather than a platform 413.
  limit: '4mb',
})

function audioFileExtension(contentType: string) {
  if (contentType.includes('mp4') || contentType.includes('m4a')) return 'm4a'
  if (contentType.includes('ogg')) return 'ogg'
  if (contentType.includes('mpeg') || contentType.includes('mp3')) return 'mp3'
  if (contentType.includes('wav')) return 'wav'
  return 'webm'
}

app.post('/api/elevenlabs/transcribe', microphoneAudioBody, async (request, response) => {
  if (!requireElevenLabs(response)) return
  if (!Buffer.isBuffer(request.body)) {
    response.status(415).json({ error: 'Send the microphone recording as an audio/* or application/octet-stream body.' })
    return
  }
  if (request.body.length === 0) {
    response.status(400).json({ error: 'The microphone recording was empty.' })
    return
  }

  const contentType = String(request.headers['content-type'] || 'application/octet-stream').toLowerCase()
  const form = new FormData()
  form.append(
    'file',
    new Blob([new Uint8Array(request.body)], { type: contentType }),
    `microphone.${audioFileExtension(contentType)}`,
  )
  form.append('model_id', 'scribe_v2')
  form.append('tag_audio_events', 'false')
  form.append('diarize', 'false')

  try {
    const result = await elevenLabsFetch(
      '/v1/speech-to-text',
      { method: 'POST', headers: { accept: 'application/json' }, body: form },
      60_000,
    )
    if (!result.ok) {
      const detail = await result.text()
      response.status(result.status || 502).json({
        error: 'ElevenLabs could not transcribe the recording.',
        detail: detail.slice(0, 500),
      })
      return
    }

    const body = (await result.json()) as {
      text?: string
      language_code?: string
      language_probability?: number
    }
    const text = body.text?.trim()
    if (!text) {
      response.status(422).json({ error: 'ElevenLabs did not recognize any speech in the recording.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      text,
      languageCode: body.language_code,
      languageProbability: body.language_probability,
    })
  } catch (error) {
    response.status(502).json({ error: error instanceof Error ? error.message : 'Transcription failed.' })
  }
})

app.get('/api/elevenlabs/voices', async (_request, response) => {
  if (!requireElevenLabs(response)) return
  try {
    const result = await elevenLabsFetch('/v2/voices?page_size=100')
    const body = await result.text()
    if (!result.ok) {
      response.status(result.status).type('application/json').send(body)
      return
    }

    try {
      response.status(result.status).json(
        filterReservedGuideVoice(JSON.parse(body), elevenLabsGuideVoiceId),
      )
    } catch {
      response.status(502).json({ error: 'ElevenLabs returned an invalid voice catalog.' })
    }
  } catch (error) {
    response.status(502).json({ error: error instanceof Error ? error.message : 'Voice lookup failed.' })
  }
})

function modelIdsFromCatalog(value: unknown) {
  const root = value && typeof value === 'object' ? value as Record<string, unknown> : undefined
  const entries = Array.isArray(value)
    ? value
    : Array.isArray(root?.llms)
      ? root.llms
      : []

  return [...new Set(entries.flatMap((entry) => {
    if (typeof entry === 'string') return entry.trim() ? [entry.trim()] : []
    if (!entry || typeof entry !== 'object') return []
    const item = entry as Record<string, unknown>
    const model = [item.llm, item.model_id, item.id].find((candidate) => typeof candidate === 'string')
    if (typeof model !== 'string' || !model.trim() || model.trim().length > 128) return []

    const deprecation = item.deprecation_info && typeof item.deprecation_info === 'object'
      ? item.deprecation_info as Record<string, unknown>
      : undefined
    const status = String(deprecation?.status ?? deprecation?.deprecation_status ?? '')
      .toLowerCase()
      .replace(/[\s-]+/g, '_')
    const explicitlyDeprecated = item.is_deprecated === true
      || deprecation?.is_deprecated === true
      || (status.includes('deprecated') && !status.includes('not_deprecated'))
    return explicitlyDeprecated ? [] : [model.trim()]
  }))].sort((left, right) => left.localeCompare(right))
}

let agentLlmCatalogCache: string[] | undefined

async function getAgentLlmModels() {
  if (configuredAgentLlmModels.length) return configuredAgentLlmModels
  if (agentLlmCatalogCache) return agentLlmCatalogCache

  try {
    const result = await elevenLabsFetch('/v1/convai/llm/list')
    if (!result.ok) return agentLlmCatalogCache ?? []
    const models = modelIdsFromCatalog(await result.json())
    agentLlmCatalogCache = models
    return models
  } catch {
    return agentLlmCatalogCache ?? []
  }
}

app.get('/api/elevenlabs/models', async (_request, response) => {
  if (!requireElevenLabs(response)) return
  try {
    const [speechResult, llms] = await Promise.all([
      elevenLabsFetch('/v1/models'),
      getAgentLlmModels(),
    ])
    const speech = speechResult.ok ? await speechResult.json() : []
    response.json({ speech, llms })
  } catch (error) {
    response.status(502).json({ error: error instanceof Error ? error.message : 'Model lookup failed.' })
  }
})

app.post('/api/elevenlabs/guide-speech', async (request, response) => {
  if (!requireElevenLabs(response)) return
  const parsed = guideSpeechRequest.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ error: 'Invalid guide speech request.', details: parsed.error.flatten() })
    return
  }

  try {
    const result = await elevenLabsFetch(
      `/v1/text-to-speech/${encodeURIComponent(elevenLabsGuideVoiceId)}/stream?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'audio/mpeg' },
        body: JSON.stringify(guideSpeechBody(parsed.data.text)),
      },
    )

    if (!result.ok || !result.body) {
      const detail = await result.text()
      response.status(result.status || 502).json({
        error: 'ElevenLabs guide speech generation failed.',
        detail: detail.slice(0, 500),
      })
      return
    }

    response.status(200)
    response.setHeader('Content-Type', result.headers.get('content-type') || 'audio/mpeg')
    response.setHeader('Cache-Control', 'no-store')
    const reader = result.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      response.write(Buffer.from(value))
    }
    response.end()
  } catch (error) {
    response.status(502).json({
      error: error instanceof Error ? error.message : 'Guide speech failed.',
    })
  }
})

const agentTurnRequest = z.object({
  systemPrompt: z.string().trim().min(20).max(24_000),
  userText: z.string().trim().min(1).max(12_000),
  route: z.object({
    gameSeed: z.number().int().min(1).max(0xffffffff),
    seatId: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
    seatIds: z.array(z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/)).min(1).max(12),
    personalityId: z.string().trim().min(1).max(160),
  }).superRefine((route, context) => {
    if (!route.seatIds.includes(route.seatId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'seatId must be present in seatIds.' })
    }
    if (new Set(route.seatIds).size !== route.seatIds.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'seatIds must be unique.' })
    }
  }),
  temperature: z.number().min(0.35).max(0.9),
})

function runAgentTurn({
  signedUrl,
  systemPrompt,
  userText,
  llmModel,
  temperature,
  readiness,
}: {
  signedUrl: string
  systemPrompt: string
  userText: string
  llmModel?: string
  temperature: number
  readiness: AgentReadinessReport
}) {
  return new Promise<string>((resolve, reject) => {
    const socket = new WebSocket(signedUrl)
    let responseState = createAgentResponseState()
    let userMessageSent = false
    let settled = false
    const timeout = setTimeout(() => fail(new Error('ElevenLabs Agent turn timed out after 30 seconds.')), 30_000)

    const send = (value: unknown) => socket.send(JSON.stringify(value))
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      if (socket.readyState === WebSocket.OPEN) socket.close()
      reject(error)
    }
    const finish = (eventAnswer?: string) => {
      if (settled) return
      const answer = (
        eventAnswer
        || responseState.completeText
        || responseState.streamedText
      ).trim()
      if (!answer) {
        fail(new Error('ElevenLabs Agent completed without a response.'))
        return
      }
      settled = true
      clearTimeout(timeout)
      socket.close(1000, 'one-shot turn complete')
      resolve(normalizeAgentAnswer(answer).slice(0, 1_200))
    }

    socket.on('open', () => {
      const promptOverride: { prompt: string; llm?: string } = { prompt: systemPrompt }
      if (llmModel) promptOverride.llm = llmModel
      const conversationConfigOverride: {
        agent: { prompt: { prompt: string; llm?: string } }
        conversation?: { text_only: boolean }
      } = {
        agent: { prompt: promptOverride },
      }
      if (!readiness.capabilities.textOnlyByDefault && readiness.capabilities.textOnlyOverride) {
        conversationConfigOverride.conversation = { text_only: true }
      }

      const initiation: Record<string, unknown> = {
        type: 'conversation_initiation_client_data',
        conversation_config_override: conversationConfigOverride,
      }
      if (readiness.capabilities.customLlmExtraBody) {
        initiation.custom_llm_extra_body = { temperature, max_tokens: 220 }
      }
      send(initiation)
    })

    socket.on('message', (raw) => {
      try {
        const event = JSON.parse(raw.toString())
        if (event.type === 'ping') {
          const wait = Number(event.ping_event?.ping_ms || 0)
          setTimeout(() => {
            if (socket.readyState === WebSocket.OPEN) {
              send({ type: 'pong', event_id: event.ping_event?.event_id })
            }
          }, wait)
          return
        }
        if (event.type === 'conversation_initiation_metadata' && !userMessageSent) {
          userMessageSent = true
          send({ type: 'user_message', text: userText })
          return
        }
        const progress = reduceAgentResponseEvent(responseState, event)
        responseState = progress.state
        if (progress.terminal && userMessageSent) {
          finish(progress.answer)
          return
        }
        if (event.type === 'client_error' || event.type === 'error') {
          fail(new Error(`ElevenLabs Agent error: ${JSON.stringify(event).slice(0, 500)}`))
        }
      } catch (error) {
        fail(error instanceof Error ? error : new Error('Invalid ElevenLabs Agent event.'))
      }
    })
    socket.on('error', (error) => fail(error))
    socket.on('close', (code, reasonBuffer) => {
      if (settled) return
      const buffered = (responseState.completeText || responseState.streamedText).trim()
      if (buffered) {
        finish(buffered)
        return
      }
      const reason = reasonBuffer.toString().trim()
      fail(new Error(
        `ElevenLabs Agent connection closed before the turn completed (code ${code}${reason ? `: ${reason}` : ''}).`,
      ))
    })
  })
}

app.post('/api/elevenlabs/agent-turn', async (request, response) => {
  if (!requireAgenticElevenLabs(response)) return
  const parsed = agentTurnRequest.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ error: 'Invalid Agent turn request.', details: parsed.error.flatten() })
    return
  }
  try {
    const readiness = await getSharedAgentReadiness()
    if (!readiness.ready) {
      response.status(503).json({
        error: 'The shared ElevenLabs Agent is not ready.',
        detail: readiness.issues.map((issue) => issue.message).join(' '),
      })
      return
    }
    const llmModels = await getAgentLlmModels()
    const llmModel = modelForStableAgentSeat(llmModels, parsed.data.route)
    const signedUrlResult = await elevenLabsFetch(
      `/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(elevenLabsAgentId!)}`,
    )
    if (!signedUrlResult.ok) {
      response.status(signedUrlResult.status).json({ error: 'Could not authorize the ElevenLabs Agent.' })
      return
    }
    const signedUrlBody = (await signedUrlResult.json()) as { signed_url?: string }
    if (!signedUrlBody.signed_url) {
      response.status(502).json({ error: 'ElevenLabs returned no signed Agent URL.' })
      return
    }
    const text = await runAgentTurn({
      signedUrl: signedUrlBody.signed_url,
      systemPrompt: parsed.data.systemPrompt,
      userText: parsed.data.userText,
      llmModel,
      temperature: parsed.data.temperature,
      readiness,
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json({ text, llmModel })
  } catch (error) {
    response.status(502).json({ error: error instanceof Error ? error.message : 'ElevenLabs Agent turn failed.' })
  }
})

const performerTurnRequest = z.object({
  draft: z.string().trim().min(1).max(1_200),
  voiceId: z.string().trim().min(1).max(128),
  seat: z.object({
    name: z.string().trim().min(1).max(80),
    personality: z.string().trim().min(1).max(2_000),
    speakingStyle: z.string().trim().min(1).max(600),
    voiceSignature: z.string().trim().min(1).max(400),
  }),
})

function runPerformerTurn({
  signedUrl,
  draft,
  voiceId,
  seat,
}: z.infer<typeof performerTurnRequest> & { signedUrl: string }) {
  return new Promise<{ text: string; audio: PlayableAgentAudio }>((resolve, reject) => {
    const socket = new WebSocket(signedUrl)
    let responseState = createAgentResponseState()
    let userMessageSent = false
    let settled = false
    let outputFormat = ''
    let encodedAudioSize = 0
    const audioChunks: string[] = []
    let finishTimer: NodeJS.Timeout | undefined
    const timeout = setTimeout(
      () => fail(new Error('ElevenLabs performer Agent timed out after 45 seconds.')),
      45_000,
    )

    const send = (value: unknown) => socket.send(JSON.stringify(value))
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      if (finishTimer) clearTimeout(finishTimer)
      if (socket.readyState === WebSocket.OPEN) socket.close()
      reject(error)
    }
    const finish = () => {
      if (settled) return
      const text = (responseState.completeText || responseState.streamedText).trim()
      if (!text) {
        fail(new Error('The performer Agent completed without a spoken response.'))
        return
      }
      try {
        const audio = makePlayableAgentAudio(audioChunks, outputFormat)
        settled = true
        clearTimeout(timeout)
        if (finishTimer) clearTimeout(finishTimer)
        socket.close(1000, 'one-shot performance complete')
        resolve({ text: text.slice(0, 1_200), audio })
      } catch (error) {
        fail(error instanceof Error ? error : new Error('The performer Agent audio was invalid.'))
      }
    }
    const scheduleFinish = () => {
      if (settled || !audioChunks.length || !outputFormat) return
      if (!(responseState.completeText || responseState.streamedText).trim()) return
      if (finishTimer) clearTimeout(finishTimer)
      // Some ElevenLabs workspaces expose agent_response_complete in config but
      // do not emit it. A short audio-quiet window safely completes those turns.
      finishTimer = setTimeout(finish, 500)
    }

    socket.on('open', () => {
      send({
        type: 'conversation_initiation_client_data',
        conversation_config_override: { tts: { voice_id: voiceId } },
        dynamic_variables: {
          seat_name: seat.name,
          personality: seat.personality,
          speaking_style: seat.speakingStyle,
          voice_signature: seat.voiceSignature,
        },
      })
    })

    socket.on('message', (raw) => {
      try {
        const event = JSON.parse(raw.toString()) as Record<string, unknown>
        if (event.type === 'ping') {
          const ping = event.ping_event && typeof event.ping_event === 'object'
            ? event.ping_event as Record<string, unknown>
            : {}
          const wait = Number(ping.ping_ms || 0)
          setTimeout(() => {
            if (socket.readyState === WebSocket.OPEN) {
              send({ type: 'pong', event_id: ping.event_id })
            }
          }, wait)
          return
        }
        if (event.type === 'conversation_initiation_metadata') {
          const metadata = event.conversation_initiation_metadata_event
            && typeof event.conversation_initiation_metadata_event === 'object'
            ? event.conversation_initiation_metadata_event as Record<string, unknown>
            : {}
          outputFormat = typeof metadata.agent_output_audio_format === 'string'
            ? metadata.agent_output_audio_format
            : ''
          if (!userMessageSent) {
            userMessageSent = true
            send({
              type: 'user_message',
              text: `Perform this approved strategic line faithfully. Return only the in-character spoken line.\n\n<strategic_draft>\n${draft}\n</strategic_draft>`,
            })
          }
          return
        }
        if (event.type === 'audio') {
          const audioEvent = event.audio_event && typeof event.audio_event === 'object'
            ? event.audio_event as Record<string, unknown>
            : {}
          if (typeof audioEvent.audio_base_64 === 'string' && audioEvent.audio_base_64) {
            encodedAudioSize += audioEvent.audio_base_64.length
            if (encodedAudioSize > 3_800_000) {
              fail(new Error('The performer Agent audio exceeded the safe response size.'))
              return
            }
            audioChunks.push(audioEvent.audio_base_64)
            scheduleFinish()
          }
          return
        }
        if (event.type === 'agent_response_correction') {
          const correction = event.agent_response_correction_event
            && typeof event.agent_response_correction_event === 'object'
            ? event.agent_response_correction_event as Record<string, unknown>
            : {}
          if (typeof correction.corrected_agent_response === 'string') {
            responseState = { ...responseState, completeText: correction.corrected_agent_response }
          }
          return
        }

        const progress = reduceAgentResponseEvent(responseState, event)
        responseState = progress.state
        if (event.type === 'agent_response_complete' && userMessageSent) {
          finish()
          return
        }
        if (progress.terminal && userMessageSent) scheduleFinish()
        if (event.type === 'client_error' || event.type === 'error') {
          fail(new Error(`ElevenLabs performer Agent error: ${JSON.stringify(event).slice(0, 500)}`))
        }
      } catch (error) {
        fail(error instanceof Error ? error : new Error('Invalid ElevenLabs performer event.'))
      }
    })
    socket.on('error', (error) => fail(error))
    socket.on('close', (code, reasonBuffer) => {
      if (settled) return
      const hasText = Boolean((responseState.completeText || responseState.streamedText).trim())
      if (hasText && audioChunks.length && outputFormat) {
        finish()
        return
      }
      const reason = reasonBuffer.toString().trim()
      fail(new Error(
        `ElevenLabs performer connection closed before audio completed (code ${code}${reason ? `: ${reason}` : ''}).`,
      ))
    })
  })
}

app.post('/api/elevenlabs/perform-turn', async (request, response) => {
  if (!requireAgenticElevenLabs(response)) return
  const parsed = performerTurnRequest.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ error: 'Invalid performer turn request.', details: parsed.error.flatten() })
    return
  }

  try {
    const readiness = await getPerformerAgentReadiness()
    if (!readiness.ready) {
      response.status(503).json({
        error: 'The shared ElevenLabs performer Agent is not ready.',
        detail: readiness.issues.map((issue) => issue.message).join(' '),
      })
      return
    }
    const signedUrlResult = await elevenLabsFetch(
      `/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(elevenLabsVoiceAgentId!)}`,
    )
    if (!signedUrlResult.ok) {
      response.status(signedUrlResult.status).json({ error: 'Could not authorize the ElevenLabs performer Agent.' })
      return
    }
    const signedUrlBody = (await signedUrlResult.json()) as { signed_url?: string }
    if (!signedUrlBody.signed_url) {
      response.status(502).json({ error: 'ElevenLabs returned no signed performer Agent URL.' })
      return
    }

    const turn = await runPerformerTurn({ signedUrl: signedUrlBody.signed_url, ...parsed.data })
    response.setHeader('Cache-Control', 'no-store')
    response.json(turn)
  } catch (error) {
    response.status(502).json({
      error: error instanceof Error ? error.message : 'ElevenLabs performer Agent turn failed.',
    })
  }
})

app.use('/api', (_request, response) => {
  response.status(404).json({ error: 'API route not found.' })
})

app.use((error: unknown, request: express.Request, response: express.Response, next: express.NextFunction) => {
  const status = error && typeof error === 'object' && 'status' in error
    ? Number(error.status)
    : 0
  if (!request.path.startsWith('/api/')) {
    next(error)
    return
  }
  if (status === 413) {
    response.status(413).json({
      error: 'The microphone recording is too large. Keep the message brief, then try again.',
    })
    return
  }
  if (response.headersSent) {
    next(error)
    return
  }

  const message = error instanceof Error ? error.message : 'Unexpected API error.'
  console.error('Mafia API request failed', {
    method: request.method,
    path: request.originalUrl,
    status: status >= 400 && status < 600 ? status : 500,
    message,
  })
  response.status(status >= 400 && status < 600 ? status : 500).json({
    error: 'The game server could not complete that request.',
  })
})

export default app
