import type { PersonalityProfile } from './types.js'

export type LlmProvider = 'anthropic' | 'elevenlabs' | 'google' | 'openai' | 'other'

function hashText(value: string) {
  let hash = 2166136261
  for (const character of value) {
    hash ^= character.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function seededRank(seed: number, value: string) {
  let mixed = (seed ^ hashText(value)) >>> 0
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b) >>> 0
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b) >>> 0
  return (mixed ^ (mixed >>> 16)) >>> 0
}

export function llmProvider(modelId: string): LlmProvider {
  const model = modelId.toLowerCase()
  if (model.includes('claude') || model.includes('anthropic')) return 'anthropic'
  if (model.includes('gemini') || model.includes('google')) return 'google'
  if (model.includes('qwen') || model.includes('elevenlabs')) return 'elevenlabs'
  if (model.includes('gpt') || model.includes('openai') || /^o[134](?:\b|-)/.test(model)) return 'openai'
  return 'other'
}

/** Lower values favor models that are usually suitable for a live voice turn. */
function latencyRank(modelId: string) {
  const model = modelId.toLowerCase()
  if (/flash[-_ ]?lite|nano/.test(model)) return 0
  if (/flash|haiku|mini|qwen|turbo/.test(model)) return 1
  if (/sonnet|4o|4\.1/.test(model)) return 2
  if (/opus|\bpro\b|max|deep|reasoning/.test(model)) return 4
  return 3
}

function uniqueModels(modelIds: readonly string[]) {
  return [...new Set(modelIds.map((model) => model.trim()).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right))
}

/**
 * Creates a reproducible, provider-diverse model deck for the NPC seats.
 * Deep/slow models are left out when at least two providers offer a live-turn
 * candidate. A short catalog is cycled instead of silently losing seats.
 */
export function buildAgentModelDeck(
  modelIds: readonly string[],
  seatCount: number,
  seed: number,
): string[] {
  const count = Math.max(0, Math.floor(seatCount))
  if (!count) return []

  const unique = uniqueModels(modelIds)
  if (!unique.length) return []

  const liveCandidates = unique.filter((model) => latencyRank(model) <= 2)
  const liveProviders = new Set(liveCandidates.map(llmProvider))
  const candidates = liveProviders.size >= 2 ? liveCandidates : unique

  const groups = new Map<LlmProvider, string[]>()
  for (const model of candidates) {
    const provider = llmProvider(model)
    groups.set(provider, [...(groups.get(provider) ?? []), model])
  }

  const orderedGroups = [...groups.entries()]
    .map(([provider, models]) => ({
      provider,
      models: [...models].sort((left, right) =>
        latencyRank(left) - latencyRank(right)
        || seededRank(seed + 2003, left) - seededRank(seed + 2003, right)
        || left.localeCompare(right)),
    }))
    .sort((left, right) =>
      latencyRank(left.models[0]) - latencyRank(right.models[0])
      || seededRank(seed + 3001, left.provider) - seededRank(seed + 3001, right.provider)
      || left.provider.localeCompare(right.provider))

  const providerPicks = orderedGroups.map((group) => group.models[0])
  const picked = new Set(providerPicks)
  const remaining = candidates
    .filter((model) => !picked.has(model))
    .sort((left, right) =>
      latencyRank(left) - latencyRank(right)
      || seededRank(seed + 4001, left) - seededRank(seed + 4001, right)
      || left.localeCompare(right))
  const ordered = [...providerPicks, ...remaining]

  return Array.from({ length: count }, (_, index) => ordered[index % ordered.length])
}

export function modelForAgentRoute(
  modelIds: readonly string[],
  route: { gameSeed: number; seatIndex: number; seatCount: number },
) {
  const deck = buildAgentModelDeck(modelIds, route.seatCount, route.gameSeed)
  return deck[route.seatIndex]
}

export function modelForStableAgentSeat(
  modelIds: readonly string[],
  route: { gameSeed: number; seatId: string; seatIds: readonly string[] },
) {
  const stableSeatIds = [...route.seatIds].sort((left, right) => left.localeCompare(right))
  const seatIndex = stableSeatIds.indexOf(route.seatId)
  if (seatIndex < 0) return undefined
  return modelForAgentRoute(modelIds, {
    gameSeed: route.gameSeed,
    seatIndex,
    seatCount: stableSeatIds.length,
  })
}

/** Personality-aware generation variance, intentionally independent of role. */
export function agentTemperature(personality: PersonalityProfile) {
  const traits = personality.traits
  const raw = 0.5
    + traits.riskTolerance * 0.0017
    + traits.volatility * 0.0015
    + traits.influenceSeeking * 0.0005
    - traits.evidenceFocus * 0.0011
  const clamped = Math.max(0.38, Math.min(0.85, raw))
  return Math.round(clamped * 100) / 100
}
