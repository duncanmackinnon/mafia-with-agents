import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import app from './app.js'
import vercelHandler from '../api/health.js'

describe('Vercel API entry point', () => {
  it('exports the Express app without starting a local listener', () => {
    expect(typeof app).toBe('function')
    expect(vercelHandler).toBe(app)
  })

  it('uses Node ESM-compatible extensions throughout the runtime import chain', () => {
    const runtimeFiles = [
      'api/health.ts',
      'api/elevenlabs/agent-turn.ts',
      'api/elevenlabs/guide-speech.ts',
      'api/elevenlabs/models.ts',
      'api/elevenlabs/perform-turn.ts',
      'api/elevenlabs/transcribe.ts',
      'api/elevenlabs/voices.ts',
      'server/app.ts',
      'server/agentAudio.ts',
      'server/local.ts',
      'server/elevenlabsAgentProtocol.ts',
      'server/elevenlabsPerformerProtocol.ts',
      'server/guideSpeech.ts',
      'src/domain/agentRouting.ts',
    ]

    for (const file of runtimeFiles) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8')
      const relativeImports = [...source.matchAll(/from\s+['"](\.\.?\/[^'"]+)['"]/g)]
      for (const [, specifier] of relativeImports) {
        expect(specifier, `${file} has a native ESM import without a file extension`)
          .toMatch(/\.(?:js|json)$/)
      }
    }
  })
})
