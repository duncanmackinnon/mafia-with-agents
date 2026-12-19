import { describe, expect, it, vi } from 'vitest'
import { addSpeech, makeObservation } from '../../evals/tacticalCases.js'
import { coalescePublicTurns } from './coalesce.js'
import { buildOpenQuestions, PublicSignalExtractor } from './extractor.js'
import { extractPublicClaims, updateSeatMemory } from './memory.js'
import { buildDecisionInput } from './prompts.js'
import { deterministicDecision } from './policy.js'
import { GameBudget, localCostLedger } from './budget.js'
import type { LanguageModelProvider } from '../providers/openai.js'

describe('Milestone 3: STT turn coalescing, open questions, and table-wide Luna extractor', () => {
  it('coalesces consecutive STT fragments from one human into a single turn so deaths stay in context', () => {
    const obs = makeObservation('villager', 0, 6)
    obs.round = 2
    obs.phase = 'discussion'
    obs.publicEvents.push(
      { id: 'death-1', sequence: 1, round: 2, phase: 'night', speaker: 'Moderator', text: `${obs.players[4].name} did not survive the night. Their role was villager.`, kind: 'system', createdAt: 1 },
    )
    obs.players[4].alive = false
    obs.players[4].revealedRole = 'villager'
    // 10 consecutive human fragments -> should merge into 1 coalesced turn
    const frags = ['Um...', 'I think', 'As villager,', "I don't really have any", 'useful info', 'right now', 'so maybe', 'we check', 'who voted', 'for them.']
    frags.forEach((f) => addSpeech(obs, 2, f))

    const turns = coalescePublicTurns(obs.publicEvents)
    expect(turns).toHaveLength(2) // 1 death + 1 merged human speech turn
    expect(turns[1].eventIds).toHaveLength(10)
    expect(turns[1].text).toContain('As villager,')

    const mem = updateSeatMemory(obs)
    const input = buildDecisionInput(obs, mem, deterministicDecision(obs, mem))
    expect(input.evidence.some((e) => e.id === 'death-1')).toBe(true)
    expect(mem.claims.some((c) => c.speakerId === obs.players[2].id && c.kind === 'role' && c.role === 'villager' && c.soft)).toBe(true)
  })

  it('extracts passing soft role claims ("As villager...") and tracks/closes directed open questions', () => {
    const obs = makeObservation('villager', 0, 6)
    obs.round = 1
    obs.phase = 'discussion'
    addSpeech(obs, 2, `As villager, I have no night info. ${obs.players[0].name}, who is your suspect?`)
    const claims = extractPublicClaims(obs)
    expect(claims.some((c) => c.speakerId === obs.players[2].id && c.kind === 'role' && c.role === 'villager')).toBe(true)

    const memBefore = updateSeatMemory(obs)
    const qBefore = memBefore.openQuestions?.filter((q) => !q.answered && q.toId === obs.seatId) ?? []
    expect(qBefore).toHaveLength(1)
    expect(qBefore[0].fromId).toBe(obs.players[2].id)

    // Once seat 0 speaks, that same-round question is marked answered.
    addSpeech(obs, 0, 'I am watching Blair right now.')
    const memAfter = updateSeatMemory(obs)
    expect(memAfter.openQuestions?.filter((q) => !q.answered && q.toId === obs.seatId)).toHaveLength(0)
  })

  it('runs table-wide background Luna extraction at most once per unique turn and merges into seat memory', async () => {
    const obs = makeObservation('villager', 0, 6)
    obs.round = 2
    obs.phase = 'discussion'
    const ev = addSpeech(obs, 2, `Honestly I'm just regular town here, and ${obs.players[0].name} still hasn't explained their Day 1 read.`)
    const generate = vi.fn<LanguageModelProvider['generate']>().mockResolvedValue({
      status: 'completed',
      text: JSON.stringify({
        roleClaim: { role: 'villager', soft: true },
        abstainProposal: false,
        stances: [{ targetId: obs.players[0].id, kind: 'accuse', result: null, commitment: false }],
        directedQuestions: [{ toId: obs.players[0].id, summary: 'Explain your Day 1 read.' }],
      }),
      usage: { inputTokens: 200, outputTokens: 60, cachedInputTokens: 0 },
    })

    const extractor = new PublicSignalExtractor()
    const ledger = localCostLedger(new GameBudget())
    // Call scheduleLatest twice (simulating two different seats observing the same public turn)
    await extractor.scheduleLatest(obs, { generate }, ledger)
    await extractor.scheduleLatest({ ...obs, seatId: obs.players[1].id }, { generate }, ledger)
    expect(generate).toHaveBeenCalledTimes(1)

    const signals = extractor.getGameSignals(obs.gameId)
    const mem = updateSeatMemory(obs, undefined, [], signals)
    expect(mem.claims.some((c) => c.eventId === ev.id && c.kind === 'role' && c.role === 'villager' && c.soft)).toBe(true)
    const questions = buildOpenQuestions(coalescePublicTurns(obs.publicEvents), obs.players, signals)
    expect(questions.some((q) => q.toId === obs.players[0].id && q.summary === 'Explain your Day 1 read.')).toBe(true)
  })
})
