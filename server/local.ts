import express from 'express'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import app from './app.js'
import { closeGameRuntime, prepareGameRuntime, roomService, voiceBridge } from './gameRuntime.js'

const port = Number(process.env.PORT || 8787)
const currentDir = dirname(fileURLToPath(import.meta.url))
const distDir = join(currentDir, '..', 'dist')

if (existsSync(distDir)) {
  app.use(express.static(distDir, { index: false }))
  app.use((request, response, next) => {
    if (request.method !== 'GET' || request.path.startsWith('/api/')) return next()
    response.set('Cache-Control', 'no-cache').sendFile(join(distDir, 'index.html'))
  })
}

if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for durable production rooms.')
const server = createServer(app)
// Fail startup if durable state cannot be initialized; never serve an ephemeral production room.
await roomService.store.purgeExpired(Date.now())
await roomService.store.list(Date.now())
await prepareGameRuntime()
roomService.attachWebSockets(server)
voiceBridge.attach(server)
roomService.start()
server.listen(port, process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(`Mafia API listening on http://127.0.0.1:${port}`)
})
let closing = false
const shutdown = async () => {
  if (closing) return
  closing = true
  // Stop admission first and bound cleanup even when a provider or socket stalls.
  const deadline = setTimeout(() => {
    console.error('Mafia shutdown exceeded its 20-second grace period.')
    server.closeAllConnections()
    process.exit(1)
  }, 20_000)
  deadline.unref()
  const drained = new Promise<void>((resolve) => server.close(() => resolve()))
  try {
    await closeGameRuntime()
    await drained
    clearTimeout(deadline)
    process.exit(0)
  } catch (error) {
    console.error('Mafia shutdown failed', error instanceof Error ? error.message : 'Unknown error')
    process.exit(1)
  }
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
