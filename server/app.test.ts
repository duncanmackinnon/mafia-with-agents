import { describe, expect, it } from 'vitest'
import app from './app'
import vercelHandler from '../api/[...path]'

describe('Vercel API entry point', () => {
  it('exports the Express app without starting a local listener', () => {
    expect(typeof app).toBe('function')
    expect(vercelHandler).toBe(app)
  })
})
