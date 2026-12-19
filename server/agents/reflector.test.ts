import { describe, expect, it, vi } from 'vitest'
import { makeObservation } from '../../evals/tacticalCases.js'
import { AgentRuntime } from './runtime.js'
import { updateSeatMemory } from './memory.js'
import { buildDecisionInput, SPEECH_DECISION_SCHEMA } from './prompts.js'
import { deterministicDecision } from './policy.js'
import type { GenerationRequest, LanguageModelProvider } from '../providers/openai.js'

describe('Milestone 4: two-stage Terra split, Dawn/Verdict reflections, and decoupled budget', () => {
  it('routes discussion turns to lean streaming Terra effort=none and vote/night turns to Terra effort=medium', async () => {
    const captured: GenerationRequest[] = []
    const generate = vi.fn<LanguageModelProvider['generate']>(async (req) => {
      captured.push(req)
      const phase = (req.input as { phase: string }).phase
      return {
        status: 'completed',
        text: JSON.stringify(
          phase === 'discussion'
            ? { action: 'speak', targetId: null, statement: 'Who pushed the villager vote yesterday?', claimKind: 'question' }
            : { action: 'vote', targetId: (req.input as { legal: { type: string; targetIds: string[] }[] }).legal[0].targetIds[0], statement: null, claimKind: null, evidenceIds: [], beliefs: [], reason: 'Vote top suspect.' },
        ),
        usage: { inputTokens: 400, outputTokens: 80, cachedInputTokens: 0 },
      }
    })

    const runtime = new AgentRuntime({ provider: { generate } })
    const discObs = makeObservation('villager', 0, 6)
    discObs.phase = 'discussion'
    discObs.phaseId = 'disc-2'
    discObs.legalActions = [{ type: 'speak', targetIds: [] }, { type: 'pass', targetIds: [] }]
    const discDec = await runtime.decide(discObs)
    expect(discDec.source).toBe('model')
    expect(captured[0]).toMatchObject({ model: 'gpt-5.6-terra', effort: 'none', maxOutputTokens: 160, stream: true, schema: SPEECH_DECISION_SCHEMA })

    const voteObs = makeObservation('villager', 0, 6)
    voteObs.phase = 'vote'
    voteObs.phaseId = 'vote-2'
    const voteDec = await runtime.decide(voteObs)
    expect(voteDec.source).toBe('model')
    expect(captured[1]).toMatchObject({ model: 'gpt-5.6-terra', effort: 'medium', maxOutputTokens: 1_024 })
  })

  it('runs async Dawn Terra medium reflection and wires resulting StrategyNote & belief reasons into subsequent turns', async () => {
    const obs = makeObservation('villager', 0, 6)
    obs.round = 2
    obs.phase = 'dawn'
    obs.phaseId = 'dawn-2'
    const victim = obs.players[4]
    const suspect = obs.players[3]
    victim.alive = false
    victim.revealedRole = 'villager'
    obs.publicEvents.push(
      {
        id: 'e-vote', sequence: 1, round: 1, phase: 'vote', speaker: 'Moderator', text: 'Votes revealed.', kind: 'system', createdAt: 1,
        revealedBallots: [{ voterId: suspect.id, targetId: victim.id }],
      },
      { id: 'e-death', sequence: 2, round: 2, phase: 'night', speaker: 'Moderator', text: `${victim.name} did not survive the night. Their role was villager.`, kind: 'system', createdAt: 2 },
    )

    const generate = vi.fn<LanguageModelProvider['generate']>().mockResolvedValueOnce({
      status: 'completed',
      text: JSON.stringify({
        roleGoal: 'LYLO today: press suspect for voting confirmed villager.',
        discussionPriority: `Challenge ${suspect.name} directly on their Day 1 ballot.`,
        voteStance: 'vote',
        preferredVoteTargetId: suspect.id,
        voteRationale: `${suspect.name} drove the vote on confirmed villager ${victim.name}.`,
        preferredNightTargetId: null,
        nightRationale: null,
        beliefUpdates: [{
          targetId: suspect.id,
          probability: 0.78,
          reason: `Pushed confirmed villager ${victim.name} on Day 1.`,
          evidenceIds: ['e-vote', 'e-death'],
        }],
      }),
      usage: { inputTokens: 600, outputTokens: 180, cachedInputTokens: 0 },
    })

    const runtime = new AgentRuntime({ provider: { generate } })
    await runtime.reflectPhase(obs, 'dawn')
    expect(generate).toHaveBeenCalledTimes(1)
    expect(generate.mock.calls[0][0]).toMatchObject({ model: 'gpt-5.6-terra', effort: 'medium' })

    const snap = runtime.snapshot()
    const mem = snap.memories.find((m) => m.seatId === obs.seatId)!
    expect(mem.strategyNote?.source).toBe('model')
    expect(mem.strategyNote?.votePlan.preferredTargetId).toBe(suspect.id)
    expect(mem.beliefs.find((b) => b.targetId === suspect.id)?.reasons?.some((r) => r.includes(victim.name))).toBe(true)

    const input = buildDecisionInput(obs, mem, deterministicDecision(obs, mem))
    expect(input.strategyNote).toMatchObject({
      roleGoal: expect.stringContaining('LYLO'),
      votePlan: expect.objectContaining({ preferredTargetId: suspect.id }),
    })
  })

  it('always builds a deterministic StrategyNote even offline', () => {
    const obs = makeObservation('villager', 0, 6)
    obs.round = 1
    obs.phase = 'discussion'
    obs.publicEvents.push({ id: 'e-1', sequence: 1, round: 1, phase: 'dawn', speaker: 'Moderator', text: 'Dawn arrives. Nobody died last night.', kind: 'system', createdAt: 1 })
    const mem = updateSeatMemory(obs)
    expect(mem.strategyNote?.source).toBe('deterministic')
    expect(mem.strategyNote?.votePlan.stance).toBe('abstain')
  })

  it('skips Verdict reflections for Villagers while running Verdict reflections for Night-active roles (P2-2 Option B)', async () => {
    const generate = vi.fn<LanguageModelProvider['generate']>(async () => ({
      status: 'completed',
      text: JSON.stringify({
        roleGoal: 'Pick best night target.',
        discussionPriority: 'Prepare for dawn.',
        voteStance: 'undecided',
        preferredVoteTargetId: null,
        voteRationale: 'Waiting for dawn.',
        preferredNightTargetId: null,
        nightRationale: 'Protect likely Sheriff.',
        beliefUpdates: [],
      }),
      usage: { inputTokens: 300, outputTokens: 80, cachedInputTokens: 0 },
    }))
    const runtime = new AgentRuntime({ provider: { generate } })

    const villagerObs = makeObservation('villager', 0, 6)
    villagerObs.phase = 'verdict'
    villagerObs.phaseId = 'verdict-1'
    await runtime.reflectPhase(villagerObs, 'verdict')
    expect(generate).not.toHaveBeenCalled()

    const sheriffObs = makeObservation('sheriff', 1, 6)
    sheriffObs.phase = 'verdict'
    sheriffObs.phaseId = 'verdict-1'
    await runtime.reflectPhase(sheriffObs, 'verdict')
    expect(generate).toHaveBeenCalledTimes(1)
  })
})
