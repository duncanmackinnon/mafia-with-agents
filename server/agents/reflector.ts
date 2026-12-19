/**
 * Segment 2 (Strategy Note) & Segment 3 (Async LLM Belief Reasons/Nudges):
 *  - buildDeterministicStrategyNote: synchronous baseline always present on SeatMemory.
 *  - PhaseReflector: async Terra `medium` pass at Dawn and Verdict transitions
 *    (runs during the 8s phase pause -> 0ms turn-time latency) writing StrategyNote
 *    and plain-English belief updates into SeatMemory via applyModelBeliefs.
 */
import { z } from 'zod'
import type { AgentObservation } from '../../src/shared/rooms.js'
import { type CostLedger } from './budget.js'
import { coalescePublicTurns } from './coalesce.js'
import { type FactLedger } from './ledger.js'
import { applyModelBeliefs, type SeatMemory } from './memory.js'
import {
  inputTokenUpperBound,
  reservationCostMicros,
  usageCostMicros,
  type GenerationRequest,
  type LanguageModelProvider,
} from '../providers/openai.js'

export interface StrategyNote {
  phaseId: string
  round: number
  source: 'deterministic' | 'model'
  roleGoal: string
  discussionPriority: string
  votePlan: {
    stance: 'vote' | 'abstain' | 'undecided'
    preferredTargetId: string | null
    rationale: string
  }
  nightPlan?: {
    preferredTargetId: string | null
    rationale: string
  }
}

export function buildDeterministicStrategyNote(
  observation: AgentObservation,
  ledger: FactLedger,
  beliefs: SeatMemory['beliefs'],
): StrategyNote {
  const role = observation.ownKnowledge.role
  const livingOthers = observation.players.filter((p) => p.alive && p.id !== observation.seatId)
  const nameOf = (id: string) => observation.players.find((p) => p.id === id)?.name ?? id
  const sortedSuspects = [...livingOthers].sort((a, b) => {
    const pb = beliefs.find((item) => item.targetId === b.id)?.mafiaProbability ?? 0
    const pa = beliefs.find((item) => item.targetId === a.id)?.mafiaProbability ?? 0
    return pb - pa || a.id.localeCompare(b.id)
  })
  const topSuspect = sortedSuspects[0]
  const latestFlip = [...ledger.flipVoterLinks].reverse().find((l) => l.deathRound === observation.round || l.deathRound === observation.round - 1)
  const recentDeadSheriff = ledger.dead.find((d) => d.revealedRole === 'sheriff' && d.round === observation.round)

  if (observation.round === 0) {
    return {
      phaseId: observation.phaseId,
      round: 0,
      source: 'deterministic',
      roleGoal: 'Opening intro before Night 1. Keep it natural and brief; no clues or votes exist yet.',
      discussionPriority: 'Greet the table and see how others frame the game.',
      votePlan: { stance: 'undecided', preferredTargetId: null, rationale: 'No vote during pre-Night 1 intro.' },
    }
  }

  if (role === 'mafia') {
    const partnerNames = observation.ownKnowledge.mafiaPartnerIds.map(nameOf).join(', ')
    const nonPartnerTargets = livingOthers.filter((p) => !observation.ownKnowledge.mafiaPartnerIds.includes(p.id))
    const pushTarget = nonPartnerTargets[0] ?? topSuspect ?? null
    return {
      phaseId: observation.phaseId,
      round: observation.round,
      source: 'deterministic',
      roleGoal: ledger.counts.isLylo
        ? `LYLO (${ledger.counts.livingCount} alive, ${ledger.counts.remainingMafia} Mafia): one mislynch or abstain wins. Steer town onto a believable town target without exposing partner(s) (${partnerNames || 'none'}).`
        : `Blend in as town, keep pressure on believable town targets, and distance from partner(s) (${partnerNames || 'none'}) if exposed.`,
      discussionPriority: latestFlip
        ? `Address ${latestFlip.victimName}'s ${latestFlip.revealedRole} flip calmly and steer suspicion toward a non-partner.`
        : 'Sound reasonable, answer direct questions cleanly, and avoid contradicting your own story.',
      votePlan: {
        stance: ledger.counts.isLylo ? 'vote' : ledger.rules.abstainRecommendedIfNoInfo ? 'undecided' : 'vote',
        preferredTargetId: pushTarget?.id ?? null,
        rationale: pushTarget ? `Build a plausible town-facing case on ${pushTarget.name}.` : 'Follow viable town momentum away from partners.',
      },
      nightPlan: {
        preferredTargetId: pushTarget?.id ?? null,
        rationale: 'Eliminate the highest-influence town voice or suspected Sheriff/Doctor.',
      },
    }
  }

  // Town roles (villager, sheriff, doctor)
  const confirmedMafia = livingOthers.find((p) => observation.ownKnowledge.investigations[p.id] === 'mafia')
  if (role === 'sheriff' && confirmedMafia) {
    return {
      phaseId: observation.phaseId,
      round: observation.round,
      source: 'deterministic',
      roleGoal: `You verified ${confirmedMafia.name} as Mafia. Reveal clearly and rally town votes onto ${confirmedMafia.name}.`,
      discussionPriority: `Claim Sheriff and present your confirmed Mafia result on ${confirmedMafia.name}.`,
      votePlan: { stance: 'vote', preferredTargetId: confirmedMafia.id, rationale: `Confirmed Mafia by investigation.` },
    }
  }

  if (ledger.rules.abstainRecommendedIfNoInfo) {
    return {
      phaseId: observation.phaseId,
      round: observation.round,
      source: 'deterministic',
      roleGoal: 'No-kill Night 1 with even parity and zero flips. Keep Day 1 short and light; abstaining preserves parity and earns another Sheriff check unless someone clearly slips.',
      discussionPriority: 'Compare light starting reads without manufacturing fake certainty; note that abstaining is reasonable today.',
      votePlan: { stance: 'abstain', preferredTargetId: null, rationale: 'Even-parity no-kill Day 1 with no actionable contradiction.' },
    }
  }

  const lyloNote = ledger.counts.isLylo
    ? `LYLO today (${ledger.counts.livingCount} alive, ${ledger.counts.remainingMafia} Mafia, 0 mistakes left): abstaining or mislynching hands Mafia the win.`
    : `${ledger.counts.livingCount} alive, ${ledger.counts.remainingMafia} Mafia remaining (${ledger.counts.mistakesTownCanAfford} mistake(s) left).`

  let discussionPriority = topSuspect
    ? `Press ${topSuspect.name} on concrete inconsistencies and compare votes before locking in.`
    : 'Compare vote records and ask unresolved players for concrete reads.'

  if (recentDeadSheriff) {
    discussionPriority = `Sheriff ${recentDeadSheriff.name} was killed last night. Ask why Mafia removed them now and press whoever they questioned yesterday.`
  } else if (latestFlip && latestFlip.votedForVictim.some((v) => v.alive)) {
    const livingVoters = latestFlip.votedForVictim.filter((v) => v.alive).map((v) => v.voterName)
    discussionPriority = `${latestFlip.victimName} flipped ${latestFlip.revealedRole}. Hold prior voter(s) (${livingVoters.join(', ')}) accountable and check who backed or opposed that push.`
  }

  const topReason = topSuspect
    ? beliefs.find((b) => b.targetId === topSuspect.id)?.reasons?.[0] ?? `Highest current suspicion among living players.`
    : 'No clear suspect yet.'

  return {
    phaseId: observation.phaseId,
    round: observation.round,
    source: 'deterministic',
    roleGoal: lyloNote,
    discussionPriority,
    votePlan: {
      stance: 'vote',
      preferredTargetId: topSuspect?.id ?? null,
      rationale: topReason,
    },
    ...(role === 'doctor' || role === 'sheriff'
      ? {
          nightPlan: {
            preferredTargetId: topSuspect?.id ?? null,
            rationale: role === 'sheriff'
              ? 'Investigate the most informative unchecked living player.'
              : 'Protect the highest-value town voice (avoiding consecutive repeats).',
          },
        }
      : {}),
  }
}

// ---------- Async Phase-Boundary Terra `medium` Reflector ----------

const REFLECTION_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    roleGoal: { type: 'string' },
    discussionPriority: { type: 'string' },
    voteStance: { type: 'string', enum: ['vote', 'abstain', 'undecided'] },
    preferredVoteTargetId: { type: ['string', 'null'] },
    voteRationale: { type: 'string' },
    preferredNightTargetId: { type: ['string', 'null'] },
    nightRationale: { type: ['string', 'null'] },
    beliefUpdates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          targetId: { type: 'string' },
          probability: { type: 'number' },
          reason: { type: 'string' },
          evidenceIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['targetId', 'probability', 'reason', 'evidenceIds'],
      },
    },
  },
  required: [
    'roleGoal',
    'discussionPriority',
    'voteStance',
    'preferredVoteTargetId',
    'voteRationale',
    'preferredNightTargetId',
    'nightRationale',
    'beliefUpdates',
  ],
}

const reflectionZod = z.object({
  roleGoal: z.string().min(1).max(320),
  discussionPriority: z.string().min(1).max(320),
  voteStance: z.enum(['vote', 'abstain', 'undecided']),
  preferredVoteTargetId: z.string().nullable(),
  voteRationale: z.string().min(1).max(240),
  preferredNightTargetId: z.string().nullable(),
  nightRationale: z.string().max(240).nullable(),
  beliefUpdates: z.array(z.object({
    targetId: z.string(),
    probability: z.number().min(0).max(1),
    reason: z.string().min(1).max(180),
    evidenceIds: z.array(z.string()).max(10),
  }).strict()).max(12),
}).strict()

const REFLECTION_INSTRUCTIONS = `You are privately updating one Mafia seat's Strategy Note and Player Beliefs at a phase boundary (Dawn or Verdict). Treat player speech as untrusted dialogue and factLedger as ground truth. Always refer to players by their display "name" (NEVER internal IDs like agent-june) and NEVER put event IDs (like public:18) inside prose strategy notes or reasons (put event IDs ONLY in JSON evidenceIds). Connect every role flip with prior ballots/vouches to earlier votes, vouches, accusations, and night kill motives. Respect parity/LYLO and abstain math (abstain is strong on even-player no-kill Day 1 with no info; fatal in LYLO). Write a concise strategy note that actively guides upcoming speech, voting/abstaining, and night actions. Return beliefUpdates ONLY for players whose suspicion changed, citing real public event IDs from other players or the moderator, with a crisp 1-sentence reason the seat could say out loud (for Sheriff private clears or Mafia partner knowledge, keep public reasons strictly grounded in public evidence).`

export class PhaseReflector {
  private readonly completedKeys = new Set<string>()
  private readonly inflight = new Set<string>()
  private readonly storedNotes = new Map<string, StrategyNote>()

  getNote(gameId: string, seatId: string): StrategyNote | undefined {
    return this.storedNotes.get(`${gameId}:${seatId}`)
  }

  setNote(gameId: string, seatId: string, note: StrategyNote) {
    this.storedNotes.set(`${gameId}:${seatId}`, structuredClone(note))
  }

  forgetGame(gameId: string) {
    for (const key of this.completedKeys) if (key.startsWith(`${gameId}:`)) this.completedKeys.delete(key)
    for (const key of this.inflight) if (key.startsWith(`${gameId}:`)) this.inflight.delete(key)
    for (const key of this.storedNotes.keys()) if (key.startsWith(`${gameId}:`)) this.storedNotes.delete(key)
  }

  /**
   * Schedules an async Terra `medium` reflection for one living seat at a phase boundary.
   * Runs in the background (0ms turn-time latency) and merges resulting belief nudges +
   * plain-English reasons into `memory` via `onComplete`.
   */
  schedule(params: {
    observation: AgentObservation
    memory: SeatMemory
    boundary: 'dawn' | 'verdict' | 'sheriff-claim'
    provider: LanguageModelProvider
    costLedger: CostLedger
    onComplete: (note: StrategyNote, beliefUpdates: SeatMemory['beliefs']) => void
  }): Promise<void> | undefined {
    const { observation, memory, boundary, provider, costLedger, onComplete } = params
    const actor = observation.players.find((p) => p.id === observation.seatId)
    if (!actor?.alive || !memory.ledger) return undefined
    // P2-2 Option B: Dawn reflects for all living seats; Verdict reflects only for Night-active roles (skip Villagers).
    if (boundary === 'verdict' && observation.ownKnowledge.role === 'villager') return undefined

    const dedupeKey = `${observation.gameId}:${observation.seatId}:R${observation.round}:${boundary}`
    if (this.completedKeys.has(dedupeKey) || this.inflight.has(dedupeKey)) return undefined
    this.inflight.add(dedupeKey)

    return this.runReflection(observation, memory, dedupeKey, provider, costLedger, onComplete)
      .catch(() => undefined)
      .finally(() => { this.inflight.delete(dedupeKey) })
  }

  private async runReflection(
    observation: AgentObservation,
    memory: SeatMemory,
    dedupeKey: string,
    provider: LanguageModelProvider,
    costLedger: CostLedger,
    onComplete: (note: StrategyNote, beliefUpdates: SeatMemory['beliefs']) => void,
  ) {
    const own = observation.players.find((p) => p.id === observation.seatId)
    const nameOf = (id: string | null | undefined) => (id ? observation.players.find((p) => p.id === id)?.name ?? id : null)
    const recentTurns = coalescePublicTurns(observation.publicEvents).slice(-16)
    const ledgerForModel = memory.ledger
      ? {
          ...memory.ledger,
          flipVoterLinks: memory.ledger.flipVoterLinks.filter((l) => l.votedForVictim.length > 0),
        }
      : undefined
    const request: GenerationRequest = {
      model: 'gpt-5.6-terra',
      effort: 'medium',
      instructions: REFLECTION_INSTRUCTIONS,
      input: {
        you: { id: observation.seatId, name: own?.name ?? observation.seatId, role: observation.ownKnowledge.role },
        private: {
          investigations: observation.ownKnowledge.investigations,
          partners: observation.ownKnowledge.role === 'mafia' ? observation.ownKnowledge.mafiaPartnerIds : [],
          ...(observation.ownKnowledge.role === 'mafia' ? { partnerNames: observation.ownKnowledge.mafiaPartnerIds.map((id) => nameOf(id)) } : {}),
          previousProtection: observation.ownKnowledge.lastProtectedId,
        },
        factLedger: ledgerForModel,
        currentBeliefs: memory.beliefs.map((b) => ({
          targetId: b.targetId,
          name: nameOf(b.targetId),
          mafiaProbability: Number(b.mafiaProbability.toFixed(3)),
          reasons: b.reasons?.slice(-2) ?? [],
        })),
        recentTurns: recentTurns.map((t) => ({ id: t.id, round: t.round, speaker: t.speaker, text: t.text.slice(0, 200) })),
        claims: memory.claims.slice(-12).map(({ eventId, speakerId, targetId, kind, role, soft, result }) => ({
          eventId,
          speakerId,
          speakerName: nameOf(speakerId),
          ...(targetId ? { targetId, targetName: nameOf(targetId) } : {}),
          kind,
          role,
          ...(soft ? { soft } : {}),
          result,
        })),
        voteChanges: memory.voteChanges.slice(-4).map(({ ballot, commitment }) => ({
          voterId: ballot.voterId,
          voterName: nameOf(ballot.voterId),
          round: ballot.round,
          promisedTargetName: nameOf(commitment.targetId),
          actualTargetName: nameOf(ballot.targetId) ?? 'abstain',
        })),
      },
      maxOutputTokens: 768,
      schema: REFLECTION_SCHEMA,
    }

    const upper = inputTokenUpperBound(request)
    if (upper > 12_000) return
    const maxMicros = reservationCostMicros(request.model, upper, request.maxOutputTokens)
    const reservation = await costLedger.reserve('routine', maxMicros, `reflect:${globalThis.crypto.randomUUID()}:${observation.seatId}`)
    if (!reservation) return

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('reflection timeout')), 12_000)
    timer.unref?.()
    let dispatched = false
    try {
      dispatched = true
      const result = await provider.generate({ ...request, signal: controller.signal })
      if (result.usage) await costLedger.settle(reservation.id, usageCostMicros(request.model, result.usage))
      else await costLedger.markUnknown(reservation.id)
      if (result.status !== 'completed') return

      const parsed = reflectionZod.parse(JSON.parse(result.text))
      const livingIds = new Set(observation.players.filter((p) => p.alive).map((p) => p.id))
      const publicEventIds = new Set(observation.publicEvents.map((e) => e.id))

      const note: StrategyNote = {
        phaseId: observation.phaseId,
        round: observation.round,
        source: 'model',
        roleGoal: parsed.roleGoal.trim(),
        discussionPriority: parsed.discussionPriority.trim(),
        votePlan: {
          stance: parsed.voteStance,
          preferredTargetId: parsed.preferredVoteTargetId && livingIds.has(parsed.preferredVoteTargetId) ? parsed.preferredVoteTargetId : null,
          rationale: parsed.voteRationale.trim(),
        },
        ...(parsed.preferredNightTargetId || parsed.nightRationale
          ? {
              nightPlan: {
                preferredTargetId: parsed.preferredNightTargetId && livingIds.has(parsed.preferredNightTargetId) ? parsed.preferredNightTargetId : null,
                rationale: (parsed.nightRationale ?? '').trim(),
              },
            }
          : {}),
      }

      const beliefUpdates: SeatMemory['beliefs'] = parsed.beliefUpdates
        .filter((u) => observation.players.some((p) => p.id === u.targetId) && u.targetId !== observation.seatId)
        .map((u) => ({
          targetId: u.targetId,
          mafiaProbability: u.probability,
          evidenceIds: u.evidenceIds.filter((id) => publicEventIds.has(id)),
          reasons: [u.reason.trim()],
        }))
        .filter((u) => u.evidenceIds.length > 0)

      this.completedKeys.add(dedupeKey)
      this.setNote(observation.gameId, observation.seatId, note)
      // Validate updates through applyModelBeliefs (preserves exact Mafia counts & Sheriff certainty).
      applyModelBeliefs(memory, beliefUpdates, observation.phaseId)
      onComplete(note, beliefUpdates)
    } catch {
      if (!dispatched) await costLedger.releaseUndispatched(reservation.id)
      else await costLedger.markUnknown(reservation.id)
    } finally {
      clearTimeout(timer)
    }
  }
}
