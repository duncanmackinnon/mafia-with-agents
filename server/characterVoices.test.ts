import { describe, expect, it, vi } from 'vitest'
import { ALL_PERSONAS } from '../src/domain/roster.js'
import { createCharacterVoices } from './characterVoices.js'

const ids = Array.from({ length: 11 }, (_, index) => `voice_available_${index.toString().padStart(2, '0')}`)
describe('server-owned character voices', () => {
  it('coalesces catalog work and assigns eleven distinct role-neutral voices', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ voices: ids.map((voice_id) => ({ voice_id })) })))
    const voices = createCharacterVoices({ apiKey: 'test-only', pinnedIds: '', fetch: fetcher })
    const assigned = await Promise.all(ALL_PERSONAS.map((persona) => voices.forSeat(`agent-${persona.id}`)))
    expect(new Set(assigned).size).toBe(11)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(await voices.forSeat(`agent-${ALL_PERSONAS[0].id}`)).toBe(assigned[0])
  })
  it('rejects an unavailable pinned voice instead of silently assigning one voice to everyone', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ voices: ids.slice(1).map((voice_id) => ({ voice_id })) })))
    const voices = createCharacterVoices({ apiKey: 'test-only', pinnedIds: ids.join(','), fetch: fetcher })
    await expect(voices.prepare()).rejects.toThrow('eleven distinct')
  })
})
