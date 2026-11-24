import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { hmacSha256Hex } from './sha256'

describe('pure-TS HMAC-SHA256', () => {
  it.each([
    ['', ''],
    ['secret', 'deal:seat-0'],
    ['short-key', 'The quick brown fox jumps over the lazy dog'],
    ['k'.repeat(80), 'unicode-émoji-🎭-message'],
    ['private-test-seed-0123456789abcdef0123456789abcdef', 'night:1:agent-mara'],
  ])('matches node:crypto createHmac for key=%j', (key, message) => {
    const expected = createHmac('sha256', key).update(message).digest('hex')
    expect(hmacSha256Hex(key, message)).toBe(expected)
  })
})
