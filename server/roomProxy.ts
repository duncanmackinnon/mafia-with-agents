import type { IncomingMessage, ServerResponse } from 'node:http'

/** Vercel's HTTP boundary; the durable coordinator and its WebSocket stay on Render. */
export default async function roomProxy(request: IncomingMessage & { body?: unknown }, response: ServerResponse) {
  const configured = process.env.ROOM_SERVICE_URL
  if (!configured) {
    response.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    response.end(JSON.stringify({ error: 'The game server has not been connected yet.', code: 'COORDINATOR_UNCONFIGURED' })); return
  }
  try {
    const service = new URL(configured)
    if (service.protocol !== 'https:' || service.username || service.password) throw new Error('ROOM_SERVICE_URL must be an HTTPS origin.')
    const path = new URL(request.url || '/', 'http://internal')
    if (!(path.pathname === '/api/rooms' || path.pathname.startsWith('/api/rooms/') || path.pathname === '/api/config')) {
      response.writeHead(404); response.end(); return
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' }
    if (request.headers.cookie) headers.Cookie = request.headers.cookie
    if (request.headers.origin) headers.Origin = request.headers.origin
    const method = request.method || 'GET'
    const upstream = await fetch(new URL(path.pathname + path.search, service.origin), {
      method, headers, body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(request.body || {}),
      signal: AbortSignal.timeout(15_000), redirect: 'error',
    })
    response.statusCode = upstream.status
    response.setHeader('Content-Type', 'application/json')
    response.setHeader('Cache-Control', 'no-store')
    const cookies = upstream.headers.getSetCookie()
    if (cookies.length) response.setHeader('Set-Cookie', cookies)
    response.end(await upstream.text())
  } catch {
    response.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    response.end(JSON.stringify({ error: 'The game server is temporarily unavailable. Your seat is reserved while you reconnect.' }))
  }
}
