import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import roomProxy from './roomProxy.js'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })
function reply() {
  return { writeHead: vi.fn(), end: vi.fn(), setHeader: vi.fn(), statusCode: 0 } as unknown as ServerResponse
}
describe('Vercel same-origin room boundary', () => {
  it('passes guest cookies and origin and preserves secure cookie issuance', async () => {
    vi.stubEnv('ROOM_SERVICE_URL', 'https://rooms.example.test')
    const fetcher = vi.fn().mockResolvedValue(new Response('{"ok":true}', { headers: { 'set-cookie': 'mafia_guest=opaque; HttpOnly; Secure; SameSite=Lax' } }))
    vi.stubGlobal('fetch', fetcher)
    const response = reply()
    await roomProxy({ url: '/api/rooms', method: 'POST', headers: { cookie: 'mafia_guest=opaque', origin: 'https://mafia.example.test' }, body: { name: 'Alice' } } as unknown as IncomingMessage, response)
    const [url, options] = fetcher.mock.calls[0]
    expect(url.toString()).toBe('https://rooms.example.test/api/rooms')
    expect(options.headers).toMatchObject({ Cookie: 'mafia_guest=opaque', Origin: 'https://mafia.example.test', 'X-Forwarded-Proto': 'https' })
    expect(response.setHeader).toHaveBeenCalledWith('Set-Cookie', [expect.stringContaining('HttpOnly; Secure')])
    expect(options.redirect).toBe('error')
  })
  it('never forwards arbitrary paths or accepts an insecure service', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
    vi.stubEnv('ROOM_SERVICE_URL', 'https://rooms.example.test')
    const blocked = reply()
    await roomProxy({ url: '/api/elevenlabs/agent-turn', headers: {} } as IncomingMessage, blocked)
    expect(blocked.writeHead).toHaveBeenCalledWith(404)
    vi.stubEnv('ROOM_SERVICE_URL', 'http://rooms.example.test')
    await roomProxy({ url: '/api/rooms', headers: {} } as IncomingMessage, reply())
    expect(fetcher).not.toHaveBeenCalled()
  })
})
