import { describe, expect, it } from 'vitest'
import { buildPersonalityDeck } from './personalities'
import {
  agentTemperature,
  buildAgentModelDeck,
  llmProvider,
  modelForAgentRoute,
  modelForStableAgentSeat,
} from './agentRouting'

const BALANCED_CATALOG = [
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gpt-4.1-mini',
  'claude-haiku-4-5',
  'qwen35-397b-a17b',
  'claude-opus-4-7',
]

describe('automatic Agent reasoning-model routing', () => {
  it('reproduces a provider-diverse five-seat deck from the same seed', () => {
    const first = buildAgentModelDeck(BALANCED_CATALOG, 5, 117)
    const second = buildAgentModelDeck([...BALANCED_CATALOG].reverse(), 5, 117)

    expect(first).toEqual(second)
    expect(new Set(first).size).toBeGreaterThanOrEqual(4)
    expect(new Set(first.map(llmProvider)).size).toBeGreaterThanOrEqual(4)
  })

  it('rotates seat assignments with the seed without routing from a secret role', () => {
    expect(buildAgentModelDeck(BALANCED_CATALOG, 5, 117))
      .not.toEqual(buildAgentModelDeck(BALANCED_CATALOG, 5, 118))
  })

  it('prefers live-turn models and leaves a deep model out when a fast mix exists', () => {
    expect(buildAgentModelDeck(BALANCED_CATALOG, 5, 812)).not.toContain('claude-opus-4-7')
  })

  it('cycles a short workspace catalog so every seat still has a route', () => {
    expect(buildAgentModelDeck(['gemini-2.5-flash', 'gpt-4.1-mini'], 5, 22)).toHaveLength(5)
    expect(new Set(buildAgentModelDeck(['gemini-2.5-flash', 'gpt-4.1-mini'], 5, 22)))
      .toEqual(new Set(['gemini-2.5-flash', 'gpt-4.1-mini']))
  })

  it('selects the same seat from the complete deck', () => {
    const route = { gameSeed: 401, seatIndex: 3, seatCount: 5 }
    expect(modelForAgentRoute(BALANCED_CATALOG, route))
      .toBe(buildAgentModelDeck(BALANCED_CATALOG, 5, 401)[3])
  })

  it('keeps a stable seat route when callers reorder the seat array', () => {
    const route = { gameSeed: 401, seatId: 'june', seatIds: ['mara', 'theo', 'june', 'elias', 'rook'] }
    expect(modelForStableAgentSeat(BALANCED_CATALOG, route)).toBe(
      modelForStableAgentSeat(BALANCED_CATALOG, { ...route, seatIds: [...route.seatIds].reverse() }),
    )
  })

  it('derives bounded, personality-specific temperatures', () => {
    const profiles = buildPersonalityDeck(18, 91)
    const temperatures = profiles.map(agentTemperature)
    expect(Math.min(...temperatures)).toBeGreaterThanOrEqual(0.38)
    expect(Math.max(...temperatures)).toBeLessThanOrEqual(0.85)
    expect(new Set(temperatures).size).toBeGreaterThan(4)
  })
})
