import express from 'express'
import { createReadStream, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import app from './app.js'

const port = Number(process.env.PORT || 8787)
const currentDir = dirname(fileURLToPath(import.meta.url))
const distDir = join(currentDir, '..', 'dist')

if (existsSync(distDir)) {
  app.use(express.static(distDir, { index: false }))
  app.use((request, response, next) => {
    if (request.method !== 'GET' || request.path.startsWith('/api/')) return next()
    response.type('html')
    createReadStream(join(distDir, 'index.html')).pipe(response)
  })
}

app.listen(port, '127.0.0.1', () => {
  console.log(`Mafia API listening on http://127.0.0.1:${port}`)
})
