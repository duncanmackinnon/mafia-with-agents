import { describe, expect, it } from 'vitest'
import { CREATURE_ACCESSORIES, CREATURE_COLORS, CREATURE_EYES, CREATURE_SPECIES, decodeCreature, encodeCreature, normalizeCreature, randomCreature } from './creatures'

describe('public creature identities', () => {
  it('round trips every selectable feature with a compact room-safe avatar ID', () => {
    for (let species = 0; species < CREATURE_SPECIES.length; species++) {
      for (let color = 0; color < CREATURE_COLORS.length; color++) {
        for (let eyes = 0; eyes < CREATURE_EYES.length; eyes++) {
          for (let accessory = 0; accessory < CREATURE_ACCESSORIES.length; accessory++) {
            const genome = { species, color, eyes, accessory, variant: 255 }
            const id = encodeCreature(genome)
            expect(id).toMatch(/^cr1-[a-zA-Z0-9_-]{6}$/)
            expect(id.length).toBeLessThanOrEqual(64)
            expect(decodeCreature(id)).toEqual(genome)
          }
        }
      }
    }
  })

  it('gives old human and agent IDs stable, varied creature appearances', () => {
    const seeds = ['mara', 'theo', 'june', 'elias', 'rook', 'cora', 'bot_publicroom_mara']
    const values = seeds.map((seed) => encodeCreature(decodeCreature(seed)))
    expect(new Set(values).size).toBe(seeds.length)
    expect(seeds.map((seed) => encodeCreature(decodeCreature(seed)))).toEqual(values)
  })

  it('bounds malformed or future cosmetic values without throwing', () => {
    expect(normalizeCreature({ species: -1, color: 100, eyes: NaN, accessory: Infinity, variant: -1 })).toEqual({ species: 5, color: 4, eyes: 0, accessory: 0, variant: 255 })
    const future = decodeCreature('cr1-zzzzzz')
    expect(future).toEqual(normalizeCreature(future))
    expect(encodeCreature(future).length).toBe(10)
  })

  it('produces randomized valid genomes across independent choices', () => {
    const values = Array.from({ length: 30 }, randomCreature)
    for (const value of values) expect(decodeCreature(encodeCreature(value))).toEqual(value)
    expect(new Set(values.map(encodeCreature)).size).toBeGreaterThan(1)
  })
})
