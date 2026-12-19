/**
 * Deterministic repetition and cliché guard for public bot speech.
 * Enforces R1 (0 exact duplicates within a game), R2 (0 shared 8+ word runs),
 * and blocks legacy robotic stock templates.
 */

export interface RepetitionCheck {
  ok: boolean
  kind?: 'exact' | 'near-duplicate' | 'cliche'
  matchedPhrase?: string
}

const BANNED_CLICHES: readonly RegExp[] = [
  /\bmy position is provisional\b/i,
  /\bwhich part of my account should we test\b/i,
  /\bnot (?:merely )?because an accusation (?:gets|is) repeated\b/i,
]

export function normalizeForOverlap(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[“”"]/g, ' ')
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizedWords(text: string): string[] {
  const norm = normalizeForOverlap(text)
  return norm ? norm.split(' ') : []
}

export function wordShingles(words: readonly string[], size = 8): string[] {
  if (words.length < size) return []
  const result: string[] = []
  for (let i = 0; i <= words.length - size; i += 1) {
    result.push(words.slice(i, i + size).join(' '))
  }
  return result
}

export function checkRepetition(
  candidate: string,
  priorLines: readonly string[],
  nGramSize = 8,
): RepetitionCheck {
  const trimmed = candidate.trim()
  if (!trimmed) return { ok: true }

  for (const pattern of BANNED_CLICHES) {
    const match = trimmed.match(pattern)
    if (match) return { ok: false, kind: 'cliche', matchedPhrase: match[0] }
  }

  const candidateNorm = normalizeForOverlap(trimmed)
  if (!candidateNorm) return { ok: true }

  const priorShingles = new Set<string>()
  for (const prior of priorLines) {
    const priorNorm = normalizeForOverlap(prior)
    if (!priorNorm) continue
    if (priorNorm === candidateNorm) {
      return { ok: false, kind: 'exact', matchedPhrase: trimmed }
    }
    const pWords = priorNorm.split(' ')
    for (const gram of wordShingles(pWords, nGramSize)) priorShingles.add(gram)
  }

  const cWords = candidateNorm.split(' ')
  for (const gram of wordShingles(cWords, nGramSize)) {
    if (priorShingles.has(gram)) {
      return { ok: false, kind: 'near-duplicate', matchedPhrase: gram }
    }
  }

  return { ok: true }
}

/** Deterministic string hash for spreading fallback phrasing across games/seats/rounds. */
export function stableHash(value: string): number {
  let hash = 2166136261
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash
}
