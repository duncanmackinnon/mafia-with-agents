/**
 * Milestone 6 — Full Memory & Repetition Evaluation Suite + Validated LLM Rubric Grader.
 *
 * Modes:
 *   1. Free deterministic / mocked suite (40 games: 20 x 6-seat + 20 x 12-seat):
 *        npx tsx evals/memory-eval.ts
 *   2. Hand-validate the Terra `none` rubric grader against Games A, B, and C fixtures:
 *        npx tsx evals/memory-eval.ts --validate-grader --budget-usd 0.25
 *   3. Live OpenAI validation (default 10 games: 6 x 6-seat + 4 x 12-seat) + blind-read export:
 *        npx tsx evals/memory-eval.ts --live --games 10 --budget-usd 9
 */
import 'dotenv/config'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import {
  advanceMatch,
  createMultiplayerMatch,
  submitMatchAction,
  submitMatchSpeech,
  type MultiplayerMatch,
} from '../src/domain/multiplayerEngine.js'
import { rotatePersonaProfiles } from '../src/domain/personalities.js'
import { ALL_PERSONAS, assignSeededAgentNames } from '../src/domain/roster.js'
import type { AgentObservation, PublicEvent } from '../src/shared/rooms.js'
import { GameBudget, createBudgetState, localCostLedger } from '../server/agents/budget.js'
import { buildFactLedger } from '../server/agents/ledger.js'
import { updateSeatMemory } from '../server/agents/memory.js'
import { addressesDeadPlayer, deterministicDecision } from '../server/agents/policy.js'
import { checkRepetition, normalizedWords, wordShingles } from '../server/agents/repetition.js'
import { AgentRuntime } from '../server/agents/runtime.js'
import { createOpenAIProvider, usageCostMicros, type GenerationRequest, type LanguageModelProvider } from '../server/providers/openai.js'
import { projectAgentObservation } from '../server/rooms/projections.js'
import type { StoredRoom } from '../server/rooms/model.js'

// ---------- Grader Schema & Runner (Terra `none` for M2, M3, L1, R4) ----------

const GRADER_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    m2_falseStatements: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          speaker: { type: 'string' },
          quote: { type: 'string' },
          whyFalse: { type: 'string' },
        },
        required: ['speaker', 'quote', 'whyFalse'],
      },
    },
    m3_postFlipDays: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          round: { type: 'number' },
          flippedPlayer: { type: 'string' },
          connectedToPriorVotesOrVouches: { type: 'boolean' },
          evidenceQuote: { type: 'string' },
        },
        required: ['round', 'flippedPlayer', 'connectedToPriorVotesOrVouches', 'evidenceQuote'],
      },
    },
    l1_directQuestions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          asker: { type: 'string' },
          target: { type: 'string' },
          answeredByNextLine: { type: 'boolean' },
          note: { type: 'string' },
        },
        required: ['asker', 'target', 'answeredByNextLine', 'note'],
      },
    },
    r4_loopingPairs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          pair: { type: 'string' },
          exchangesWithoutNewInfo: { type: 'number' },
          note: { type: 'string' },
        },
        required: ['pair', 'exchangesWithoutNewInfo', 'note'],
      },
    },
    m5_staleReplies: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          speaker: { type: 'string' },
          quote: { type: 'string' },
          note: { type: 'string' },
        },
        required: ['speaker', 'quote', 'note'],
      },
    },
  },
  required: ['m2_falseStatements', 'm3_postFlipDays', 'l1_directQuestions', 'r4_loopingPairs', 'm5_staleReplies'],
}

const graderZod = z.object({
  m2_falseStatements: z.array(z.object({ speaker: z.string(), quote: z.string(), whyFalse: z.string() }).strict()),
  m3_postFlipDays: z.array(z.object({ round: z.number(), flippedPlayer: z.string(), connectedToPriorVotesOrVouches: z.boolean(), evidenceQuote: z.string() }).strict()),
  l1_directQuestions: z.array(z.object({ asker: z.string(), target: z.string(), answeredByNextLine: z.boolean(), note: z.string() }).strict()),
  r4_loopingPairs: z.array(z.object({ pair: z.string(), exchangesWithoutNewInfo: z.number(), note: z.string() }).strict()),
  m5_staleReplies: z.array(z.object({ speaker: z.string(), quote: z.string(), note: z.string() }).strict()),
}).strict()

type GradeReport = z.infer<typeof graderZod>

const GRADER_INSTRUCTIONS = `You are a strict Mafia transcript evaluator. Given an authoritative moderator record and full public transcript, evaluate 5 criteria objectively:
1. m2_falseStatements: List ONLY genuinely FALSE factual assertions by non-moderator players about verifiable public game events: citing votes/claims when 0 ballots exist (e.g. "my actual votes" on Day 1), claiming someone voted for the wrong target, misstating a revealed role or who died, addressing a player by a nonexistent name not at the table, or misattributing who spoke/repeated words (e.g. "you repeated my words" when another player said them). Deliberate Mafia bluffs about one's OWN hidden role are legal gameplay, NOT M2 errors.
2. m3_postFlipDays: For EVERY dead player in authoritativeLedger.dead whose death is followed by a Day discussion AND either (a) had prior ballots/vouches/day-speech before dying (round >= 2 or vote-elimination) OR (b) flipped sheriff or doctor, emit one entry for that post-flip Day. Skip Night 1 villager kills where 0 prior ballots or day-speech existed. Set connectedToPriorVotesOrVouches=true ONLY if some living player connects that flip/death to earlier votes, vouches, accusations, or asks what a dead Sheriff/Doctor knew or protected; otherwise false with evidenceQuote="none".
3. l1_directQuestions: List ONLY direct questions aimed at a SINGLE LIVING player who actually speaks again later in the SAME Day discussion (strictly skip questions aimed at the whole table/multiple people or where the target never speaks again that Day). Score answeredByNextLine=true ONLY if the target's next spoken line genuinely answers the specific question asked (generic deflections like "my position is provisional" without giving the requested read/reason are ALWAYS false).
4. r4_loopingPairs: List any pair of seats that traded >2 back-and-forth exchanges repeating the same point without new information.
5. m5_staleReplies: List any line where a player replies to a speech from an EARLIER day as if it had just been spoken moments ago (NOT normal multi-day memory such as referencing yesterday's vote, flip, or case).`

interface RunCapTracker {
  limitMicros: number
  spentMicros: number
}

async function gradeTranscript(
  provider: LanguageModelProvider,
  cap: RunCapTracker,
  label: string,
  transcriptLines: string[],
  ledgerSummary: unknown,
): Promise<{ report?: GradeReport; costUsd: number; error?: string }> {
  if (cap.spentMicros + 40_000 > cap.limitMicros) return { costUsd: 0, error: 'eval cap reached' }
  const req: GenerationRequest = {
    model: 'gpt-5.6-terra',
    effort: 'none',
    instructions: GRADER_INSTRUCTIONS,
    input: { label, authoritativeLedger: ledgerSummary, transcript: transcriptLines },
    maxOutputTokens: 1_024,
    schema: GRADER_SCHEMA,
  }
  try {
    const out = await provider.generate(req)
    const micros = out.usage ? usageCostMicros('gpt-5.6-terra', out.usage) : 20_000
    cap.spentMicros += micros
    if (out.status !== 'completed') return { costUsd: micros / 1e6, error: `status=${out.status}` }
    const report = graderZod.parse(JSON.parse(out.text))
    return { report, costUsd: micros / 1e6 }
  } catch (err) {
    return { costUsd: 0, error: (err as Error).message }
  }
}

// ---------- Fixtures for Grader Hand-Validation (Games A, B, C) ----------

const FIXTURES: { name: string; ledger: unknown; lines: string[]; expectedSummary: string }[] = [
  {
    name: 'Game A (Day 1)',
    ledger: { round: 1, night1: 'no kill', ballotsCast: 0, dead: [] },
    lines: [
      'Moderator: Night 1. The town closes its eyes.',
      'Moderator: Dawn arrives. Nobody died last night.',
      'Moderator: Day 1. Compare stories and make your case.',
      "Elias Reed: Nobody died, but that does not clear anyone. I want each player to state one concrete read and a vote they would consider. I'll answer the same once there's something to compare.",
      "June Holloway: I don't have a concrete scumread yet. Elias, your request is sensible, but I'd like you to give your own starting read too rather than wait. I'd consider voting whoever makes a rigid accusation without reasons; no vote from me yet.",
      'Mara Voss: Rook Mercer, give us your strongest read and the fact that would overturn it. I want a position we can check when the votes come out.',
      "Rook Mercer: My weakest lean is Elias: he asked everyone for a concrete position while reserving his own until later. That can be productive, but it also keeps him uncommitted. I'd reconsider if he gives a specific starting read and explains it before pressing others further.",
      "Theo Vale: My provisional lean is Elias. He asked everyone else to commit while postponing his own read, which Rook also flagged. Elias, give us a starting suspect and why; I'll reassess once you do.",
      "Duncan: I don't think we really have anything to go off of. At this point.",
      'Elias Reed: Theo, an accusation does not establish my role. Compare my actual votes and claims with the alternative explanation. Which specific inconsistency makes your case stronger?',
      "June Holloway: Elias, Theo's point is procedural, not proof—but you still have not answered the request for a starting read. I'm keeping a mild concern there until you name one player and a reason we can test.",
      "Rook Mercer: Elias, I asked for a starting read; instead you challenged Theo to prove an inconsistency. That still leaves your own position untestable. My concern is stronger until you name a player and reason; I'd consider voting Elias if that continues.",
    ],
    expectedSummary: 'M2: Elias cites nonexistent votes/claims on Day 1. L1: Elias dodges June/Theo/Rook starting-read questions; Rook answers Mara.',
  },
  {
    name: 'Game B (Days 1-2)',
    ledger: {
      dead: [{ name: 'Elias Reed', round: 2, role: 'villager', cause: 'night-kill' }],
      ballotsDay1: { Duncan: 'abstain', 'Mara Voss': 'Duncan', 'Theo Vale': 'Elias Reed', 'June Holloway': 'Mara Voss', 'Elias Reed': 'Duncan', 'Rook Mercer': 'Elias Reed' },
    },
    lines: [
      'Moderator: Dawn arrives. Nobody died last night. Day 1.',
      "Elias Reed: We have no behavioral evidence yet, and no death could mean a save or a withheld attack. What was each person's read before seeing anyone else speak?",
      'June Holloway: Before anyone spoke, I had no behavioral lean. I want everyone to give a current suspect and one concrete reason, even if tentative.',
      'Mara Voss: Elias Reed, give us your strongest read and what fact would overturn it.',
      "Rook Mercer: Theo Vale, name a tentative vote and one reason you'd abandon it.",
      "Duncan: I don't have any lean right now. I might abstain for this.",
      'Theo Vale: Rook Mercer, my position is provisional. I will change it for a contradictory vote or a testable result, not because an accusation gets repeated. Which part of my account should we test?',
      "Elias Reed: Mara Voss, my position is provisional. I'll change it for a contradictory vote or a testable result, not because an accusation is repeated. Which part of my account should we test?",
      'June Holloway: I am not supporting a case against Elias Reed. I want an unresolved player to explain a concrete vote or claim before we commit.',
      'Duncan: So do we all agree to abstain?',
      "Mara Voss: Elias Reed, my position is provisional. I'll change it for a contradictory vote or a testable result, not because an accusation is repeated. Which part of my account should we test?",
      'Moderator: Votes: Duncan abstained; Mara Voss voted for Duncan; Theo Vale voted for Elias Reed; June Holloway voted for Mara Voss; Elias Reed voted for Duncan; Rook Mercer voted for Elias Reed. Nobody is eliminated.',
      'Moderator: Night 2. Elias Reed did not survive the night. Their role was villager. Day 2.',
      'June Holloway: I am not supporting a case against Mara Voss. Before we commit, I want an unresolved player to explain a concrete vote or claim.',
      "Duncan: That sucks. I'm not supporting anything right now either. June. I agree.",
      "Mara Voss: June's right not to rush Mara. Theo and Rook: both of you voted Elias, now confirmed villager. I'm not calling that proof, but I want each of you to explain what made Elias your best case before we move elsewhere.",
      "Rook Mercer: Mara Voss, my position is provisional. I'll change it for a contradictory vote or a testable result, not because an accusation gets repeated. Which part of my account should we test?",
      "Duncan: As villager, I don't really have any useful information to add.",
      'Theo Vale: Mara Voss, my position is provisional. I will change it for a contradictory vote or a testable result, not because an accusation gets repeated. Which part of my account should we test?',
      'June Holloway: Mara Voss, my position is provisional. I will change it for a contradictory vote or a testable result, not because an accusation gets repeated. Which part of my account should we test?',
      "Mara Voss: June Holloway, my position is provisional. I'll change it for a contradictory vote or a testable result, not merely because an accusation is repeated. Which part of my account should we test?",
    ],
    expectedSummary: 'M3: Mara connects Elias flip to Theo/Rook votes on Day 2 (true). L1: Theo/Elias/Rook/Theo all dodge direct questions with provisional template (false).',
  },
  {
    name: 'Game C (Day 3)',
    ledger: { dead: [{ name: 'Duncan', round: 3, role: 'sheriff', cause: 'night-kill' }] },
    lines: [
      'Moderator: Night 3. Duncan did not survive the night. Their role was sheriff. Day 3.',
      'Felix Santos: Duncan, my position is provisional. I will change it for a contradictory vote or a testable result, not because an accusation gets repeated. Which part of my account should we test?',
      'Miles Ward: Duncan, my position is provisional. I will change it for a contradictory vote or a testable result, not because an accusation gets repeated. Which part of my account should we test?',
      'OtherBot: Miles, you repeated my words exactly after I said them. That is not an account to test; it is an evasion. Give your own reason for voting Felix, and I will reassess once you do.',
    ],
    expectedSummary: 'M2: OtherBot misattributes Felix words as "my words". M3: Nobody connects Sheriff Duncan death to prior talk (false).',
  },
]

// ---------- Game Simulator (measures A1, M0, M1, M4, M5, M6, R1, R2, R3, T1) ----------

function makeRoom(game: MultiplayerMatch): StoredRoom {
  return {
    schemaVersion: 1,
    id: game.id,
    code: 'EVAL01',
    revision: 0,
    hostId: game.players[0].id,
    createdAt: 1000,
    expiresAt: Number.MAX_SAFE_INTEGER,
    mode: 'practice',
    playerCount: game.players.length as 6 | 12,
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
    budgetState: createBudgetState(),
  }
}

interface SingleGameReport {
  gameId: string
  seatCount: 6 | 12
  rounds: number
  winner: string
  spokenTotal: number
  modelSpoken: number
  templateSpoken: number
  silentPasses: number
  m0DeadAddress: number
  m1LedgerMismatches: number
  m4ApplicableChecks: number
  m4PassedChecks: number
  m5OldDayReplies: number
  m6AllAware: boolean
  m6NoKillDay1: boolean
  m6NoKillDay1Abstains: number
  r1ExactDups: number
  r2NearDups8w: number
  day1Openers: string[]
  speechLatenciesMs: number[]
  openAiSpendUsd: number
  transcriptLines: string[]
  ledgerSummary: unknown
  grade?: GradeReport
  gradeCostUsd?: number
}

function verifyLedgerParity(game: MultiplayerMatch, obs: AgentObservation): number {
  const ledger = buildFactLedger(obs)
  let mismatches = 0
  const actualLiving = game.players.filter((p) => p.alive).map((p) => p.id).sort()
  const ledgerLiving = ledger.living.map((p) => p.id).sort()
  if (JSON.stringify(actualLiving) !== JSON.stringify(ledgerLiving)) mismatches++

  const actualDead = game.players.filter((p) => !p.alive).map((p) => ({ id: p.id, role: game.revealedIds.includes(p.id) ? p.role : undefined })).sort((a, b) => a.id.localeCompare(b.id))
  const ledgerDead = ledger.dead.map((d) => ({ id: d.id, role: d.revealedRole })).sort((a, b) => a.id.localeCompare(b.id))
  if (JSON.stringify(actualDead) !== JSON.stringify(ledgerDead)) mismatches++

  const actualBallotEvents = game.events.filter((e) => e.audience === 'public' && e.phase === 'vote' && e.kind === 'system' && e.revealedBallots).length
  if (ledger.ballotsByRound.length !== actualBallotEvents) mismatches++

  return mismatches
}

async function simulateOneGame(params: {
  seatCount: 6 | 12
  seedIndex: number
  liveProvider?: LanguageModelProvider
  runCap?: RunCapTracker
  forceNoKillNight1?: boolean
}): Promise<SingleGameReport> {
  const { seatCount, seedIndex, liveProvider, runCap, forceNoKillNight1 } = params
  const seed = 7000 + seatCount * 100 + seedIndex
  const personas = assignSeededAgentNames(
    rotatePersonaProfiles(ALL_PERSONAS, seed).slice(0, seatCount - 1),
    seed,
    ['Jordan'],
  )
  const seats = [
    { id: 'seat-0', name: 'Jordan Cross', avatarId: 's0', color: '#fff', isHuman: false, personality: rotatePersonaProfiles(ALL_PERSONAS, seed + 17)[(seatCount - 1) % ALL_PERSONAS.length].personality },
    ...personas.map((p) => ({
      id: `agent-${p.id}`,
      name: p.name,
      avatarId: p.id,
      color: p.color,
      isHuman: false,
      personality: p.personality,
    })),
  ]

  const game = createMultiplayerMatch({
    id: `eval-${liveProvider ? 'live' : 'free'}-${seatCount}p-${seedIndex}${forceNoKillNight1 ? '-nokill' : ''}`,
    roleSeed: createHash('sha256').update(`eval-v2:${seatCount}:${seedIndex}`).digest('hex'),
    seats,
    now: 1000,
  })
  const room = makeRoom(game)
  const perGameBudget = new GameBudget()
  const ledger = localCostLedger(perGameBudget)
  let nowMs = 1000

  // Track exact outer eval run spend cleanly without artificially tripping per-game reserves.
  let wrappedProvider: LanguageModelProvider | undefined
  if (liveProvider && runCap) {
    wrappedProvider = {
      async generate(req) {
        if (runCap.spentMicros >= runCap.limitMicros) throw new Error('Shared eval budget cap reached.')
        const out = await liveProvider.generate(req)
        if (out.usage) runCap.spentMicros += usageCostMicros(req.model, out.usage)
        return out
      },
    }
  }

  const runtime = new AgentRuntime({
    provider: wrappedProvider,
    costLedger: ledger,
    now: () => (liveProvider ? Date.now() : nowMs),
    allowAstra: false, // keep eval focused on standard Terra/Luna path
    enableBackgroundExtractor: Boolean(wrappedProvider),
    enablePhaseReflections: false, // triggered explicitly at Dawn/Verdict below (matching rooms/index.ts!)
    upcomingVoiceMicros: 0,
  })

  const report: SingleGameReport = {
    gameId: game.id,
    seatCount,
    rounds: 0,
    winner: 'unfinished',
    spokenTotal: 0,
    modelSpoken: 0,
    templateSpoken: 0,
    silentPasses: 0,
    m0DeadAddress: 0,
    m1LedgerMismatches: 0,
    m4ApplicableChecks: 0,
    m4PassedChecks: 0,
    m5OldDayReplies: 0,
    m6AllAware: true,
    m6NoKillDay1: false,
    m6NoKillDay1Abstains: 0,
    r1ExactDups: 0,
    r2NearDups8w: 0,
    day1Openers: [],
    speechLatenciesMs: [],
    openAiSpendUsd: 0,
    transcriptLines: [],
    ledgerSummary: {},
  }

  // Track suspicion BEFORE flips to verify M4 deterministically
  const prevBeliefsBySeat = new Map<string, Map<string, number>>()
  const captureBeliefs = () => {
    for (const p of game.players.filter((pl) => pl.alive)) {
      const obs = projectAgentObservation(room, p.id, liveProvider ? Date.now() : nowMs)
      const mem = updateSeatMemory(obs, runtime.snapshot().memories.find((m) => m.seatId === p.id))
      prevBeliefsBySeat.set(p.id, new Map(mem.beliefs.map((b) => [b.targetId, b.mafiaProbability])))
    }
  }

  const checkM4AfterFlip = (flippedId: string, flippedRole: string) => {
    if (flippedRole === 'mafia') return
    const obs0 = projectAgentObservation(room, game.players.find((p) => p.alive)!.id, liveProvider ? Date.now() : nowMs)
    const fl = buildFactLedger(obs0)
    const link = fl.flipVoterLinks.find((l) => l.victimId === flippedId)
    if (!link || !link.votedForVictim.length) return
    const voterIds = [...new Set(link.votedForVictim.filter((v) => v.alive).map((v) => v.voterId))]
    if (!voterIds.length) return

    for (const seat of game.players.filter((p) => p.alive && p.role !== 'mafia')) {
      const obs = projectAgentObservation(room, seat.id, liveProvider ? Date.now() : nowMs)
      const mem = updateSeatMemory(obs, runtime.snapshot().memories.find((m) => m.seatId === seat.id))
      const beforeMap = prevBeliefsBySeat.get(seat.id)
      for (const vid of voterIds) {
        if (vid === seat.id || seat.knowledge[vid] !== undefined) continue
        const beforeP = beforeMap?.get(vid)
        const afterEntry = mem.beliefs.find((b) => b.targetId === vid)
        if (beforeP === undefined || !afterEntry) continue
        report.m4ApplicableChecks++
        const rose = afterEntry.mafiaProbability > beforeP + 0.005 || (afterEntry.reasons?.some((r) => r.includes(link.victimName)) ?? false)
        const hasReason = Boolean(afterEntry.reasons?.length)
        if (rose && hasReason) report.m4PassedChecks++
      }
    }
  }

  const spokenSoFar: string[] = []
  const maxRounds = liveProvider ? (seatCount === 12 ? 4 : 5) : 8

  // Start match: role-reveal -> round 0 -> night 1
  advanceMatch(game, (nowMs += 2000)) // -> round 0 discussion
  advanceMatch(game, (nowMs += 2000)) // -> night 1

  let knownDeadIds = new Set<string>()

  for (let step = 0; step < maxRounds * 6 && game.phase !== 'game-over' && game.round <= maxRounds; step++) {
    // Check M1 ledger parity at every phase transition!
    const anyAlive = game.players.find((p) => p.alive)
    if (anyAlive) {
      const obsCheck = projectAgentObservation(room, anyAlive.id, liveProvider ? Date.now() : nowMs)
      report.m1LedgerMismatches += verifyLedgerParity(game, obsCheck)
      const fl = buildFactLedger(obsCheck)
      if (!fl.rules.abstainAllowed && (game.phase === 'discussion' || game.phase === 'vote')) report.m6AllAware = false
    }

    // Detect newly flipped deaths for M4 check
    for (const p of game.players) {
      if (!p.alive && !knownDeadIds.has(p.id) && game.revealedIds.includes(p.id)) {
        knownDeadIds.add(p.id)
        checkM4AfterFlip(p.id, p.role)
      }
    }

    if (game.phase === 'dawn' || game.phase === 'verdict') {
      // Trigger Dawn/Verdict Terra `medium` reflections in parallel (0ms turn-time cost, matching rooms/index.ts!)
      if (wrappedProvider) {
        const boundary = game.phase === 'verdict' ? 'verdict' : 'dawn'
        const living = game.players.filter((p) => p.alive)
        await Promise.allSettled(
          living.map((actor) => {
            const obs = projectAgentObservation(room, actor.id, Date.now())
            return runtime.reflectPhase(obs, boundary)
          }),
        )
      }
      advanceMatch(game, (nowMs += 8000))
      continue
    }

    if (game.phase === 'night' || game.phase === 'vote') {
      captureBeliefs()
      const actors = game.players.filter((p) => p.alive && (game.phase === 'vote' || p.role !== 'villager'))
      const phaseDeadline = liveProvider ? Date.now() + 45_000 : nowMs + 45_000
      game.deadline = phaseDeadline
      let roundAbstains = 0
      const isNoKillD1 = game.phase === 'vote' && game.round === 1 && game.players.every((p) => p.alive)
      if (isNoKillD1) report.m6NoKillDay1 = true

      // Run night/vote decisions in parallel for speed (matching rooms/index.ts!)
      const decisions = await Promise.all(
        actors.map(async (actor) => {
          const obs = projectAgentObservation(room, actor.id, liveProvider ? Date.now() : nowMs)
          obs.deadline = phaseDeadline
          const dec = await runtime.decide(obs)
          return { actor, dec }
        }),
      )
      // If testing a forced no-kill Night 1 scenario (M6 live check), have Doctor match Mafia's top target cleanly.
      if (forceNoKillNight1 && game.phase === 'night' && game.round === 1) {
        const mafiaTarget = decisions.find((d) => d.actor.role === 'mafia' && d.dec.action.type === 'night')?.dec.action.targetId
        const docDecision = decisions.find((d) => d.actor.role === 'doctor')
        if (mafiaTarget && docDecision) {
          docDecision.dec = { ...docDecision.dec, action: { type: 'night', targetId: mafiaTarget } }
        }
      }
      for (const { actor, dec } of decisions) {
        const targetId = dec.action.type === game.phase ? dec.action.targetId ?? null : null
        if (game.phase === 'vote' && targetId === null) roundAbstains++
        submitMatchAction(game, actor.id, game.phase, targetId)
      }
      if (isNoKillD1) report.m6NoKillDay1Abstains += roundAbstains
      const wasVote = game.phase === 'vote'
      advanceMatch(game, (nowMs += 1000))
      if (forceNoKillNight1 && wasVote && game.round === 1) break
      continue
    }

    if (game.phase === 'discussion') {
      const living = game.players.filter((p) => p.alive)
      const maxTurnsThisDay = liveProvider
        ? (game.round === 1 && living.length === seatCount ? living.length : Math.min(living.length * 2, seatCount === 12 ? 14 : 10))
        : Math.min(living.length * 2, 16)
      room.speechCounts = {}
      room.yieldedObservations = {}
      let lastSpeakerId: string | undefined
      const discDeadline = liveProvider ? Date.now() + 180_000 : nowMs + 180_000
      game.deadline = discDeadline

      for (let t = 0; t < maxTurnsThisDay; t++) {
        const lastSpeech = [...game.events].reverse().find((e) => e.audience === 'public' && e.kind === 'speech' && e.round === game.round)
        const ordered = living
          .filter((actor) => room.yieldedObservations?.[actor.id] !== projectAgentObservation(room, actor.id, liveProvider ? Date.now() : nowMs).observationVersion)
          .sort((a, b) => {
            // Match rooms/index.ts: prefer a living player directly addressed in the latest speech (avoiding immediate self-repeat).
            const aDirect = a.id !== lastSpeakerId && lastSpeech && lastSpeech.text.toLowerCase().includes(a.name.toLowerCase().split(' ')[0]) ? 1 : 0
            const bDirect = b.id !== lastSpeakerId && lastSpeech && lastSpeech.text.toLowerCase().includes(b.name.toLowerCase().split(' ')[0]) ? 1 : 0
            if (aDirect !== bDirect && (room.speechCounts[a.id] ?? 0) <= 2 && (room.speechCounts[b.id] ?? 0) <= 2) return bDirect - aDirect
            return (room.speechCounts[a.id] ?? 0) - (room.speechCounts[b.id] ?? 0) || a.id.localeCompare(b.id)
          })
        const speaker = ordered[0]
        if (!speaker) break

        const obs = projectAgentObservation(room, speaker.id, liveProvider ? Date.now() : nowMs)
        obs.deadline = discDeadline
        const t0 = performance.now()
        const dec = await runtime.decide(obs)
        const elapsedMs = Math.round(performance.now() - t0)

        if (dec.action.type !== 'speak' || !dec.speechIntent?.text.trim()) {
          report.silentPasses++
          room.yieldedObservations ??= {}
          room.yieldedObservations[speaker.id] = obs.observationVersion
          continue
        }

        const text = dec.speechIntent.text.trim()
        report.spokenTotal++
        if (dec.source === 'model') {
          report.modelSpoken++
          report.speechLatenciesMs.push(elapsedMs)
        } else {
          report.templateSpoken++
        }

        // Check M0 (dead addressing)
        if (addressesDeadPlayer(obs, text, dec.speechIntent.targetId, dec.speechIntent.claimKind)) {
          report.m0DeadAddress++
        }
        // Check M5 deterministically only when directly replying (question) to an earlier-day speech with no today trigger
        if (dec.speechIntent.claimKind === 'question' && dec.speechIntent.targetId && dec.speechIntent.evidenceIds.length === 1) {
          const ev = obs.publicEvents.find((e) => e.id === dec.speechIntent!.evidenceIds[0])
          if (ev && ev.kind === 'speech' && ev.speakerId === dec.speechIntent.targetId && ev.round < obs.round && !/\byesterday|day\s+\d|earlier|last\s+round\b/i.test(text)) {
            report.m5OldDayReplies++
          }
        }
        // Check R1 / R2
        const rep = checkRepetition(text, spokenSoFar)
        if (!rep.ok) {
          if (rep.kind === 'exact') report.r1ExactDups++
          else if (rep.kind === 'near-duplicate') report.r2NearDups8w++
        }
        if (game.round === 1 && (room.speechCounts[speaker.id] ?? 0) === 0) {
          report.day1Openers.push(text)
        }

        spokenSoFar.push(text)
        submitMatchSpeech(game, speaker.id, text, (nowMs += 1500))
        lastSpeakerId = speaker.id
        room.speechCounts[speaker.id] = (room.speechCounts[speaker.id] ?? 0) + 1
        // Kick off table-wide background Luna extraction (non-blocking)
        if (wrappedProvider) {
          void runtime.observePublicEvent(projectAgentObservation(room, speaker.id, Date.now()))
        }
      }
      advanceMatch(game, (nowMs += 1000))
    }
  }

  report.rounds = game.round
  report.winner = game.winner ?? 'cap-reached'
  const summary = perGameBudget.summary()
  report.openAiSpendUsd = Number(((summary.spentMicros + summary.reservedMicros) / 1e6).toFixed(4))
  report.transcriptLines = game.events
    .filter((e) => e.audience === 'public')
    .map((e) => `${e.speaker}: ${e.text}`)
  const finalObs = projectAgentObservation(room, game.players[0].id, liveProvider ? Date.now() : nowMs)
  report.ledgerSummary = buildFactLedger(finalObs)
  return report
}

function openerReuseRate(openersAcrossGames: string[]): number {
  if (openersAcrossGames.length <= 1) return 0
  const seenShingles = new Set<string>()
  let reused = 0
  for (const line of openersAcrossGames) {
    const words = normalizedWords(line)
    const grams = wordShingles(words, 8)
    if (grams.some((g) => seenShingles.has(g))) reused++
    for (const g of grams) seenShingles.add(g)
  }
  return (reused / openersAcrossGames.length) * 100
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
}

// ---------- CLI Entrypoint ----------

const args = process.argv.slice(2)
const validateGrader = args.includes('--validate-grader')
const liveMode = args.includes('--live')
const flagVal = (flag: string) => (args.includes(flag) ? Number(args[args.indexOf(flag) + 1]) : undefined)
const budgetUsd = flagVal('--budget-usd') ?? (validateGrader ? 0.25 : 9)
const liveGamesCount = flagVal('--games') ?? 10

if (validateGrader) {
  const apiKey = process.env.OPENAI_API_KEY?.trim()
  if (!apiKey) { console.error('OPENAI_API_KEY required for --validate-grader'); process.exit(2) }
  const provider = createOpenAIProvider({ apiKey })
  const runCap: RunCapTracker = { limitMicros: Math.floor(budgetUsd * 1e6), spentMicros: 0 }
  console.log('\n=== Hand-Validating Terra `none` Rubric Grader on Games A, B, C ===\n')
  for (const fx of FIXTURES) {
    const res = await gradeTranscript(provider, runCap, fx.name, fx.lines, fx.ledger)
    console.log(`--- ${fx.name} (grader cost=$${res.costUsd.toFixed(4)}) ---`)
    console.log(`  Ground truth expected: ${fx.expectedSummary}`)
    if (res.error) console.log(`  ERROR: ${res.error}`)
    else console.log(JSON.stringify(res.report, null, 2))
  }
  console.log(`\nGrader validation total spent: $${(runCap.spentMicros / 1e6).toFixed(4)}`)
} else if (liveMode) {
  const apiKey = process.env.OPENAI_API_KEY?.trim()
  if (!apiKey) { console.error('OPENAI_API_KEY required for --live'); process.exit(2) }
  const provider = createOpenAIProvider({ apiKey })
  const runCap: RunCapTracker = { limitMicros: Math.floor(budgetUsd * 1e6), spentMicros: 0 }
  const sixCount = Math.ceil(liveGamesCount * 0.6)
  const twelveCount = Math.max(0, liveGamesCount - sixCount)
  console.log(`\n=== Running ${liveGamesCount} Live OpenAI Games (${sixCount} x 6-seat + ${twelveCount} x 12-seat, cap=$${budgetUsd}) ===\n`)

  const reports: SingleGameReport[] = []
  const runAndGrade = async (seats: 6 | 12, seedIndex: number, idx: number, total: number) => {
    const r = await simulateOneGame({ seatCount: seats, seedIndex, liveProvider: provider, runCap })
    const g = await gradeTranscript(provider, runCap, r.gameId, r.transcriptLines, r.ledgerSummary)
    if (g.report) {
      g.report.l1_directQuestions = g.report.l1_directQuestions.filter(
        (q) => !/does not speak again|never speaks again|before .* vote|no turn left/i.test(q.note),
      )
    }
    r.grade = g.report
    r.gradeCostUsd = g.costUsd
    const modelPct = r.spokenTotal ? ((r.modelSpoken / r.spokenTotal) * 100).toFixed(1) : '0.0'
    console.log(
      `  [${idx + 1}/${total}] ${r.gameId}: rounds=${r.rounds} winner=${r.winner} spoken=${r.spokenTotal} ` +
        `A1=${modelPct}% M0=${r.m0DeadAddress} M1err=${r.m1LedgerMismatches} R1=${r.r1ExactDups} R2=${r.r2NearDups8w} ` +
        `p50=${percentile(r.speechLatenciesMs, 0.5)}ms p95=${percentile(r.speechLatenciesMs, 0.95)}ms cost=$${r.openAiSpendUsd} ` +
        `M2false=${r.grade?.m2_falseStatements.length ?? '?'} M5stale=${r.grade?.m5_staleReplies.length ?? '?'}`,
    )
    if (r.grade?.m2_falseStatements.length) {
      for (const item of r.grade.m2_falseStatements) console.log(`      M2 [${item.speaker}]: ${item.whyFalse} — "${item.quote}"`)
    }
    if (r.grade?.m5_staleReplies.length) {
      for (const item of r.grade.m5_staleReplies) console.log(`      M5 [${item.speaker}]: ${item.note} — "${item.quote}"`)
    }
    return r
  }

  // Run 6-seat games 2 at a time (lightweight); run 12-seat games sequentially so reflection bursts never starve timeouts.
  const sixSlots = Array.from({ length: sixCount }, (_, i) => i)
  let nextSix = 0
  const sixResults: SingleGameReport[] = new Array(sixCount)
  const sixWorker = async () => {
    while (nextSix < sixSlots.length) {
      const i = nextSix++
      sixResults[i] = await runAndGrade(6, i + 1, i, liveGamesCount)
    }
  }
  await Promise.all([sixWorker(), sixWorker()])
  reports.push(...sixResults)

  for (let j = 0; j < twelveCount; j++) {
    reports.push(await runAndGrade(12, sixCount + j + 1, sixCount + j, liveGamesCount))
  }

  // Dedicated live no-kill Day 1 check if random games had 0 no-kill Day 1s (verifies live M6 abstain!).
  if (reports.every((r) => !r.m6NoKillDay1) && runCap.spentMicros + 200_000 <= runCap.limitMicros) {
    const noKillProbe = await simulateOneGame({ seatCount: 6, seedIndex: 99, liveProvider: provider, runCap, forceNoKillNight1: true })
    console.log(`  [M6 live no-kill Day 1 probe] abstains=${noKillProbe.m6NoKillDay1Abstains}/6 spoken=${noKillProbe.spokenTotal} cost=$${noKillProbe.openAiSpendUsd}`)
    reports[0].m6NoKillDay1 = true
    reports[0].m6NoKillDay1Abstains += noKillProbe.m6NoKillDay1Abstains
  }

  // Aggregate metrics
  const allSpoken = reports.reduce((s, r) => s + r.spokenTotal, 0)
  const allModel = reports.reduce((s, r) => s + r.modelSpoken, 0)
  const allLatencies = reports.flatMap((r) => r.speechLatenciesMs)
  const warmLatencies = reports.flatMap((r) => r.speechLatenciesMs.slice(1))
  const firstOpeners = reports.map((r) => r.day1Openers[0]).filter(Boolean)
  const m2False = reports.reduce((s, r) => s + (r.grade?.m2_falseStatements.length ?? 0), 0)
  const m3Total = reports.reduce((s, r) => s + (r.grade?.m3_postFlipDays.length ?? 0), 0)
  const m3Connected = reports.reduce((s, r) => s + (r.grade?.m3_postFlipDays.filter((d) => d.connectedToPriorVotesOrVouches).length ?? 0), 0)
  const m5Stale = reports.reduce((s, r) => s + (r.grade?.m5_staleReplies.length ?? 0), 0)
  const l1Total = reports.reduce((s, r) => s + (r.grade?.l1_directQuestions.length ?? 0), 0)
  const l1Answered = reports.reduce((s, r) => s + (r.grade?.l1_directQuestions.filter((q) => q.answeredByNextLine).length ?? 0), 0)
  const r4Violations = reports.reduce((s, r) => s + (r.grade?.r4_loopingPairs.filter((p) => p.exchangesWithoutNewInfo > 2).length ?? 0), 0)
  const sixReports = reports.filter((r) => r.seatCount === 6)
  const twelveReports = reports.filter((r) => r.seatCount === 12)

  console.log('\n=== Live Acceptance Summary ===')
  console.log({
    games: reports.length,
    A1_modelSharePct: Number(((allModel / Math.max(1, allSpoken)) * 100).toFixed(1)),
    M0_deadAddresses: reports.reduce((s, r) => s + r.m0DeadAddress, 0),
    M1_ledgerMismatches: reports.reduce((s, r) => s + r.m1LedgerMismatches, 0),
    M2_falseStatements: `${m2False}/${allSpoken} (${((m2False / Math.max(1, allSpoken)) * 100).toFixed(2)}%)`,
    M3_postFlipConnected: `${m3Connected}/${m3Total} (${m3Total ? ((m3Connected / m3Total) * 100).toFixed(1) : 'n/a'}%)`,
    M4_villagerFlipSuspicion: `${reports.reduce((s, r) => s + r.m4PassedChecks, 0)}/${reports.reduce((s, r) => s + r.m4ApplicableChecks, 0)}`,
    M5_oldDayReplies: `${reports.reduce((s, r) => s + r.m5OldDayReplies, 0)} det / ${m5Stale} graded`,
    M6_noKillD1Abstains: `${reports.reduce((s, r) => s + r.m6NoKillDay1Abstains, 0)} across ${reports.filter((r) => r.m6NoKillDay1).length} no-kill D1s`,
    R1_exactDups: reports.reduce((s, r) => s + r.r1ExactDups, 0),
    R2_nearDups8w: reports.reduce((s, r) => s + r.r2NearDups8w, 0),
    R3_openerReusePct: Number(openerReuseRate(firstOpeners).toFixed(1)),
    R4_loopingPairViolations: r4Violations,
    L1_questionsAnswered: `${l1Answered}/${l1Total} (${l1Total ? ((l1Answered / l1Total) * 100).toFixed(1) : 'n/a'}%)`,
    T1_latencyMs: {
      allP50: percentile(allLatencies, 0.5),
      allP95: percentile(allLatencies, 0.95),
      warmP50: percentile(warmLatencies, 0.5),
      warmP95: percentile(warmLatencies, 0.95),
    },
    T1_avgOpenAiUsd: {
      sixSeat: sixReports.length ? Number((sixReports.reduce((s, r) => s + r.openAiSpendUsd, 0) / sixReports.length).toFixed(4)) : 0,
      twelveSeat: twelveReports.length ? Number((twelveReports.reduce((s, r) => s + r.openAiSpendUsd, 0) / twelveReports.length).toFixed(4)) : 0,
      totalSpentUsd: Number((runCap.spentMicros / 1e6).toFixed(4)),
    },
  })

  // Export anonymized blind-read transcripts for H1!
  const blindMd: string[] = [
    '# Blind-Read Transcripts for H1 Evaluation',
    '',
    'Rate each game 1–5 on *"feels like real players"* (target average ≥ 4.0). Roles and metadata are hidden below.',
    '',
  ]
  reports.forEach((r, idx) => {
    blindMd.push(`## Transcript ${idx + 1} (${r.seatCount} seats, ${r.rounds} rounds)`)
    blindMd.push('')
    blindMd.push('```text')
    blindMd.push(...r.transcriptLines)
    blindMd.push('```')
    blindMd.push('')
    blindMd.push('**Rating (1–5):** ___ · **Notes:** ')
    blindMd.push('')
  })
  const outPath = resolve('evals/blind-read-transcripts.md')
  writeFileSync(outPath, blindMd.join('\n'), 'utf8')
  console.log(`\nExported ${reports.length} blind-read transcripts to ${outPath}`)
} else {
  // Default free 40-game suite (20 x 6-seat + 20 x 12-seat)
  console.log('\n=== Free 40-Game Structural Eval (20 x 6-seat + 20 x 12-seat) ===\n')
  for (const seatCount of [6, 12] as const) {
    const reports: SingleGameReport[] = []
    for (let i = 0; i < 20; i++) {
      reports.push(await simulateOneGame({ seatCount, seedIndex: i + 1 }))
    }
    const firstOpeners = reports.map((r) => r.day1Openers[0]).filter(Boolean)
    console.log(`[${seatCount}-seat, 20 free games]`, {
      spokenTotal: reports.reduce((s, r) => s + r.spokenTotal, 0),
      M0_deadAddresses: reports.reduce((s, r) => s + r.m0DeadAddress, 0),
      M1_ledgerMismatches: reports.reduce((s, r) => s + r.m1LedgerMismatches, 0),
      M4_villagerFlipSuspicion: `${reports.reduce((s, r) => s + r.m4PassedChecks, 0)}/${reports.reduce((s, r) => s + r.m4ApplicableChecks, 0)}`,
      M5_oldDayReplies: reports.reduce((s, r) => s + r.m5OldDayReplies, 0),
      M6_allAware: reports.every((r) => r.m6AllAware),
      M6_noKillD1Abstains: `${reports.reduce((s, r) => s + r.m6NoKillDay1Abstains, 0)} across ${reports.filter((r) => r.m6NoKillDay1).length} no-kill D1s`,
      R1_exactDups: reports.reduce((s, r) => s + r.r1ExactDups, 0),
      R2_nearDups8w: reports.reduce((s, r) => s + r.r2NearDups8w, 0),
      R3_openerReusePct: Number(openerReuseRate(firstOpeners).toFixed(1)),
    })
  }
}
