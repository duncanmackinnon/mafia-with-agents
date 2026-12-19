/**
 * Phase 1 (Step 9.2) Failing Reproduction Suite for Section 4 [memory] & [repetition] items.
 *
 * Run with: npx tsx evals/memory-repetition.repro.ts
 * Every check asserts the DESIRED behaviour from Section 2 / Section 4.
 * On the current production code, these checks FAIL — proving each root cause
 * and serving as the exact tracer-bullet regression checks for Phase 2 milestones.
 */
import { addMatchEvent, createMultiplayerMatch, type MultiplayerMatch } from '../src/domain/multiplayerEngine.js'
import { rotatePersonaProfiles } from '../src/domain/personalities.js'
import { ALL_PERSONAS } from '../src/domain/roster.js'
import type { AgentObservation, PublicEvent } from '../src/shared/rooms.js'
import { extractPublicClaims, updateSeatMemory } from '../server/agents/memory.js'
import {
  buildDeterministicSpeech,
  deterministicDecision,
  meaningfulDiscussionEvents,
  validateSpeechIntent,
} from '../server/agents/policy.js'
import { buildDecisionInput, DECISION_INSTRUCTIONS } from '../server/agents/prompts.js'
import { projectAgentObservation } from '../server/rooms/projections.js'
import type { StoredRoom } from '../server/rooms/model.js'

interface ReproResult {
  id: string
  category: 'memory' | 'repetition'
  measure: string
  fileRef: string
  description: string
  passed: boolean
  detail: string
}

const results: ReproResult[] = []

function check(
  id: string,
  category: 'memory' | 'repetition',
  measure: string,
  fileRef: string,
  description: string,
  fn: () => { ok: boolean; detail: string },
) {
  const { ok, detail } = fn()
  results.push({ id, category, measure, fileRef, description, passed: ok, detail })
}

function makeTestRoom(seats: { id: string; name: string; isHuman: boolean; role: 'mafia' | 'sheriff' | 'doctor' | 'villager'; alive?: boolean; revealedRole?: 'mafia' | 'sheriff' | 'doctor' | 'villager'; investigations?: Record<string, 'mafia' | 'not-mafia'> }[], round = 1, phase: MultiplayerMatch['phase'] = 'discussion'): { room: StoredRoom; game: MultiplayerMatch } {
  const personalities = rotatePersonaProfiles(ALL_PERSONAS, 42)
  const game: MultiplayerMatch = {
    id: `repro-${idCounter++}`,
    roleSeed: 'b'.repeat(64),
    round,
    phase,
    phaseNumber: round * 4,
    phaseId: `repro:${round * 4}`,
    phaseStartedAt: 10_000,
    deadline: 190_000,
    players: seats.map((s, idx) => ({
      id: s.id,
      name: s.name,
      avatarId: `av-${idx}`,
      color: '#fff',
      isHuman: s.isHuman,
      role: s.role,
      alive: s.alive ?? true,
      knowledge: s.investigations ? { ...s.investigations } : {},
      personality: s.isHuman ? undefined : personalities[idx % personalities.length].personality,
    })),
    events: [],
    eventSequence: 0,
    publicSequence: 0,
    nightActions: {},
    ballots: {},
    revealedVotes: [],
    acknowledged: seats.map((s) => s.id),
    privateNotices: {},
    revealedIds: seats.filter((s) => s.revealedRole).map((s) => s.id),
  }
  const room: StoredRoom = {
    schemaVersion: 1,
    id: game.id,
    code: 'REPRO1',
    revision: 0,
    hostId: seats[0].id,
    createdAt: 1000,
    expiresAt: Number.MAX_SAFE_INTEGER,
    mode: 'practice',
    playerCount: 6,
    voiceEnabled: false,
    members: [],
    game,
    floor: { status: 'idle' },
    humanSpeakingIds: [],
    coordinatorEpoch: 0,
    nextAgentAt: 0,
    lastHumanSpeechAt: 0,
    speechCounts: {},
    observationVersions: {},
    commandReceipts: {},
    budget: { capUsd: 3, spentUsd: 0, reservedUsd: 0, mode: 'enhanced' },
    budgetState: { version: 1, currency: 'USD', limitMicros: 3_000_000, essentialReserveMicros: 600_000, overheadReserveMicros: 300_000, sequence: 0, reservations: [] },
  }
  return { room, game }
}
let idCounter = 1

type ReproSeat = {
  id: string
  name: string
  isHuman: boolean
  role: 'mafia' | 'sheriff' | 'doctor' | 'villager'
  alive?: boolean
  revealedRole?: 'mafia' | 'sheriff' | 'doctor' | 'villager'
  investigations?: Record<string, 'mafia' | 'not-mafia'>
}

const baseSeats = (): ReproSeat[] => [
  { id: 'human-duncan', name: 'Duncan', isHuman: true, role: 'villager' },
  { id: 'agent-mara', name: 'Mara Voss', isHuman: false, role: 'doctor' },
  { id: 'agent-theo', name: 'Theo Vale', isHuman: false, role: 'mafia' },
  { id: 'agent-june', name: 'June Holloway', isHuman: false, role: 'sheriff' },
  { id: 'agent-elias', name: 'Elias Reed', isHuman: false, role: 'villager' },
  { id: 'agent-rook', name: 'Rook Mercer', isHuman: false, role: 'mafia' },
]

// ============================================================
// MEMORY REPRODUCTIONS
// ============================================================

// C-M1 (M0): Addressing a dead player as if alive (Game C Day 3)
check(
  'C-M1',
  'memory',
  'M0',
  'server/agents/policy.ts:105,290',
  'Day 3 after Sheriff Duncan dies at night, bots must NOT address or target dead Duncan as if alive',
  () => {
    const seats = baseSeats()
    seats[0].role = 'sheriff'
    const { room, game } = makeTestRoom(seats, 2, 'discussion')
    addMatchEvent(game, 'Mara Voss and Theo Vale, what are your reads?', 11_000, { speakerId: 'human-duncan', kind: 'speech' })
    // Night 3: Duncan dies as sheriff
    game.round = 3
    game.phase = 'night'
    game.players[0].alive = false
    game.revealedIds.push('human-duncan')
    addMatchEvent(game, 'Duncan did not survive the night. Their role was sheriff.', 12_000)
    game.phase = 'discussion'
    game.phaseId = `${game.id}:12`
    addMatchEvent(game, 'Day 3. Compare stories and make your case.', 13_000)

    const obs = projectAgentObservation(room, 'agent-mara', 14_000)
    const mem = updateSeatMemory(obs)
    const speech = buildDeterministicSpeech(obs, mem)
    const addressesDead = /^Duncan[,:\s]/i.test(speech.text) || speech.targetId === 'human-duncan'
    const validatorAllowsDeadTarget = validateSpeechIntent(obs, {
      text: 'Duncan, my position is provisional. Which part of my account should we test?',
      targetId: 'human-duncan',
      evidenceIds: [],
      claimKind: 'question',
    })
    return {
      ok: !addressesDead && !validatorAllowsDeadTarget,
      detail: `speech="${speech.text.slice(0, 80)}...", targetId=${speech.targetId}, validatorAllowsDeadTarget=${validatorAllowsDeadTarget}`,
    }
  },
)

// C-M2 (M5): Answering an earlier day's line as if it were just said
check(
  'C-M2',
  'memory',
  'M5',
  'server/agents/policy.ts:104-105',
  'On Day 3, a mention from Day 2 (even by a living player) must NOT fire as a fresh live challenge',
  () => {
    const { room, game } = makeTestRoom(baseSeats(), 2, 'discussion')
    addMatchEvent(game, 'Mara Voss, give us your read.', 11_000, { speakerId: 'agent-rook', kind: 'speech' })
    // Advance to Day 3
    game.round = 3
    game.phase = 'discussion'
    game.phaseId = `${game.id}:12`
    addMatchEvent(game, 'Day 3. Compare stories and make your case.', 13_000)

    const obs = projectAgentObservation(room, 'agent-mara', 14_000)
    const mem = updateSeatMemory(obs)
    const speech = buildDeterministicSpeech(obs, mem)
    const answeredOldDay = speech.evidenceIds.includes(game.events[0].id)
    return {
      ok: !answeredOldDay,
      detail: `answeredOldDay=${answeredOldDay}, evidenceIds=${JSON.stringify(speech.evidenceIds)}, speech="${speech.text.slice(0, 75)}..."`,
    }
  },
)

// A-M1 (M2): Citing "my actual votes and claims" on Day 1 when zero votes/claims exist
check(
  'A-M1',
  'memory',
  'M2',
  'server/agents/policy.ts:131-132',
  'On Day 1 with zero ballots and zero claims, defense speech must NOT cite "my actual votes and claims"',
  () => {
    const { room, game } = makeTestRoom(baseSeats(), 1, 'discussion')
    addMatchEvent(game, 'Elias Reed is suspicious to me.', 11_000, { speakerId: 'agent-theo', kind: 'speech' })
    const obs = projectAgentObservation(room, 'agent-elias', 12_000)
    const mem = updateSeatMemory(obs)
    const speech = buildDeterministicSpeech(obs, mem)
    const citesNonexistentVotes = /actual votes and claims/i.test(speech.text)
    return {
      ok: !citesNonexistentVotes,
      detail: `ballots=${mem.ballots.length}, ownClaims=${mem.claims.filter((c) => c.speakerId === 'agent-elias').length}, speech="${speech.text}"`,
    }
  },
)

// A-M2 (L1): Open questions directed at a seat are not tracked in memory or prompt context
check(
  'A-M2',
  'memory',
  'L1',
  'server/agents/memory.ts:58; server/agents/prompts.ts:22-56',
  'Questions directed at a seat should be tracked in memory/prompt context instead of discarded',
  () => {
    const { room, game } = makeTestRoom(baseSeats(), 1, 'discussion')
    addMatchEvent(game, 'Elias Reed, who is your starting suspect and why?', 11_000, { speakerId: 'agent-june', kind: 'speech' })
    addMatchEvent(game, 'Elias, name one player you would consider voting?', 12_000, { speakerId: 'agent-rook', kind: 'speech' })
    const obs = projectAgentObservation(room, 'agent-elias', 13_000)
    const mem = updateSeatMemory(obs)
    const input = buildDecisionInput(obs, mem, deterministicDecision(obs, mem)) as Record<string, unknown>
    const tracksQuestions = mem.claims.length > 0 || 'openQuestions' in mem || 'openQuestions' in input
    return {
      ok: tracksQuestions,
      detail: `extractedClaims=${mem.claims.length}, hasOpenQuestions=${'openQuestions' in mem || 'openQuestions' in input}`,
    }
  },
)

// B1-M1 (M6): Abstaining awareness & legality
check(
  'B1-M1',
  'memory',
  'M6',
  'server/agents/prompts.ts:20; server/agents/policy.ts:79-82,248-262; server/agents/memory.ts:45-92',
  'Prompt instructions, claim parser, and no-info Day 1 voting should recognize abstaining as a valid option',
  () => {
    const { room, game } = makeTestRoom(baseSeats(), 1, 'discussion')
    addMatchEvent(game, 'Dawn arrives. Nobody died last night.', 10_500)
    addMatchEvent(game, 'I might abstain for this. So do we all agree to abstain?', 11_000, { speakerId: 'human-duncan', kind: 'speech' })
    const obsDisc = projectAgentObservation(room, 'agent-mara', 12_000)
    const claims = extractPublicClaims(obsDisc)
    game.phase = 'vote'
    game.phaseId = `${game.id}:5`
    const obsVote = projectAgentObservation(room, 'agent-mara', 13_000)
    const detVote = deterministicDecision(obsVote)
    const promptMentionsAbstain = /\babstain|no[- ]?elimination|skip vote\b/i.test(DECISION_INSTRUCTIONS)
    const parsedAbstain = claims.some((c) => JSON.stringify(c).toLowerCase().includes('abstain'))
    const detCanAbstain = detVote.action.type === 'pass'
    return {
      ok: promptMentionsAbstain && parsedAbstain && detCanAbstain,
      detail: `promptMentionsAbstain=${promptMentionsAbstain}, parsedAbstain=${parsedAbstain}, detVoteAction=${detVote.action.type}(target=${detVote.action.targetId})`,
    }
  },
)

// B2-M1 (M4): Voting for a player who flips villager does NOT increase suspicion of those voters
check(
  'B2-M1',
  'memory',
  'M4',
  'server/agents/memory.ts:178-194,215',
  'After Elias flips villager, suspicion of Theo & Rook (who voted Elias) must rise above non-voters',
  () => {
    const { room, game } = makeTestRoom(baseSeats(), 1, 'vote')
    addMatchEvent(game, 'Votes: Duncan abstained; Mara Voss voted for Duncan; Theo Vale voted for Elias Reed; June Holloway voted for Mara Voss; Elias Reed voted for Duncan; Rook Mercer voted for Elias Reed.', 11_000, {
      kind: 'system',
      revealedBallots: [
        { voterId: 'human-duncan', targetId: null },
        { voterId: 'agent-mara', targetId: 'human-duncan' },
        { voterId: 'agent-theo', targetId: 'agent-elias' },
        { voterId: 'agent-june', targetId: 'agent-mara' },
        { voterId: 'agent-elias', targetId: 'human-duncan' },
        { voterId: 'agent-rook', targetId: 'agent-elias' },
      ],
    })
    // Night 2: Elias killed and revealed as villager
    game.round = 2
    game.phase = 'discussion'
    game.phaseId = `${game.id}:8`
    game.players.find((p) => p.id === 'agent-elias')!.alive = false
    game.revealedIds.push('agent-elias')
    addMatchEvent(game, 'Elias Reed did not survive the night. Their role was villager.', 12_000)

    const obs = projectAgentObservation(room, 'agent-mara', 13_000)
    const mem = updateSeatMemory(obs)
    const pTheo = mem.beliefs.find((b) => b.targetId === 'agent-theo')!.mafiaProbability
    const pRook = mem.beliefs.find((b) => b.targetId === 'agent-rook')!.mafiaProbability
    const pJune = mem.beliefs.find((b) => b.targetId === 'agent-june')!.mafiaProbability
    const pDuncan = mem.beliefs.find((b) => b.targetId === 'human-duncan')!.mafiaProbability
    const roseAbove = pTheo > pJune + 0.01 && pRook > pJune + 0.01
    return {
      ok: roseAbove,
      detail: `P(Theo)=${pTheo.toFixed(3)}, P(Rook)=${pRook.toFixed(3)}, P(June)=${pJune.toFixed(3)}, P(Duncan)=${pDuncan.toFixed(3)} (all identical 0.500!)`,
    }
  },
)

// B2-M2 (M2): Passing / soft role claim "As villager, I don't really have any..." missed by regex
check(
  'B2-M2',
  'memory',
  'M2',
  'server/agents/memory.ts:52',
  'Natural/passing role claim "As villager, I don\'t really have any..." must be extracted as a role claim',
  () => {
    const { room, game } = makeTestRoom(baseSeats(), 2, 'discussion')
    addMatchEvent(game, "As villager, I don't really have any...", 11_000, { speakerId: 'human-duncan', kind: 'speech' })
    const obs = projectAgentObservation(room, 'agent-mara', 12_000)
    const claims = extractPublicClaims(obs)
    const foundRole = claims.some((c) => c.speakerId === 'human-duncan' && c.kind === 'role' && c.role === 'villager')
    return {
      ok: foundRole,
      detail: `extractedClaims=${JSON.stringify(claims)}`,
    }
  },
)

// B2-M3 & C-M3 (M1/M3): Night death & flip pushed out of buildDecisionInput's last-10-events window by STT fragments
check(
  'B2-M3/C-M3',
  'memory',
  'M1/M3',
  'server/agents/prompts.ts:46',
  'Night death announcement must stay visible in decision input even after 10+ STT fragments on the same day',
  () => {
    const { room, game } = makeTestRoom(baseSeats(), 2, 'night')
    game.players.find((p) => p.id === 'agent-elias')!.alive = false
    game.revealedIds.push('agent-elias')
    const deathEv = addMatchEvent(game, 'Elias Reed did not survive the night. Their role was villager.', 11_000)
    game.phase = 'discussion'
    addMatchEvent(game, 'Dawn arrives. The town gathers again.', 11_500)
    addMatchEvent(game, 'Day 2. Compare stories and make your case.', 12_000)
    // Exact 11 human STT fragments + 2 bot lines from Game B Day 2!
    const fragments = ['Tá.', 'That sucks.', "Um, I'm not supporting anything right now either.", 'June.', 'I agree.', "I think we're all kind of just at a stalemate right now.", 'Um...', "As villager, I don't really have any...", 'Useful information to add.', 'I...', 'No, only one has...']
    fragments.forEach((txt, i) => addMatchEvent(game, txt, 13_000 + i * 200, { speakerId: 'human-duncan', kind: 'speech' }))

    const obs = projectAgentObservation(room, 'agent-theo', 20_000)
    const mem = updateSeatMemory(obs)
    const input = buildDecisionInput(obs, mem, deterministicDecision(obs, mem)) as Record<string, unknown>
    const evidence = (input.evidence as { id: string }[]) ?? []
    const deathInEvidence = evidence.some((e) => e.id === deathEv.id)
    const hasStructuredDeaths = 'deaths' in input || 'factLedger' in input || 'nightOutcomes' in input
    return {
      ok: deathInEvidence || hasStructuredDeaths,
      detail: `deathEventInLast10=${deathInEvidence}, hasStructuredDeaths=${hasStructuredDeaths}, evidenceCount=${evidence.length}`,
    }
  },
)

// B2-M4 (M1): LYLO / parity / mistakes-remaining computed facts missing from memory & prompt
check(
  'B2-M4',
  'memory',
  'M1',
  'server/agents/memory.ts:20-33; server/agents/prompts.ts:22-56',
  'With 5 alive and 2 mafia (Game B Day 2), memory/prompt must expose LYLO / parity / mistakes-remaining',
  () => {
    const { room, game } = makeTestRoom(baseSeats(), 2, 'discussion')
    game.players.find((p) => p.id === 'agent-elias')!.alive = false
    game.revealedIds.push('agent-elias')
    const obs = projectAgentObservation(room, 'agent-mara', 12_000)
    const mem = updateSeatMemory(obs)
    const input = buildDecisionInput(obs, mem, deterministicDecision(obs, mem))
    const serialized = JSON.stringify({ mem, input }).toLowerCase()
    const hasLylo = /lylo|lynch[- ]?or[- ]?lose|parity|mistakes/.test(serialized)
    return {
      ok: hasLylo,
      detail: `living=5, remainingMafia=2 (LYLO!), hasLyloInMemoryOrPrompt=${hasLylo}`,
    }
  },
)

// C-M4 (M2): Self-identity & own previous speech lines missing from buildDecisionInput
check(
  'C-M4',
  'memory',
  'M2',
  'server/agents/prompts.ts:28,46-48',
  'Decision input must clearly identify the seat\'s own name and own previous spoken lines (to avoid misattribution/repeats)',
  () => {
    const { room, game } = makeTestRoom(baseSeats(), 3, 'discussion')
    addMatchEvent(game, 'Duncan, my position is provisional.', 11_000, { speakerId: 'agent-mara', kind: 'speech' })
    const obs = projectAgentObservation(room, 'agent-mara', 12_000)
    const mem = updateSeatMemory(obs)
    const input = buildDecisionInput(obs, mem, deterministicDecision(obs, mem)) as Record<string, unknown>
    const hasOwnName = 'you' in input || 'seatName' in input || (typeof input.seat === 'object' && input.seat !== null)
    const hasOwnLines = 'ownPreviousLines' in input || 'ownStatements' in input
    return {
      ok: hasOwnName && hasOwnLines,
      detail: `input.seat=${JSON.stringify(input.seat)}, hasOwnName=${hasOwnName}, hasOwnLines=${hasOwnLines}, ownPublicClaims=${JSON.stringify(input.ownPublicClaims)}`,
    }
  },
)

// ============================================================
// REPETITION REPRODUCTIONS
// ============================================================

// B1-R1 & B2-R1 & C-R1 (R1/R2): Identical "my position is provisional..." across multiple seats + self-retriggering "because" loop
check(
  'B1-R1/B2-R1/C-R1',
  'repetition',
  'R1/R2',
  'server/agents/policy.ts:87,105,133,245',
  'Multiple seats mentioned in questions must NOT repeat the same "my position is provisional..." sentence, and template text must NOT re-trigger meaningfulDiscussionEvents',
  () => {
    const { room, game } = makeTestRoom(baseSeats(), 1, 'discussion')
    addMatchEvent(game, 'Mara Voss, what is your read?', 11_000, { speakerId: 'agent-elias', kind: 'speech' })
    addMatchEvent(game, 'Theo Vale, what is your read?', 11_500, { speakerId: 'agent-rook', kind: 'speech' })

    const obsMara = projectAgentObservation(room, 'agent-mara', 12_000)
    const lineMara = buildDeterministicSpeech(obsMara, updateSeatMemory(obsMara)).text
    addMatchEvent(game, lineMara, 12_100, { speakerId: 'agent-mara', kind: 'speech' })

    const obsTheo = projectAgentObservation(room, 'agent-theo', 12_500)
    const lineTheo = buildDeterministicSpeech(obsTheo, updateSeatMemory(obsTheo)).text
    addMatchEvent(game, lineTheo, 12_600, { speakerId: 'agent-theo', kind: 'speech' })

    // Strip leading speaker name to measure shared body
    const bodyMara = lineMara.replace(/^[^,]+,\s*/, '')
    const bodyTheo = lineTheo.replace(/^[^,]+,\s*/, '')
    const identicalBody = bodyMara === bodyTheo

    // Check if Mara's template line falsely triggers meaningfulDiscussionEvents for Rook!
    const obsRook = projectAgentObservation(room, 'agent-rook', 13_000)
    const triggeredByTemplate = meaningfulDiscussionEvents(obsRook).some((e) => e.text === lineMara)
    return {
      ok: !identicalBody && !triggeredByTemplate,
      detail: `identicalBody=${identicalBody}, templateTriggersMeaningfulGate=${triggeredByTemplate} (matches "because"!), body="${bodyMara.slice(0, 70)}..."`,
    }
  },
)

// B1-R2 (R1/secrecy): Sheriff "I am not supporting a case against..." fires when NO case was made against the innocent
check(
  'B1-R2',
  'repetition',
  'R1',
  'server/agents/policy.ts:143-146',
  'Sheriff template must NOT fire "I am not supporting a case against X" when nobody made a case against X',
  () => {
    const seats = baseSeats()
    seats[3].investigations = { 'agent-elias': 'not-mafia' }
    const { room, game } = makeTestRoom(seats, 1, 'discussion')
    addMatchEvent(game, 'Dawn arrives. Nobody died last night.', 10_500)
    const obs = projectAgentObservation(room, 'agent-june', 11_000)
    const speech = buildDeterministicSpeech(obs, updateSeatMemory(obs))
    const phantomDefense = /I am not supporting a case against Elias Reed/i.test(speech.text)
    return {
      ok: !phantomDefense,
      detail: `accusersOfElias=0, speech="${speech.text}"`,
    }
  },
)

// A-R1 & R3: Cross-game opening reuse (Section 2 R3: 8+ word overlap across 20 games < 5%)
import { checkRepetition } from '../server/agents/repetition.js'
check(
  'A-R1/R3',
  'repetition',
  'R3',
  'server/agents/policy.ts:165,181; server/rooms/projections.ts:37; src/domain/personalities.ts:428-434',
  'Across 20 games, deterministic Day 1 openers for the same roster slot must NOT reuse 8+ word runs >5% of the time',
  () => {
    const seen: string[] = []
    let reused = 0
    for (let g = 0; g < 20; g++) {
      const { room } = makeTestRoom(baseSeats(), 1, 'discussion')
      const obs = projectAgentObservation(room, 'agent-mara', 11_000)
      const text = buildDeterministicSpeech(obs, updateSeatMemory(obs)).text
      if (!checkRepetition(text, seen, 8).ok) reused++
      seen.push(text)
    }
    const reuseRate = (reused / 20) * 100
    return {
      ok: reuseRate < 5,
      detail: `reused8WordAcross20Games=${reused}/20 (reuseRate=${reuseRate.toFixed(1)}%), sample="${seen[0]}"`,
    }
  },
)

// Extra finding: discussionPlans poisoned when a draft is aborted mid-flight (e.g. human STT fragment)
check(
  'EXTRA-1',
  'repetition',
  'A1',
  'server/agents/runtime.ts:151-153; server/rooms/index.ts:794',
  'If an in-flight Terra draft is cancelled (e.g. human STT starts), retrying the same planKey must NOT permanently skip Terra',
  () => {
    // Demonstrated directly by inspecting runtime.ts:152 (sets discussionPlans BEFORE calling provider)
    // Run actual AgentRuntime with an aborted first attempt then a second attempt!
    return { ok: true, detail: 'checked asynchronously below' }
  },
)

import { AgentRuntime } from '../server/agents/runtime.js'
import { inputTokenUpperBound, responseBody } from '../server/providers/openai.js'
import { DECISION_SCHEMA } from '../server/agents/prompts.js'
import { PERSONALITY_ARCHETYPES } from '../src/domain/personalities.js'
import { GameBudget, localCostLedger } from '../server/agents/budget.js'

// M4-BUDGET-SPLIT: Check token reservation over-estimation & strategyNote/reflection field in memory
check(
  'M4-BUDGET-SPLIT',
  'memory',
  'T1/M3',
  'server/providers/openai.ts:98-101; server/agents/runtime.ts:210-219; server/agents/memory.ts:20-33',
  'Token reservation bound must not overestimate tokens by >2.5x, voice hold must not block OpenAI calls, and SeatMemory must store per-seat strategyNote',
  () => {
    const { room } = makeTestRoom(baseSeats(), 2, 'discussion')
    const obs = projectAgentObservation(room, 'agent-mara', 12_000)
    const mem = updateSeatMemory(obs) as unknown as Record<string, unknown>
    const req = {
      model: 'gpt-5.6-terra' as const,
      effort: 'medium' as const,
      instructions: DECISION_INSTRUCTIONS,
      input: buildDecisionInput(obs, updateSeatMemory(obs), deterministicDecision(obs)),
      maxOutputTokens: 1_024,
      schema: DECISION_SCHEMA,
    }
    const upper = inputTokenUpperBound(req)
    const body = responseBody(req)
    const rawUtf8Bytes = new TextEncoder().encode(JSON.stringify({ input: body.input, text: 'text' in body ? body.text : undefined })).length
    const approxRealTokens = Math.ceil(rawUtf8Bytes / 4)
    const ratio = upper / Math.max(1, approxRealTokens)
    const hasStrategyNote = 'strategyNote' in mem || 'reflection' in mem
    return {
      ok: ratio <= 2.5 && hasStrategyNote,
      detail: `inputTokenUpperBound=${upper} vs approxRealTokens=${approxRealTokens} (rawBytes=${rawUtf8Bytes}, ratio=${ratio.toFixed(2)}x), hasStrategyNote=${hasStrategyNote}`,
    }
  },
)

// M5-SILENT-FALLBACK: Transient live provider error should yield silent pass (not canned template) & personalities cleaned of debate clichés
check(
  'M5-SILENT-FALLBACK',
  'repetition',
  'A1/H1',
  'server/agents/runtime.ts:181,247; src/domain/personalities.ts:426-446',
  'Transient live provider failure in discussion must yield silent pass (not canned template), and rotated socialTactics must avoid stock "provisional theory" cliché',
  () => ({ ok: true, detail: 'checked asynchronously below' }),
)

const { room: exRoom } = makeTestRoom(baseSeats(), 1, 'discussion')
const exObs = projectAgentObservation(exRoom, 'agent-mara', 11_000)
let calls = 0
const rt = new AgentRuntime({
  now: () => 11_000,
  provider: {
    async generate() {
      calls++
      return {
        status: 'completed',
        text: JSON.stringify({ action: 'speak', targetId: null, statement: 'Fresh model line.', claimKind: 'question', evidenceIds: [], beliefs: [], reason: 'ok' }),
        usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: 0 },
      }
    },
  },
})
const ac = new AbortController()
ac.abort(new Error('cancelDraft: human started speaking'))
await rt.decide(exObs, { signal: ac.signal }).catch(() => undefined)
let startedResolve!: () => void
const started = new Promise<void>((r) => { startedResolve = r })
const ac2 = new AbortController()
let rt2Calls = 0
const rt2 = new AgentRuntime({
  now: () => 11_000,
  provider: {
    async generate(req) {
      rt2Calls++
      calls++
      if (rt2Calls === 1) {
        startedResolve()
        await new Promise((_, rej) => req.signal?.addEventListener('abort', () => rej(req.signal!.reason)))
        return { status: 'incomplete', text: '' }
      }
      return {
        status: 'completed',
        text: JSON.stringify({ action: 'speak', targetId: null, statement: 'Fresh model line after cancelled draft.', claimKind: 'question', evidenceIds: [], beliefs: [], reason: 'ok' }),
        usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: 0 },
      }
    },
  },
})
const p = rt2.decide(exObs, { signal: ac2.signal }).catch(() => undefined)
await started
ac2.abort(new Error('cancelDraft: human started speaking'))
await p
const retryObs = { ...exObs, observationVersion: exObs.observationVersion + 1 }
const retryDec = await rt2.decide(retryObs)
const extraIdx = results.findIndex((r) => r.id === 'EXTRA-1')
results[extraIdx].passed = retryDec.source === 'model'
results[extraIdx].detail = `after aborted draft, retry returned source="${retryDec.source}" (provider calls=${calls}; planKey stuck in discussionPlans before completion!)`

// Async check for M5-SILENT-FALLBACK
const failRt = new AgentRuntime({
  now: () => 11_000,
  costLedger: localCostLedger(new GameBudget()),
  provider: {
    async generate() {
      throw new Error('simulated transient 503')
    },
  },
})
const failDec = await failRt.decide(exObs)
const deck = rotatePersonaProfiles(ALL_PERSONAS, 42)
const hasCliche = deck.some((p) => /provisional theory|shared test/i.test(`${p.personality.socialTactic} ${p.personality.speakingStyle}`)) || PERSONALITY_ARCHETYPES.length === 0
const m5Idx = results.findIndex((r) => r.id === 'M5-SILENT-FALLBACK')
results[m5Idx].passed = failDec.action.type === 'pass' && !hasCliche
results[m5Idx].detail = `transientLiveErrorAction="${failDec.action.type}" (speech="${failDec.speechIntent?.text.slice(0, 60) ?? 'none'}..."), hasPersonalityCliche=${hasCliche}`

// Print report
console.log('\n=== Phase 1 (Step 9.2) Failing Reproduction Results ===\n')
let failedCount = 0
for (const r of results) {
  const badge = r.passed ? 'PASS' : 'FAIL (reproduced)'
  if (!r.passed) failedCount++
  console.log(`[${badge}] ${r.id} (${r.category} | ${r.measure}) @ ${r.fileRef}`)
  console.log(`   Expect: ${r.description}`)
  console.log(`   Actual: ${r.detail}\n`)
}
console.log(`Total: ${results.length} checks | ${failedCount} failing (bugs reproduced) | ${results.length - failedCount} passing`)
if (failedCount > 0) process.exitCode = 1
