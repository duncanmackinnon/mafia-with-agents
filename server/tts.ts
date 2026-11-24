import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { ALL_PERSONAS } from '../src/domain/roster.js'

const ttsRequestSchema = z.object({
  text: z.string().trim().min(1).max(450),
  seatId: z.string().trim().max(64).optional(),
  voiceId: z.string().trim().regex(/^[A-Za-z0-9_-]{8,128}$/).optional(),
})

const PREMADE_BY_HINT = {
  female: ['21m00Tcm4TlvDq8ikWAM', 'EXAVITQu4vr4xnSDxMaL', 'MF3mGyEYCl7XYWbV9V6O', 'AZnzlk1XvdvUeBnXmlld', 'ThT5KcBeYPX3keUQqHPh'],
  male: ['pNInz6obpgDQGcFmaJgB', 'ErXwobaYiN019PkySvjV', 'TxGEqnHWrfWFTfGW9XjX', 'yoZ06aMxZJJ28mfd3POQ', 'VR6AewLTigWG4xSOukaG', '2EiwWnXFnvU5JabPnv8n'],
  neutral: ['21m00Tcm4TlvDq8ikWAM', 'TxGEqnHWrfWFTfGW9XjX', 'EXAVITQu4vr4xnSDxMaL'],
} as const

const rateCounters = new Map<string, { count: number; until: number }>()
let cachedAccountVoices: { at: number; ids: string[] } | undefined

function checkOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin
  if (!origin) return true
  const allowed = (process.env.ROOM_ALLOWED_ORIGINS ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  if (allowed.includes(origin)) return true
  const host = request.headers.host
  return Boolean(host && (origin === `https://${host}` || origin === `http://${host}`))
}

function clientIp(request: IncomingMessage): string {
  const forwarded = request.headers['x-forwarded-for']
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim()
  return request.socket?.remoteAddress || 'unknown'
}

function allowRateLimit(ip: string): boolean {
  const now = Date.now()
  const current = rateCounters.get(ip)
  const counter = current && current.until > now ? current : { count: 0, until: now + 10 * 60_000 }
  counter.count += 1
  rateCounters.set(ip, counter)
  if (rateCounters.size > 2000) {
    for (const [key, entry] of rateCounters) if (entry.until <= now) rateCounters.delete(key)
  }
  return counter.count <= 45
}

function resolveDefaultVoiceId(seatId?: string, requestedVoiceId?: string): string {
  if (requestedVoiceId) return requestedVoiceId
  const personaIndex = seatId
    ? ALL_PERSONAS.findIndex((persona) => seatId === persona.id || seatId === `agent-${persona.id}`)
    : -1
  if (personaIndex >= 0) {
    const persona = ALL_PERSONAS[personaIndex]
    const hint = persona.voice.browserHint === 'female' ? 'female' : persona.voice.browserHint === 'male' ? 'male' : 'neutral'
    const pool = PREMADE_BY_HINT[hint]
    return pool[personaIndex % pool.length]
  }
  return PREMADE_BY_HINT.female[0]
}

async function fetchAccountFallbackVoice(apiKey: string, baseUrl: string, seatId?: string): Promise<string | undefined> {
  if (cachedAccountVoices && Date.now() - cachedAccountVoices.at < 300_000 && cachedAccountVoices.ids.length) {
    const index = seatId ? Math.abs([...seatId].reduce((s, ch) => (s * 31 + ch.charCodeAt(0)) | 0, 0)) : 0
    return cachedAccountVoices.ids[index % cachedAccountVoices.ids.length]
  }
  const response = await fetch(`${baseUrl}/v2/voices?page_size=50`, {
    headers: { 'xi-api-key': apiKey },
    signal: AbortSignal.timeout(4_500),
  }).catch(() => null)
  if (!response?.ok) return undefined
  const data = await response.json().catch(() => null) as { voices?: Array<{ voice_id?: string }> } | null
  const ids = (data?.voices ?? [])
    .map((voice) => voice.voice_id ?? '')
    .filter((id) => /^[A-Za-z0-9_-]{8,128}$/.test(id))
  if (!ids.length) return undefined
  cachedAccountVoices = { at: Date.now(), ids }
  const index = seatId ? Math.abs([...seatId].reduce((s, ch) => (s * 31 + ch.charCodeAt(0)) | 0, 0)) : 0
  return ids[index % ids.length]
}

async function readBody(request: IncomingMessage & { body?: unknown }): Promise<unknown> {
  if (request.body !== undefined) return request.body
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > 16_384) throw new Error('BODY_TOO_LARGE')
    chunks.push(buf)
  }
  if (!chunks.length) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function synthesize(apiKey: string, baseUrl: string, voiceId: string, text: string) {
  return fetch(`${baseUrl}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_64`, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'content-type': 'application/json',
      accept: 'audio/mpeg',
    },
    body: JSON.stringify({
      text,
      model_id: 'eleven_flash_v2_5',
      voice_settings: { stability: 0.48, similarity_boost: 0.72 },
    }),
    signal: AbortSignal.timeout(10_000),
  })
}

export default async function ttsHandler(request: IncomingMessage & { body?: unknown }, response: ServerResponse) {
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim()
  const baseUrl = (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io').replace(/\/$/, '')
  response.setHeader('Cache-Control', 'no-store')

  if ((request.method || 'GET').toUpperCase() === 'GET') {
    response.statusCode = 200
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ available: Boolean(apiKey) }))
    return
  }

  if ((request.method || 'GET').toUpperCase() !== 'POST') {
    response.statusCode = 405
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ error: 'Method not allowed.' }))
    return
  }

  if (!checkOrigin(request)) {
    response.statusCode = 403
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ error: 'Origin not allowed.' }))
    return
  }

  if (!apiKey) {
    response.statusCode = 503
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ error: 'Character TTS is unavailable.' }))
    return
  }

  if (!allowRateLimit(clientIp(request))) {
    response.statusCode = 429
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ error: 'Too many voice synthesis requests.' }))
    return
  }

  let parsedBody: z.infer<typeof ttsRequestSchema>
  try {
    const raw = await readBody(request)
    const check = ttsRequestSchema.safeParse(raw)
    if (!check.success) {
      response.statusCode = 400
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ error: 'Invalid TTS request.' }))
      return
    }
    parsedBody = check.data
  } catch {
    response.statusCode = 400
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ error: 'Invalid JSON body.' }))
    return
  }

  try {
    const voiceId = resolveDefaultVoiceId(parsedBody.seatId, parsedBody.voiceId)
    let upstream = await synthesize(apiKey, baseUrl, voiceId, parsedBody.text)
    if (!upstream.ok && (upstream.status === 400 || upstream.status === 404)) {
      const fallbackVoiceId = await fetchAccountFallbackVoice(apiKey, baseUrl, parsedBody.seatId)
      if (fallbackVoiceId && fallbackVoiceId !== voiceId) {
        upstream = await synthesize(apiKey, baseUrl, fallbackVoiceId, parsedBody.text)
      }
    }
    if (!upstream.ok) {
      response.statusCode = 502
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ error: `ElevenLabs TTS failed with HTTP ${upstream.status}.` }))
      return
    }
    const audio = Buffer.from(await upstream.arrayBuffer())
    response.statusCode = 200
    response.setHeader('Content-Type', upstream.headers.get('content-type') || 'audio/mpeg')
    response.end(audio)
  } catch {
    response.statusCode = 502
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ error: 'Character voice synthesis timed out.' }))
  }
}
