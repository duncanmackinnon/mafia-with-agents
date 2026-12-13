import { describe, expect, it, vi } from 'vitest'
import { addSpeech, makeObservation } from '../../evals/tacticalCases.js'
import { buildDeterministicSpeech, deterministicDecision, validateDecision } from './policy.js'
import { updateSeatMemory } from './memory.js'
import { AgentRuntime } from './runtime.js'
import { GameBudget, localCostLedger } from './budget.js'

function scene() {
  const observation = makeObservation()
  observation.phase = 'discussion'; observation.phaseId = 'discussion-2'
  observation.legalActions = [{ type: 'speak', targetIds: [] }, { type: 'pass', targetIds: [] }]
  return observation
}
describe('purposeful discussion', () => {
  it('does not fill silence with a repeated generic opening', () => {
    const observation = scene()
    const first = deterministicDecision(observation)
    expect(first.action.type).toBe('speak')
    addSpeech(observation, 0, first.speechIntent!.text)
    addSpeech(observation, 1, 'I want a testable case. Which statement should we examine first?')
    const next = deterministicDecision(observation)
    expect(next.action.type).toBe('pass')
    expect(validateDecision(observation, next)).toBe(true)
  })
  it('returns to an actual human challenge after yielding', () => {
    const observation = scene()
    addSpeech(observation, 0, deterministicDecision(observation).speechIntent!.text)
    addSpeech(observation, 2, `${observation.players[0].name} is Mafia because their account contradicts the vote.`)
    const next = deterministicDecision(observation)
    expect(next.action.type).toBe('speak')
    expect(next.speechIntent?.text).toContain('accusation does not establish my role')
    expect(next.speechIntent?.evidenceIds).toEqual(['e-2'])
  })
  it('coalesces meaningful private planning and protects upcoming voice before optional reasoning', async () => {
    const observation = scene()
    addSpeech(observation, 2, `I suspect ${observation.players[3].name} is Mafia because their claims conflict.`)
    const budget = new GameBudget()
    const generate = vi.fn(async () => {
      expect(budget.snapshot().reservations.some((entry) => entry.purpose === 'voice' && entry.status === 'pending')).toBe(true)
      return { status: 'completed' as const, text: JSON.stringify({ action: 'speak', targetId: null, statement: 'Which two claims conflict? Give us the exact disagreement before we build a case.', claimKind: 'question', evidenceIds: ['e-1'], beliefs: [], reason: 'Test the asserted contradiction.' }), usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: 0 } }
    })
    const runtime = new AgentRuntime({ provider: { generate }, costLedger: localCostLedger(budget), upcomingVoiceMicros: 35_000 })
    expect((await runtime.decide(observation)).source).toBe('model')
    observation.observationVersion++
    addSpeech(observation, 1, 'Interesting.')
    await runtime.decide(observation)
    expect(generate).toHaveBeenCalledTimes(1)
    expect(budget.snapshot().reservations.find((entry) => entry.purpose === 'voice')?.status).toBe('released')
    expect(budget.snapshot().reservations.find((entry) => entry.purpose === 'routine')?.status).toBe('settled')
  })
  it('lets a model choose a Villager cover story on the opening and speaks it with one planning call', async () => {
    const observation = scene()
    const line = `I’m the Doctor. I protected ${observation.players[1].name} last night.`
    const generate = vi.fn(async () => ({ status: 'completed' as const,
      text: JSON.stringify({ action: 'speak', targetId: observation.players[1].id, statement: line, claimKind: 'deliberate-bluff', evidenceIds: [], beliefs: [], reason: 'Draw attention from the real Doctor.' }),
      usage: { inputTokens: 100, outputTokens: 40, cachedInputTokens: 0 } }))
    const runtime = new AgentRuntime({ provider: { generate } })
    const decision = await runtime.decide(observation)
    expect(decision.source).toBe('model')
    expect((await runtime.speak(observation, decision)).intent.text).toBe(line)
    expect(generate).toHaveBeenCalledTimes(1)
  })
  it('does not repeat an opener another seat already used this round', () => {
    const observation = scene()
    const first = buildDeterministicSpeech(observation, updateSeatMemory(observation))
    addSpeech(observation, 3, first.text)
    const second = buildDeterministicSpeech(observation, updateSeatMemory(observation))
    expect(second.text).not.toBe(first.text)
    expect(validateDecision(observation, deterministicDecision(observation))).toBe(true)
  })
  it('opens day discussion by naming the player who died overnight', () => {
    const observation = scene()
    const victim = observation.players[4]
    victim.alive = false
    observation.publicEvents.push({ id: 'death-2', sequence: 1, round: observation.round, phase: 'night', speaker: 'Moderator',
      text: `${victim.name} did not survive the night. Their role was villager.`, kind: 'system', createdAt: 1 })
    const decision = deterministicDecision(observation)
    expect(decision.action.type).toBe('speak')
    expect(decision.speechIntent?.text).toContain(`We lost ${victim.name} last night.`)
    expect(validateDecision(observation, decision)).toBe(true)
    addSpeech(observation, 1, decision.speechIntent!.text)
    observation.seatId = observation.players[3].id
    expect(buildDeterministicSpeech(observation, updateSeatMemory(observation)).text).not.toContain('We lost')
  })
})
