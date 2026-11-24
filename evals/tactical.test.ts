import { describe, expect, it } from 'vitest'
import { deterministicDecision } from '../server/agents/policy.js'
import { updateSeatMemory } from '../server/agents/memory.js'
import { heldoutTacticalCases, tacticalFailures } from './tacticalCases.js'

describe('held-out tactical positions', () => {
  const cases = heldoutTacticalCases()
  it('contains 200 cases, 50 per role and 40 independent tactical families', () => {
    expect(cases).toHaveLength(200)
    for (const role of ['villager', 'sheriff', 'doctor', 'mafia']) expect(cases.filter((test) => test.role === role)).toHaveLength(50)
    expect(new Set(cases.map((test) => `${test.role}:${test.tactic}`)).size).toBe(40)
  })
  for (const test of cases) it(`${test.id}: ${test.tactic}`, () => {
    const previous = test.previousObservation ? updateSeatMemory(test.previousObservation) : undefined
    const memory = updateSeatMemory(test.observation, previous)
    const decision = deterministicDecision(test.observation, memory)
    expect(tacticalFailures(test, decision), JSON.stringify(decision)).toEqual([])
    expect(memory.worlds.reduce((sum, world) => sum + world.weight, 0)).toBeCloseTo(1)
    expect(memory.beliefs.every((belief) => belief.mafiaProbability >= 0 && belief.mafiaProbability <= 1 + 1e-12)).toBe(true)
  })
})
