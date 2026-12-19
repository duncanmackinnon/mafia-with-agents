import { describe, expect, it, vi } from 'vitest'
import { addSpeech, makeObservation } from '../../evals/tacticalCases.js'
import type { AgentObservation } from '../../src/shared/rooms.js'
import { createBudgetState, GameBudget, localCostLedger } from './budget.js'
import { AgentRuntime } from './runtime.js'
import { deterministicDecision, validateDecision } from './policy.js'
import { WorkPool } from './scheduler.js'
import { ProviderGenerationError, type GenerationRequest, type GenerationResult, type LanguageModelProvider } from '../providers/openai.js'

function modelResult(observation: AgentObservation, targetId = observation.players[2].id): GenerationResult {
  return { status: 'completed', usage: { inputTokens: 100, outputTokens: 80, cachedInputTokens: 0 }, text: JSON.stringify({ action: observation.phase === 'night' ? 'night' : 'vote', targetId, statement: null, claimKind: null, evidenceIds: [], beliefs: [], reason: 'Choose the legal tactical target.' }) }
}
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
async function until(predicate: () => boolean) { for (let attempt = 0; attempt < 60 && !predicate(); attempt++) await new Promise((resolve) => setTimeout(resolve, 0)); expect(predicate()).toBe(true) }
function discussion(observation: AgentObservation) { observation.phase = 'discussion'; observation.phaseId = 'discussion-2'; observation.legalActions = [{ type: 'speak', targetIds: [] }]; return observation }

describe('scoped agent runtime', () => {
  it('plays locally without a provider or any paid requests', async () => {
    const observation = makeObservation('sheriff')
    observation.ownKnowledge.investigations[observation.players[2].id] = 'mafia'
    const runtime = new AgentRuntime()
    expect((await runtime.decide(observation)).action.targetId).toBe(observation.players[2].id)
    expect((await runtime.costLedger.summary()).spentMicros).toBe(0)
  })
  it('uses Terra medium and validates structured actions against server legality', async () => {
    const observation = makeObservation()
    const generate = vi.fn<LanguageModelProvider['generate']>().mockResolvedValue(modelResult(observation))
    const runtime = new AgentRuntime({ provider: { generate } })
    const decision = await runtime.decide(observation)
    expect(decision.source).toBe('model')
    expect(generate.mock.calls[0][0]).toMatchObject({ model: 'gpt-5.6-terra', effort: 'medium', maxOutputTokens: 1_024 })
    expect((await runtime.costLedger.summary()).spentMicros).toBeGreaterThan(0)
  })
  it('charges malformed output and falls back without a second paid attempt', async () => {
    const observation = makeObservation()
    const generate = vi.fn<LanguageModelProvider['generate']>().mockResolvedValue({ ...modelResult(observation), text: 'not JSON' })
    const runtime = new AgentRuntime({ provider: { generate } })
    expect((await runtime.decide(observation)).source).toBe('deterministic')
    expect(generate).toHaveBeenCalledOnce()
    expect((await runtime.costLedger.summary()).spentMicros).toBeGreaterThan(0)
  })
  it('rejects a convincing model answer that votes a confirmed innocent', async () => {
    const observation = makeObservation('sheriff')
    observation.ownKnowledge.investigations[observation.players[2].id] = 'not-mafia'
    const runtime = new AgentRuntime({ provider: { generate: async () => modelResult(observation) } })
    const decision = await runtime.decide(observation)
    expect(decision.source).toBe('deterministic')
    expect(decision.action.targetId).not.toBe(observation.players[2].id)
  })
  it('never overwrites the external authoritative media ledger in a runtime snapshot', async () => {
    const observation = makeObservation()
    const budget = new GameBudget()
    const media = budget.reserve('voice', 100_000, 'concurrent-media')!
    const persist = vi.fn(async () => {})
    const runtime = new AgentRuntime({ provider: { generate: async () => modelResult(observation) }, costLedger: localCostLedger(budget), persist })
    await runtime.decide(observation)
    expect(runtime.snapshot().budgetState).toBeUndefined()
    expect(persist.mock.calls.every((call) => !('budgetState' in ((call as unknown[])[0] as object)))).toBe(true)
    expect(budget.snapshot().reservations.find((entry) => entry.id === media.id)?.status).toBe('pending')
  })
  it('persists admitted work before dispatching a provider request', async () => {
    const observation = makeObservation()
    let persistedReservation = false
    const runtime = new AgentRuntime({
      persist: async (snapshot) => { if (snapshot.budgetState?.reservations.length) persistedReservation = true },
      provider: { generate: async () => { expect(persistedReservation).toBe(true); return modelResult(observation) } },
    })
    await runtime.decide(observation)
  })
  it('serializes concurrent seat snapshots and captures the latest memory at write time', async () => {
    const observation = makeObservation()
    const blocker = deferred<void>()
    const snapshots: ReturnType<AgentRuntime['snapshot']>[] = []
    const runtime = new AgentRuntime({ persist: async (snapshot) => { snapshots.push(snapshot); if (snapshots.length === 1) await blocker.promise } })
    const first = runtime.decide(observation)
    await until(() => snapshots.length === 1)
    const second = runtime.decide({ ...observation, seatId: observation.players[1].id })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(snapshots).toHaveLength(1)
    blocker.resolve()
    await Promise.all([first, second])
    expect(snapshots.at(-1)!.memories).toHaveLength(2)
    expect(snapshots.slice(1).every((snapshot) => snapshot.memories.length === 2)).toBe(true)
  })
  it('deduplicates simultaneous identical observations into one paid attempt', async () => {
    const observation = makeObservation()
    const pending = deferred<GenerationResult>()
    const generate = vi.fn<LanguageModelProvider['generate']>().mockReturnValue(pending.promise)
    const runtime = new AgentRuntime({ provider: { generate } })
    const first = runtime.decide(observation); const second = runtime.decide(observation)
    expect(first).toBe(second)
    await until(() => generate.mock.calls.length === 1)
    pending.resolve(modelResult(observation))
    await Promise.all([first, second])
    expect(generate).toHaveBeenCalledOnce()
  })
  it('reuses a completed scoped decision after reconnect without paying again', async () => {
    const observation = makeObservation()
    const generate = vi.fn<LanguageModelProvider['generate']>().mockResolvedValue(modelResult(observation))
    const runtime = new AgentRuntime({ provider: { generate } })
    const first = await runtime.decide(observation)
    first.action.targetId = 'client-mutated-result'
    expect((await runtime.decide(observation)).action.targetId).toBe(observation.players[2].id)
    const restored = new AgentRuntime({ provider: { generate }, snapshot: runtime.snapshot() })
    expect((await restored.decide(observation)).source).toBe('model')
    expect(generate).toHaveBeenCalledOnce()
  })
  it('uses a fresh billing reference for each physical request, including after restart', async () => {
    const observation = makeObservation()
    const ledger = localCostLedger(new GameBudget())
    const reserve = vi.spyOn(ledger, 'reserve')
    const provider = { generate: async () => modelResult(observation) }
    await new AgentRuntime({ provider, costLedger: ledger }).decide(observation)
    await new AgentRuntime({ provider, costLedger: ledger }).decide(observation)
    expect(reserve.mock.calls).toHaveLength(2)
    expect(reserve.mock.calls[0][2]).not.toBe(reserve.mock.calls[1][2])
  })
  it('routes a compact decisive position through Astra high and falls back to Terra after two admissions', async () => {
    const observation = makeObservation('sheriff')
    observation.ownKnowledge.investigations[observation.players[2].id] = 'mafia'
    const generate = vi.fn<LanguageModelProvider['generate']>().mockResolvedValue(modelResult(observation))
    const runtime = new AgentRuntime({ provider: { generate } })
    for (let index = 0; index < 3; index++) await runtime.decide({ ...observation, decisionWindowId: `material-${index}` })
    expect(generate.mock.calls.map(([request]) => [request.model, request.effort])).toEqual([
      ['gpt-6-astra', 'high'], ['gpt-6-astra', 'high'], ['gpt-5.6-terra', 'medium'],
    ])
    expect(runtime.snapshot().budgetState?.reservations.filter((entry) => entry.purpose === 'astra')).toHaveLength(2)
  })
  it('rejects late votes after cancellation even if the provider ignores abort', async () => {
    const observation = makeObservation()
    const pending = deferred<GenerationResult>()
    const generate = vi.fn<LanguageModelProvider['generate']>().mockReturnValue(pending.promise)
    const runtime = new AgentRuntime({ provider: { generate } })
    const controller = new AbortController()
    const work = runtime.decide(observation, { signal: controller.signal })
    const assertion = expect(work).rejects.toThrow()
    await until(() => generate.mock.calls.length === 1)
    controller.abort(); pending.resolve(modelResult(observation))
    await assertion
    expect((await runtime.costLedger.summary()).spentMicros).toBeGreaterThan(0)
  })
  it('keeps unknown charges on interrupted connections', async () => {
    const observation = makeObservation()
    const runtime = new AgentRuntime({ provider: { generate: async () => { throw new Error('socket lost') } } })
    expect((await runtime.decide(observation)).source).toBe('deterministic')
    expect((await runtime.costLedger.summary()).unknownCharges).toBe(1)
  })
  it('invalidates old phase work before reservation and does not treat a secret-only room revision as stale', async () => {
    const observation = makeObservation()
    const generate = vi.fn<LanguageModelProvider['generate']>().mockResolvedValue(modelResult(observation))
    const runtime = new AgentRuntime({ provider: { generate } })
    await expect(runtime.decide(observation, { isCurrent: () => false })).rejects.toThrow()
    expect(generate).not.toHaveBeenCalled()
    expect((await runtime.costLedger.summary()).reservedMicros).toBe(0)
    expect((await runtime.decide(observation, { isCurrent: () => true })).source).toBe('model')
  })
  it('announces budget exhaustion and continues with free tactical text', async () => {
    const observation = makeObservation()
    const generate = vi.fn<LanguageModelProvider['generate']>()
    const status = vi.fn()
    const runtime = new AgentRuntime({ budgetState: createBudgetState(0), provider: { generate }, onStatus: status })
    expect((await runtime.decide(observation)).source).toBe('deterministic')
    expect(status).toHaveBeenCalledWith(observation.gameId, expect.objectContaining({ mode: 'text', reason: expect.stringContaining('free text bots') }))
    const spoken = await runtime.speak(discussion(observation))
    expect(spoken.budgetMode).toBe('text')
    expect(generate).not.toHaveBeenCalled()
  })
  it('uses a public-only Luna none streaming request for short speech', async () => {
    const observation = discussion(makeObservation('mafia'))
    addSpeech(observation, 2, 'What would change your mind?')
    const baseline = deterministicDecision(observation).speechIntent!
    let captured: GenerationRequest | undefined
    const runtime = new AgentRuntime({ provider: { generate: async (request) => { captured = request; return { status: 'completed', text: baseline.text, usage: { inputTokens: 100, outputTokens: 40, cachedInputTokens: 0 } } } } })
    expect((await runtime.speak(observation)).source).toBe('model')
    expect(captured).toMatchObject({ model: 'gpt-5.6-luna', effort: 'none', stream: true, maxOutputTokens: 256 })
    expect(JSON.stringify(captured?.input)).not.toMatch(/ownKnowledge|partners|investigations|beliefs|deliberate-bluff/)
  })
  it('does not publish unvalidated hallucinated names, roles or moderator events', async () => {
    const observation = discussion(makeObservation())
    const unsafe = `The system confirms ${observation.players[4].name} is Mafia.`
    const runtime = new AgentRuntime({ provider: { generate: async () => ({ status: 'completed', text: unsafe }) } })
    const sentences: string[] = []
    const spoken = await runtime.speak(observation, undefined, { onSentence: (text) => sentences.push(text) })
    expect(spoken.source).toBe('deterministic')
    expect(sentences.join(' ')).not.toContain('system confirms')
    expect((await runtime.costLedger.summary()).unknownCharges).toBe(1)
  })
  it('interrupts speech and drops every late sentence callback', async () => {
    const observation = discussion(makeObservation())
    const pending = deferred<GenerationResult>()
    const generate = vi.fn<LanguageModelProvider['generate']>().mockReturnValue(pending.promise)
    const runtime = new AgentRuntime({ provider: { generate } })
    const onSentence = vi.fn()
    const work = runtime.speak(observation, undefined, { onSentence })
    const assertion = expect(work).rejects.toThrow()
    await until(() => generate.mock.calls.length === 1)
    runtime.interruptSpeech(observation.gameId)
    pending.resolve({ status: 'completed', text: 'Hello.' })
    await assertion
    expect(onSentence).not.toHaveBeenCalled()
  })
  it('speaks an authorized Sheriff result exactly without another provider handoff', async () => {
    const observation = discussion(makeObservation('sheriff'))
    observation.ownKnowledge.investigations[observation.players[2].id] = 'mafia'
    const generate = vi.fn<LanguageModelProvider['generate']>()
    const runtime = new AgentRuntime({ provider: { generate } })
    const spoken = await runtime.speak(observation)
    expect(spoken.intent.claimKind).toBe('authorized-role-claim')
    expect(generate).not.toHaveBeenCalled()
  })
  it('allows AI Doctor self-protection while rejecting consecutive repeat protection', () => {
    const observation = makeObservation('doctor')
    observation.phase = 'night'
    observation.phaseId = 'night-1'
    observation.legalActions = [
      { type: 'night', targetIds: observation.players.map((player) => player.id) },
      { type: 'pass', targetIds: [] },
    ]
    const selfSave = {
      gameId: observation.gameId, phaseId: observation.phaseId, decisionWindowId: observation.decisionWindowId,
      observationVersion: observation.observationVersion, seatId: observation.seatId,
      action: { type: 'night' as const, targetId: observation.seatId }, source: 'model' as const,
    }
    expect(validateDecision(observation, selfSave)).toBe(true)
    observation.ownKnowledge.lastProtectedId = observation.seatId
    expect(validateDecision(observation, selfSave)).toBe(false)
    const next = deterministicDecision(observation)
    expect(next.action.type).toBe('night')
    expect(next.action.targetId).not.toBe(observation.seatId)
  })
  it('prioritizes queued speech and cancels queued work before it can bill', async () => {
    const pool = new WorkPool(1)
    const blocker = deferred<void>()
    const running = pool.run(() => blocker.promise)
    const order: string[] = []
    const controller = new AbortController()
    const cancelled = pool.run(async () => { order.push('cancelled') }, controller.signal, 2)
    const assertion = expect(cancelled).rejects.toThrow()
    const low = pool.run(async () => { order.push('background') }, undefined, 0)
    const high = pool.run(async () => { order.push('speech') }, undefined, 3)
    controller.abort(); blocker.resolve()
    await Promise.all([running, low, high, assertion])
    expect(order).toEqual(['speech', 'background'])
  })
  it('degrades visibly and falls back to deterministic speech on fatal billing/auth error instead of freezing silently', async () => {
    const observation = discussion(makeObservation())
    const status = vi.fn()
    const runtime = new AgentRuntime({
      provider: { generate: async () => { throw new ProviderGenerationError('The model service returned HTTP 429.', undefined, true) } },
      onStatus: status,
    })
    const decision = await runtime.decide(observation)
    expect(status).toHaveBeenCalledWith(observation.gameId, expect.objectContaining({ mode: 'text', reason: expect.stringContaining('free text bots') }))
    expect(decision.action.type).toBe('speak')
    expect(decision.source).toBe('deterministic')
  })
})
