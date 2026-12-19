import { describe, expect, it } from 'vitest'
import { addSpeech, makeObservation } from '../../evals/tacticalCases.js'
import { buildFactLedger } from './ledger.js'
import { updateSeatMemory } from './memory.js'
import { deterministicDecision } from './policy.js'
import { buildDecisionInput } from './prompts.js'

describe('Milestone 2: Fact Ledger, LYLO/abstain math, and ballot-on-flip beliefs', () => {
  it('computes exact Fact Ledger parity, flipVoterLinks, LYLO, and mistakes remaining (M1)', () => {
    const obs = makeObservation('villager', 0, 6)
    obs.round = 2
    obs.phase = 'discussion'
    const [self, p1, p2, p3, p4, p5] = obs.players
    obs.publicEvents.push(
      { id: 'e-1', sequence: 1, round: 1, phase: 'dawn', speaker: 'Moderator', text: 'Dawn arrives. Nobody died last night.', kind: 'system', createdAt: 1 },
      {
        id: 'e-2', sequence: 2, round: 1, phase: 'vote', speaker: 'Moderator',
        text: `Votes: ${p1.name} voted for ${p4.name}; ${p2.name} voted for ${p4.name}; ${p3.name} abstained; ${self.name} voted for ${p2.name}; ${p4.name} voted for ${p2.name}; ${p5.name} voted for ${p1.name}.`,
        kind: 'system', createdAt: 2,
        revealedBallots: [
          { voterId: p1.id, targetId: p4.id },
          { voterId: p2.id, targetId: p4.id },
          { voterId: p3.id, targetId: null },
          { voterId: self.id, targetId: p2.id },
          { voterId: p4.id, targetId: p2.id },
          { voterId: p5.id, targetId: p1.id },
        ],
      },
      { id: 'e-3', sequence: 3, round: 2, phase: 'night', speaker: 'Moderator', text: `${p4.name} did not survive the night. Their role was villager.`, kind: 'system', createdAt: 3 },
    )
    p4.alive = false
    p4.revealedRole = 'villager'

    const ledger = buildFactLedger(obs)
    expect(ledger.living).toHaveLength(5)
    expect(ledger.dead).toHaveLength(1)
    expect(ledger.dead[0]).toMatchObject({ id: p4.id, cause: 'night-kill', revealedRole: 'villager', round: 2 })
    expect(ledger.counts).toMatchObject({ livingCount: 5, remainingMafia: 2, livingTown: 3, isLylo: true, mistakesTownCanAfford: 0 })
    expect(ledger.flipVoterLinks).toHaveLength(1)
    expect(ledger.flipVoterLinks[0].votedForVictim.map((v) => v.voterId)).toEqual([p1.id, p2.id])
  })

  it('raises town suspicion with stated reasons for voters of a flipped villager while respecting Sheriff clears (M4)', () => {
    const obs = makeObservation('sheriff', 0, 6)
    obs.round = 2
    obs.phase = 'discussion'
    const [self, p1, p2, p3, p4, p5] = obs.players
    obs.ownKnowledge.investigations[p1.id] = 'not-mafia'
    obs.publicEvents.push(
      {
        id: 'e-1', sequence: 1, round: 1, phase: 'vote', speaker: 'Moderator',
        text: 'Votes revealed.', kind: 'system', createdAt: 1,
        revealedBallots: [
          { voterId: p1.id, targetId: p4.id },
          { voterId: p2.id, targetId: p4.id },
          { voterId: p3.id, targetId: p5.id },
          { voterId: self.id, targetId: null },
          { voterId: p4.id, targetId: p2.id },
          { voterId: p5.id, targetId: p3.id },
        ],
      },
      { id: 'e-2', sequence: 2, round: 2, phase: 'night', speaker: 'Moderator', text: `${p4.name} did not survive the night. Their role was villager.`, kind: 'system', createdAt: 2 },
    )
    p4.alive = false
    p4.revealedRole = 'villager'

    const mem = updateSeatMemory(obs)
    const bP1 = mem.beliefs.find((b) => b.targetId === p1.id)!
    const bP2 = mem.beliefs.find((b) => b.targetId === p2.id)!
    const bP3 = mem.beliefs.find((b) => b.targetId === p3.id)!
    // Sheriff clear on p1 stays locked at 0
    expect(bP1.mafiaProbability).toBe(0)
    // p2 voted flipped villager p4 -> higher suspicion than p3 with explicit reason
    expect(bP2.mafiaProbability).toBeGreaterThan(bP3.mafiaProbability)
    expect(bP2.reasons?.some((r) => r.includes(p4.name) && r.includes('villager'))).toBe(true)
    // Total probability still sums to exact remaining mafia count (2)
    expect(mem.beliefs.reduce((sum, b) => sum + b.mafiaProbability, 0)).toBeCloseTo(2)
  })

  it('abstains on even-parity no-kill Day 1 with no actionable info (M6) and includes own identity/lines in prompt', () => {
    const obs = makeObservation('villager', 0, 6)
    obs.round = 1
    obs.phase = 'vote'
    obs.publicEvents.push(
      { id: 'e-1', sequence: 1, round: 1, phase: 'dawn', speaker: 'Moderator', text: 'Dawn arrives. Nobody died last night.', kind: 'system', createdAt: 1 },
    )
    addSpeech(obs, 0, 'Nothing to go on yet today.')
    const mem = updateSeatMemory(obs)
    expect(mem.ledger?.rules.abstainRecommendedIfNoInfo).toBe(true)
    const vote = deterministicDecision(obs, mem)
    expect(vote.action.type).toBe('pass')

    const input = buildDecisionInput(obs, mem, vote)
    expect(input.you).toEqual({ id: obs.seatId, name: obs.players[0].name })
    expect(input.ownPreviousLines).toEqual([{ round: 1, text: 'Nothing to go on yet today.' }])
    expect(input.factLedger && 'rules' in input.factLedger ? input.factLedger.rules.abstainAllowed : false).toBe(true)
  })
})
