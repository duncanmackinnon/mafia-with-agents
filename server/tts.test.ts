import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ttsHandler from './tts.js'

function mockResponse() {
  const headers = new Map<string, string>()
  let body: Buffer | string | undefined
  const res = {
    statusCode: 200,
    setHeader: vi.fn((k: string, v: string) => headers.set(k.toLowerCase(), v)),
    end: vi.fn((chunk?: Buffer | string) => { body = chunk }),
    get body() { return body },
    get headers() { return headers },
  }
  return res as unknown as ServerResponse & { body: Buffer | string | undefined; headers: Map<string, string> }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('character TTS endpoint', () => {
  it('reports availability on GET without exposing secrets', async () => {
    vi.stubEnv('ELEVENLABS_API_KEY', '')
    const res1 = mockResponse()
    await ttsHandler({ method: 'GET', headers: {} } as IncomingMessage, res1)
    expect(res1.statusCode).toBe(200)
    expect(JSON.parse(String(res1.body))).toEqual({ available: false })

    vi.stubEnv('ELEVENLABS_API_KEY', 'xi-test-key')
    const res2 = mockResponse()
    await ttsHandler({ method: 'GET', headers: {} } as IncomingMessage, res2)
    expect(res2.statusCode).toBe(200)
    expect(JSON.parse(String(res2.body))).toEqual({ available: true })
  })

  it('rejects cross-origin POST requests and synthesizes audio for same-origin requests', async () => {
    vi.stubEnv('ELEVENLABS_API_KEY', 'xi-test-key')
    const blocked = mockResponse()
    await ttsHandler(
      { method: 'POST', headers: { origin: 'https://evil.test', host: 'mafia.test' }, socket: { remoteAddress: '10.0.0.1' }, body: { text: 'Hello' } } as unknown as IncomingMessage,
      blocked,
    )
    expect(blocked.statusCode).toBe(403)

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'audio/mpeg' } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const okRes = mockResponse()
    await ttsHandler(
      { method: 'POST', headers: { origin: 'https://mafia.test', host: 'mafia.test' }, socket: { remoteAddress: '10.0.0.2' }, body: { text: 'Mara suspects Theo.', seatId: 'agent-mara' } } as unknown as IncomingMessage,
      okRes,
    )
    expect(okRes.statusCode).toBe(200)
    expect(okRes.headers.get('content-type')).toBe('audio/mpeg')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
