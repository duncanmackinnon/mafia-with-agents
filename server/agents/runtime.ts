import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import type { AgentDecision, AgentObservation, PublicSpeechIntent } from '../../src/shared/rooms.js'
import { GameBudget, localCostLedger, type BudgetState, type CostLedger, type BudgetPurpose, FREE_TEXT_NOTICE } from './budget.js'
import { updateSeatMemory, type SeatMemory } from './memory.js'
import { PublicSignalExtractor } from './extractor.js'
import { PhaseReflector, type StrategyNote } from './reflector.js'
import { allowModelVoteCall, decisionEnvelope, deterministicDecision, evaluateDiscussionEligibility, isBeliefReadyToVote, isPrivateMafiaSpeech, meaningfulDiscussionEvents, validateDecision, validateSpeechIntent } from './policy.js'
import { checkRepetition } from './repetition.js'
import {
  buildDecisionInput,
  buildPublicSpeechInput,
  buildSpeechDecisionInput,
  DECISION_INSTRUCTIONS,
  DECISION_SCHEMA,
  SPEECH_DECISION_INSTRUCTIONS,
  SPEECH_DECISION_SCHEMA,
  SPEECH_INSTRUCTIONS,
  validatePublicWording,
} from './prompts.js'
import { linkedController, sharedProviderPool, StaleAgentWorkError, WorkPool } from './scheduler.js'
import { inputTokenUpperBound, ProviderGenerationError, reservationCostMicros, usageCostMicros, type GenerationRequest, type LanguageModelProvider } from '../providers/openai.js'

const modelDecision = z.object({
  action: z.enum(['vote', 'night', 'speak', 'pass']), targetId: z.string().nullable(), statement: z.string().nullable(),
  claimKind: z.enum(['public-evidence', 'authorized-role-claim', 'deliberate-bluff', 'question']).nullable(),
  evidenceIds: z.array(z.string()).max(20),
  beliefs: z.array(z.object({ targetId: z.string(), probability: z.number().min(0).max(1), evidenceIds: z.array(z.string()).max(20) }).strict()).max(12),
  reason: z.string().max(1_500),
}).strict()

const speechModelDecision = z.object({
  action: z.enum(['speak', 'pass']),
  targetId: z.string().nullable(),
  statement: z.string().nullable(),
  claimKind: z.enum(['public-evidence', 'authorized-role-claim', 'deliberate-bluff', 'question']).nullable(),
  readyToVote: z.boolean().optional(),
})

export interface AgentWorkOptions {
  signal?: AbortSignal
  isCurrent?: () => boolean | Promise<boolean>
  utteranceId?: string
  onSentence?: (sentence: string) => void
}

export interface AgentRuntimeSnapshot {
  version: 1
  memories: SeatMemory[]
  budgetState?: BudgetState
  budgetTextGames: string[]
  decisions?: { key: string; signature: string; decision: AgentDecision }[]
  discussionPlans?: Record<string, string>
}

export interface AgentSpeechResult {
  gameId: string
  phaseId: string
  observationVersion: number
  seatId: string
  utteranceId: string
  intent: PublicSpeechIntent
  source: 'model' | 'deterministic'
  budgetMode: 'enhanced' | 'text'
}

export interface AgentRuntimeOptions {
  provider?: LanguageModelProvider
  costLedger?: CostLedger
  budgetState?: BudgetState
  snapshot?: AgentRuntimeSnapshot
  persist?: (snapshot: AgentRuntimeSnapshot) => Promise<void>
  now?: () => number
  allowAstra?: boolean
  enableBackgroundExtractor?: boolean
  enablePhaseReflections?: boolean
  upcomingVoiceMicros?: number
  onStatus?: (gameId: string, status: { mode: 'enhanced' | 'text'; reason: string }) => void
  onMetric?: (metric: { gameId: string; seatId: string; stage: string; elapsedMs: number; outcome: string }) => void
  providerPool?: WorkPool
}

export class AgentRuntime {
  private readonly memories = new Map<string, SeatMemory>()
  private readonly budgetTextGames = new Set<string>()
  private readonly running = new Map<string, { signature: string; controller: AbortController; promise: Promise<AgentDecision> }>()
  private readonly speaking = new Map<string, AbortController>()
  private readonly completed = new Map<string, { signature: string; decision: AgentDecision }>()
  private readonly localBudget?: GameBudget
  readonly costLedger: CostLedger
  private readonly pool = new WorkPool(4)
  private readonly now: () => number
  private sequence = 0
  private persistTail: Promise<void> = Promise.resolve()
  private readonly discussionPlans = new Map<string, string>()
  private readonly extractor = new PublicSignalExtractor()
  private readonly reflector = new PhaseReflector()
  private readonly consecutiveProviderFailures = new Map<string, number>()

  constructor(private readonly options: AgentRuntimeOptions = {}) {
    this.now = options.now ?? Date.now
    if (options.costLedger) this.costLedger = options.costLedger
    else {
      this.localBudget = new GameBudget(options.snapshot?.budgetState ?? options.budgetState)
      if (options.snapshot?.budgetState) this.localBudget.recoverInFlight()
      this.costLedger = localCostLedger(this.localBudget)
    }
    for (const memory of options.snapshot?.memories ?? []) this.memories.set(this.key(memory.gameId, memory.seatId), structuredClone(memory))
    for (const gameId of options.snapshot?.budgetTextGames ?? []) this.budgetTextGames.add(gameId)
    for (const entry of options.snapshot?.decisions ?? []) this.completed.set(entry.key, structuredClone(entry))
    for (const [key, value] of Object.entries(options.snapshot?.discussionPlans ?? {})) this.discussionPlans.set(key, value)
  }

  snapshot(): AgentRuntimeSnapshot {
    return { version: 1, memories: structuredClone([...this.memories.values()]), ...(this.localBudget ? { budgetState: this.localBudget.snapshot() } : {}), budgetTextGames: [...this.budgetTextGames], decisions: structuredClone([...this.completed].map(([key, entry]) => ({ key, ...entry }))), discussionPlans: Object.fromEntries(this.discussionPlans) }
  }

  private key(gameId: string, seatId: string) { return `${gameId}:${seatId}` }
  private persist() {
    // Capture at execution time: concurrent seat completions cannot persist an
    // older snapshot after a newer one through differently delayed DB clients.
    const write = this.persistTail.catch(() => undefined).then(async () => { await this.options.persist?.(this.snapshot()) })
    this.persistTail = write
    return write
  }

  private async current(observation: AgentObservation, options: AgentWorkOptions, signal?: AbortSignal) {
    signal?.throwIfAborted()
    options.signal?.throwIfAborted()
    if (options.isCurrent && !(await options.isCurrent())) throw new StaleAgentWorkError()
    if ((this.memories.get(this.key(observation.gameId, observation.seatId))?.observationVersion ?? observation.observationVersion) > observation.observationVersion) throw new StaleAgentWorkError()
    if (observation.deadline !== null && this.now() >= observation.deadline) throw new StaleAgentWorkError()
  }

  private degrade(gameId: string, reason = FREE_TEXT_NOTICE) {
    this.budgetTextGames.add(gameId)
    this.options.onStatus?.(gameId, { mode: 'text', reason })
  }

  decide(observation: AgentObservation, options: AgentWorkOptions = {}): Promise<AgentDecision> {
    const key = this.key(observation.gameId, observation.seatId)
    const signature = `${observation.phaseId}:${observation.decisionWindowId}:${observation.observationVersion}`
    const completed = this.completed.get(key)
    if (completed?.signature === signature) return this.current(observation, options).then(() => structuredClone(completed.decision))
    const previous = this.running.get(key)
    if (previous?.signature === signature) return previous.promise
    previous?.controller.abort(new StaleAgentWorkError())
    const linked = linkedController(options.signal)
    const promise = this.executeDecision(structuredClone(observation), options, linked.controller.signal).then(async (decision) => {
      await this.current(observation, options, linked.controller.signal)
      this.completed.set(key, { signature, decision: structuredClone(decision) })
      await this.persist()
      return decision
    }).finally(() => {
      linked.dispose()
      if (this.running.get(key)?.signature === signature) this.running.delete(key)
    })
    this.running.set(key, { signature, controller: linked.controller, promise })
    return promise
  }

  private async executeDecision(observation: AgentObservation, work: AgentWorkOptions, signal: AbortSignal): Promise<AgentDecision> {
    await this.current(observation, work, signal)
    const key = this.key(observation.gameId, observation.seatId)
    const signals = this.extractor.getGameSignals(observation.gameId)
    const memory = updateSeatMemory(observation, this.memories.get(key), [], signals)
    const reflectedNote = this.reflector.getNote(observation.gameId, observation.seatId)
    if (reflectedNote && reflectedNote.round === observation.round) memory.strategyNote = structuredClone(reflectedNote)
    this.memories.set(key, memory)
    if (this.options.enableBackgroundExtractor && this.options.provider && !this.budgetTextGames.has(observation.gameId) && observation.phase === 'discussion') {
      void this.extractor.scheduleLatest(observation, this.options.provider, this.costLedger)
    }
    if (this.options.enablePhaseReflections && this.options.provider && !this.budgetTextGames.has(observation.gameId)
      && (observation.phase === 'dawn' || observation.phase === 'verdict' || (observation.phase === 'discussion' && observation.round >= 1 && memory.strategyNote?.source !== 'model'))) {
      void this.reflectPhase(observation, observation.phase === 'verdict' ? 'verdict' : 'dawn')
    }
    const baseline = deterministicDecision(observation, memory)
    await this.persist()
    if (!this.options.provider || this.budgetTextGames.has(observation.gameId) || baseline.action.type === 'pass') return baseline
    const discussion = baseline.action.type === 'speak'
    const mafiaNight = discussion && isPrivateMafiaSpeech(observation)
    const publicDiscussion = discussion && !mafiaNight
    const eligibility = publicDiscussion ? evaluateDiscussionEligibility(observation, memory) : undefined
    const avoidRehashingWith = eligibility?.blockedPairIds.map((id) => observation.players.find((p) => p.id === id)?.name ?? id) ?? []
    const silentLiveFallback = (reason: string): AgentDecision => {
      this.options.onMetric?.({ gameId: observation.gameId, seatId: observation.seatId, stage: 'discussion-fallback', elapsedMs: 0, outcome: `silent-pass:${reason}` })
      return {
        ...decisionEnvelope(observation),
        action: { type: 'pass' },
        ...(isBeliefReadyToVote(observation, memory, true) ? { readyToVote: true } : {}),
        beliefs: memory.beliefs,
        source: 'deterministic',
        justification: `Silent yield after transient model failure (${reason}).`,
      }
    }
    let planKey: string | undefined
    if (discussion) {
      const evidence = mafiaNight
        ? observation.ownKnowledge.mafiaMessages.filter((event) => event.phase === 'night' && event.round === observation.round && event.speakerId !== observation.seatId).at(-1)
        : meaningfulDiscussionEvents(observation, memory).at(-1)
      planKey = `${observation.phaseId}:${mafiaNight ? 'mafia:' : ''}${evidence?.id ?? 'opening'}`
      if (this.discussionPlans.get(key) === planKey) {
        return publicDiscussion ? silentLiveFallback('planKey-already-handled') : baseline
      }
      // Do NOT record planKey before the model call completes; aborted/cancelled drafts must not poison retries (EXTRA-1).
    }
    return this.pool.run(async () => {
      await this.current(observation, work, signal)
      const important = !discussion && (observation.players.filter((player) => player.alive).length <= 4
        || memory.contradictions.length >= 2
        || Object.values(observation.ownKnowledge.investigations).includes('mafia'))
      const useAstra = important && this.options.allowAstra !== false
      const priorSpeech = publicDiscussion
        ? observation.publicEvents.filter((event) => event.kind === 'speech').map((event) => event.text)
        : []

      const attemptModel = async (avoidExactPhrase?: string): Promise<{ decision?: AgentDecision; overlapPhrase?: string; failReason?: string }> => {
        const speechHints = {
          ...(avoidExactPhrase ? { avoidExactPhrase } : {}),
          ...(avoidRehashingWith.length ? { avoidRehashingWith } : {}),
        }
        // P2-1 Option A: lean streaming speech schema on Terra `none` for discussion turns;
        // full DECISION_SCHEMA on Terra `medium` (or Astra `high`) for Vote and Night turns.
        let request: GenerationRequest = discussion
          ? {
              model: 'gpt-5.6-terra',
              effort: 'none',
              instructions: SPEECH_DECISION_INSTRUCTIONS,
              input: buildSpeechDecisionInput(observation, memory, speechHints),
              maxOutputTokens: 160,
              schema: SPEECH_DECISION_SCHEMA,
              stream: true,
            }
          : {
              model: useAstra ? 'gpt-6-astra' : 'gpt-5.6-terra',
              effort: useAstra ? 'high' : 'medium',
              instructions: DECISION_INSTRUCTIONS,
              input: buildDecisionInput(observation, memory, baseline, important, speechHints),
              maxOutputTokens: useAstra ? 4_000 : 1_024,
              schema: DECISION_SCHEMA,
            }
        if (request.model === 'gpt-6-astra' && inputTokenUpperBound(request) > 4_000) request = { ...request, model: 'gpt-5.6-terra', effort: 'medium', maxOutputTokens: 1_024 }
        let purpose: BudgetPurpose = discussion ? 'routine' : request.model === 'gpt-6-astra' ? 'astra' : 'essential'
        const generate = async () => {
          const result = await this.generate(observation, request, purpose, signal, work)
          if (result === 'unfunded-astra') {
            request = { ...request, model: 'gpt-5.6-terra', effort: 'medium', maxOutputTokens: 1_024 }
            purpose = 'essential'
            return this.generate(observation, request, purpose, signal, work)
          }
          return result
        }
        const result = await (this.options.providerPool ?? sharedProviderPool).run(generate, signal, 2)
        await this.current(observation, work, signal)
        if (!result || result === 'unfunded-astra') return { failReason: 'provider-empty-or-failed' }
        let decision: AgentDecision
        if (discussion) {
          let parsed: z.infer<typeof speechModelDecision>
          try { parsed = speechModelDecision.parse(JSON.parse(result)) } catch { return { failReason: 'parse-error' } }
          const stmt = parsed.statement ?? undefined
          const readyToVote = publicDiscussion && (
            (parsed.readyToVote === true && allowModelVoteCall(observation, memory, stmt))
            || isBeliefReadyToVote(observation, memory, parsed.action === 'pass', stmt)
          )
          decision = {
            ...decisionEnvelope(observation),
            action: { type: parsed.action, ...(parsed.targetId ? { targetId: parsed.targetId } : {}) },
            ...(parsed.statement ? { speechIntent: { text: parsed.statement, evidenceIds: [], ...(parsed.targetId ? { targetId: parsed.targetId } : {}), ...(parsed.claimKind ? { claimKind: parsed.claimKind } : {}) } } : {}),
            ...(readyToVote ? { readyToVote: true } : {}),
            beliefs: [],
            source: 'model',
          }
        } else {
          let parsed: z.infer<typeof modelDecision>
          try { parsed = modelDecision.parse(JSON.parse(result)) } catch { return { failReason: 'parse-error' } }
          decision = {
            ...decisionEnvelope(observation),
            action: { type: parsed.action, ...(parsed.targetId ? { targetId: parsed.targetId } : {}) },
            ...(parsed.statement ? { speechIntent: { text: parsed.statement, evidenceIds: parsed.evidenceIds, ...(parsed.targetId ? { targetId: parsed.targetId } : {}), ...(parsed.claimKind ? { claimKind: parsed.claimKind } : {}) } } : {}),
            justification: parsed.reason,
            beliefs: parsed.beliefs.map((belief) => ({ targetId: belief.targetId, mafiaProbability: belief.probability, evidenceIds: belief.evidenceIds })),
            source: 'model',
          }
        }
        if (!validateDecision(observation, decision)) return { failReason: 'validate-decision' }
        if (decision.beliefs?.some((belief) => !observation.players.some((player) => player.id === belief.targetId)
          || belief.evidenceIds.some((id) => !observation.publicEvents.some((event) => event.id === id)))) {
          return { failReason: 'validate-beliefs' }
        }
        if (publicDiscussion && decision.action.type === 'speak' && decision.speechIntent) {
          const rep = checkRepetition(decision.speechIntent.text, priorSpeech)
          if (!rep.ok) return { overlapPhrase: rep.matchedPhrase ?? decision.speechIntent.text, failReason: `repetition-${rep.kind}` }
        }
        return { decision }
      }

      let outcome = await attemptModel()
      // C3-4 Option B: at most 1 fast Terra `none` retry with explicit avoid-phrase feedback if overlap occurred and time remains.
      if (!outcome.decision && outcome.overlapPhrase && publicDiscussion && (observation.deadline === null || observation.deadline - this.now() >= 2_500)) {
        this.options.onMetric?.({ gameId: observation.gameId, seatId: observation.seatId, stage: 'repetition-retry', elapsedMs: 0, outcome: outcome.failReason ?? 'overlap' })
        outcome = await attemptModel(outcome.overlapPhrase)
      }

      if (!outcome.decision) {
        // C3-5 Option A: silent logged pass on transient live discussion failures; if the game just
        // degraded (e.g. fatal billing/auth error or outage), continue immediately with deterministic speech.
        if (publicDiscussion && !this.budgetTextGames.has(observation.gameId)) return silentLiveFallback(outcome.failReason ?? 'unknown')
        return baseline
      }

      const decision = outcome.decision
      // Reweight whole feasible worlds, preserving hard certainty and role counts.
      const updated = updateSeatMemory(observation, memory, decision.beliefs, signals)
      this.memories.set(key, updated)
      decision.beliefs = updated.beliefs
      if (planKey) this.discussionPlans.set(key, planKey)
      await this.persist()
      return decision
    }, signal, 2)
  }

  private async generate(observation: AgentObservation, request: GenerationRequest, purpose: BudgetPurpose, signal: AbortSignal, work: AgentWorkOptions): Promise<string | undefined> {
    const upper = inputTokenUpperBound(request)
    // Context grows only within explicit bounds; never use million-token pricing accidentally.
    if (upper > 16_000) return undefined
    const maximum = reservationCostMicros(request.model, upper, request.maxOutputTokens)
    await this.current(observation, work, signal)
    const voiceMaximum = purpose === 'routine' ? this.options.upcomingVoiceMicros ?? 0 : 0
    const voiceHold = voiceMaximum > 0 ? await this.costLedger.reserve('voice', voiceMaximum, `upcoming-voice:${randomUUID()}`) : undefined
    if (voiceMaximum > 0 && !voiceHold) return undefined
    // A physical attempt has a fresh reference even across restarts. Logical work
    // coalesces above; a settled/unknown receipt can never fund another request.
    const reservation = await this.costLedger.reserve(purpose, maximum, `model:${randomUUID()}:${request.model}:${observation.seatId}`)
    if (!reservation) {
      if (voiceHold) await this.costLedger.releaseUndispatched(voiceHold.id)
      if (purpose === 'astra') return 'unfunded-astra'
      if (purpose === 'routine') return undefined
      this.degrade(observation.gameId)
      await this.persist()
      return undefined
    }
    let dispatched = false
    const startedAt = this.now()
    const maxMs = purpose === 'speech' ? 4_000 : purpose === 'astra' ? 15_000 : 8_000
    const timeout = linkedController(signal, Math.min(startedAt + maxMs, observation.deadline ?? Infinity), startedAt)
    try {
      await this.persist()
      await this.current(observation, work, timeout.controller.signal)
      dispatched = true
      const result = await this.options.provider!.generate({ ...request, signal: timeout.controller.signal })
      this.consecutiveProviderFailures.delete(observation.gameId)
      if (result.usage) await this.costLedger.settle(reservation.id, usageCostMicros(request.model, result.usage))
      else await this.costLedger.markUnknown(reservation.id)
      await this.persist()
      this.options.onMetric?.({ gameId: observation.gameId, seatId: observation.seatId, stage: purpose, elapsedMs: this.now() - startedAt, outcome: result.status })
      await this.current(observation, work, timeout.controller.signal)
      return result.status === 'completed' ? result.text : undefined
    } catch (error) {
      if (!dispatched) await this.costLedger.releaseUndispatched(reservation.id)
      else if (error instanceof ProviderGenerationError && error.usage) await this.costLedger.settle(reservation.id, usageCostMicros(request.model, error.usage))
      else await this.costLedger.markUnknown(reservation.id)
      if (dispatched && !signal.aborted && !(error instanceof StaleAgentWorkError)) {
        const fatal = error instanceof ProviderGenerationError && error.fatalBillingOrAuth
        const streak = (this.consecutiveProviderFailures.get(observation.gameId) ?? 0) + 1
        this.consecutiveProviderFailures.set(observation.gameId, streak)
        if (fatal || streak >= 3) {
          this.degrade(observation.gameId, 'AI model credits or service unavailable — continuing with free text bots.')
        }
      }
      await this.persist()
      this.options.onMetric?.({ gameId: observation.gameId, seatId: observation.seatId, stage: purpose, elapsedMs: this.now() - startedAt, outcome: 'failed' })
      if (signal.aborted) throw signal.reason
      if (error instanceof StaleAgentWorkError && work.isCurrent && !(await work.isCurrent())) throw error
      return undefined
    } finally { timeout.dispose(); if (voiceHold) await this.costLedger.releaseUndispatched(voiceHold.id) }
  }

  async speak(observation: AgentObservation, decision?: AgentDecision, work: AgentWorkOptions = {}): Promise<AgentSpeechResult> {
    await this.current(observation, work)
    const key = this.key(observation.gameId, observation.seatId)
    const signals = this.extractor.getGameSignals(observation.gameId)
    const memory = updateSeatMemory(observation, this.memories.get(key), [], signals)
    this.memories.set(key, memory)
    const approved = decision && validateDecision(observation, decision) ? decision : deterministicDecision(observation, memory)
    const baseline = approved.speechIntent
    if (!baseline || !validateSpeechIntent(observation, baseline)) throw new Error('No approved public speech is available.')
    this.speaking.get(observation.gameId)?.abort(new StaleAgentWorkError())
    const linked = linkedController(work.signal)
    this.speaking.set(observation.gameId, linked.controller)
    this.sequence += 1
    const utteranceId = work.utteranceId ?? `utterance-${observation.phaseId}-${this.sequence}`
    let intent = baseline
    let source = approved.source
    try {
      // Keep vetted claims, private Mafia lines, and model-written lines intact for voice playback.
      if (!isPrivateMafiaSpeech(observation) && approved.source !== 'model' && this.options.provider && !this.budgetTextGames.has(observation.gameId)
        && (!baseline.claimKind || baseline.claimKind === 'question')) {
        const request: GenerationRequest = {
          model: 'gpt-5.6-luna', effort: 'none', instructions: SPEECH_INSTRUCTIONS,
          input: buildPublicSpeechInput(observation, baseline), maxOutputTokens: 256, stream: true,
        }
        const text = await (this.options.providerPool ?? sharedProviderPool).run(
          () => this.generate(observation, request, 'speech', linked.controller.signal, work), linked.controller.signal, 3,
        )
        if (text && validatePublicWording(observation, baseline, text)) { intent = { ...baseline, text: text.trim() }; source = 'model' }
      }
      await this.current(observation, work, linked.controller.signal)
      // Provider deltas are never sent to audio before the public-only wording is validated.
      for (const sentence of intent.text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [intent.text]) work.onSentence?.(sentence.trim())
      return { gameId: observation.gameId, phaseId: observation.phaseId, observationVersion: observation.observationVersion, seatId: observation.seatId, utteranceId, intent, source, budgetMode: this.budgetTextGames.has(observation.gameId) ? 'text' : 'enhanced' }
    } finally {
      linked.dispose()
      if (this.speaking.get(observation.gameId) === linked.controller) this.speaking.delete(observation.gameId)
      await this.persist()
    }
  }

  /** Trigger table-wide background signal extraction when a new public speech turn lands. */
  observePublicEvent(observation: AgentObservation) {
    if (!this.options.provider || this.budgetTextGames.has(observation.gameId)) return undefined
    return this.extractor.scheduleLatest(observation, this.options.provider, this.costLedger)
  }

  /** Trigger async Terra `medium` phase-boundary reflection (Dawn/Verdict -> 0ms turn-time latency). */
  reflectPhase(observation: AgentObservation, boundary: 'dawn' | 'verdict' | 'sheriff-claim' = 'dawn') {
    if (!this.options.provider || this.budgetTextGames.has(observation.gameId)) return undefined
    const key = this.key(observation.gameId, observation.seatId)
    const signals = this.extractor.getGameSignals(observation.gameId)
    const memory = updateSeatMemory(observation, this.memories.get(key), [], signals)
    this.memories.set(key, memory)
    return this.reflector.schedule({
      observation,
      memory,
      boundary,
      provider: this.options.provider,
      costLedger: this.costLedger,
      onComplete: (note: StrategyNote, beliefUpdates) => {
        const latest = this.memories.get(key)
        if (!latest || latest.gameId !== observation.gameId) return
        const refreshed = updateSeatMemory(observation, latest, beliefUpdates, this.extractor.getGameSignals(observation.gameId))
        refreshed.strategyNote = structuredClone(note)
        this.memories.set(key, refreshed)
        void this.persist()
      },
    })
  }

  interruptSpeech(gameId: string) { this.speaking.get(gameId)?.abort(new StaleAgentWorkError()) }

  cancelGame(gameId: string) {
    this.interruptSpeech(gameId)
    for (const [key, running] of this.running) if (key.startsWith(`${gameId}:`)) running.controller.abort(new StaleAgentWorkError())
  }

  forgetGame(gameId: string) {
    this.cancelGame(gameId)
    for (const [key, memory] of this.memories) if (memory.gameId === gameId) this.memories.delete(key)
    for (const [key, entry] of this.completed) if (entry.decision.gameId === gameId) this.completed.delete(key)
    this.budgetTextGames.delete(gameId)
    this.consecutiveProviderFailures.delete(gameId)
    this.extractor.forgetGame(gameId)
    this.reflector.forgetGame(gameId)
    for (const key of this.discussionPlans.keys()) if (key.startsWith(`${gameId}:`)) this.discussionPlans.delete(key)
  }
}

export function createAgentRuntime(options: AgentRuntimeOptions = {}) { return new AgentRuntime(options) }
