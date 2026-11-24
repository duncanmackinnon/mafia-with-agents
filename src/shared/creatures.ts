/** Public cosmetic identity only. Creature features never depend on a hidden game role. */
export interface CreatureGenome {
  species: number
  color: number
  eyes: number
  accessory: number
  variant: number
}

export const CREATURE_SPECIES = ['Blob', 'Sprout', 'Imp', 'Moth', 'Axolotl', 'Rabbit'] as const
export const CREATURE_COLORS = [
  { name: 'Pistachio', body: '#acd09b', accent: '#edbb79' },
  { name: 'Peach', body: '#efa88e', accent: '#90c7bd' },
  { name: 'Lilac', body: '#bba8e0', accent: '#efda92' },
  { name: 'Lagoon', body: '#7fbfbd', accent: '#f0aaa3' },
  { name: 'Butter', body: '#edd589', accent: '#d78b73' },
  { name: 'Rose', body: '#d89db5', accent: '#a8ceaa' },
  { name: 'Periwinkle', body: '#9cafe0', accent: '#efb992' },
  { name: 'Cocoa', body: '#bda08c', accent: '#d8d78e' },
] as const
export const CREATURE_EYES = ['Curious', 'Sleepy', 'Cheeky', 'Starry'] as const
export const CREATURE_ACCESSORIES = ['None', 'Headphones', 'Flower', 'Party crown', 'Scarf'] as const

function bounded(value: unknown, count: number): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0
  return ((numeric % count) + count) % count
}

export function normalizeCreature(genome: Partial<CreatureGenome>): CreatureGenome {
  return {
    species: bounded(genome.species, CREATURE_SPECIES.length),
    color: bounded(genome.color, CREATURE_COLORS.length),
    eyes: bounded(genome.eyes, CREATURE_EYES.length),
    accessory: bounded(genome.accessory, CREATURE_ACCESSORIES.length),
    variant: bounded(genome.variant, 256),
  }
}

/** A ten-character avatar ID that fits the existing public room contract. */
export function encodeCreature(genome: CreatureGenome): string {
  const value = normalizeCreature(genome)
  return `cr1-${value.species.toString(36)}${value.color.toString(36)}${value.eyes.toString(36)}${value.accessory.toString(36)}${value.variant.toString(36).padStart(2, '0')}`
}

export function decodeCreature(seed: string): CreatureGenome {
  const encoded = /^cr1-([0-9a-z])([0-9a-z])([0-9a-z])([0-9a-z])([0-9a-z]{2})$/i.exec(seed)
  if (encoded) return normalizeCreature({
    species: parseInt(encoded[1], 36), color: parseInt(encoded[2], 36), eyes: parseInt(encoded[3], 36),
    accessory: parseInt(encoded[4], 36), variant: parseInt(encoded[5], 36),
  })
  let state = 2166136261
  for (const letter of seed) { state ^= letter.codePointAt(0) ?? 0; state = Math.imul(state, 16777619) >>> 0 }
  const next = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0 }
  return normalizeCreature({ species: next(), color: next(), eyes: next(), accessory: next(), variant: next() })
}

export function randomCreature(): CreatureGenome {
  const values = new Uint32Array(5)
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(values)
  else for (let index = 0; index < values.length; index++) values[index] = Math.floor(Math.random() * 0x1_0000_0000)
  return normalizeCreature({ species: values[0], color: values[1], eyes: values[2], accessory: values[3], variant: values[4] })
}
