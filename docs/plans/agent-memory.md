# Phase 2 Plan — Give the Mafia Bots Real Memory and Stop the Repetition

**Status:** Phase 2 implemented & validated (Milestones M1–M6 complete; 548/548 tests passing, 16/16 repros passing, 40 free + 10 live OpenAI games run, 10 blind-read transcripts exported to [blind-read-transcripts.md](../../evals/blind-read-transcripts.md) for Duncan's H1 review).  
**Design decisions source of truth:** [agent-memory-decisions.md](agent-memory-decisions.md) (C2-1..C2-3, C3-1..C3-5, C4-1..C4-2, P2-1..P2-2).  
**Diagnostic & verification scripts:** [measure-paths.ts](../../scratch/measure-paths.ts), [live-openai-probe.ts](../../scratch/live-openai-probe.ts), [probe-speech-latency.ts](../../scratch/probe-speech-latency.ts), [probe-lean-speech.ts](../../scratch/probe-lean-speech.ts), [day1-math.ts](../../scratch/day1-math.ts), [memory-repetition.repro.ts](../../evals/memory-repetition.repro.ts), [memory-eval.ts](../../evals/memory-eval.ts).

---

## 1. Diagnosis Findings (Steps 9.1 & 9.2)

### 1.1 Measured generation-path share

#### A. Real transcripts (Games A, B, C — 25 bot lines)

Replayed through the real `updateSeatMemory`, `deterministicDecision`, `buildDeterministicSpeech`, and `meaningfulDiscussionEvents` pipeline ([measure-paths.ts](../../scratch/measure-paths.ts)):

| Game | Bot lines | Terra plan | Luna-reworded template | Raw deterministic template | Non-Terra share |
|---|---:|---:|---:|---:|---:|
| Game A (Day 1) | 8 | 6 (75.0%) | 1 (12.5%) | 1 (12.5%) | **25.0%** |
| Game B (Days 1–2) | 14 | 3 (21.4%) | 7 (50.0%) | 4 (28.6%) | **78.6%** |
| Game C (Day 3) | 3 | 1 (33.3%) | 0 (0.0%) | 2 (66.7%) | **66.7%** |
| **Total** | **25** | **10 (40.0%)** | **8 (32.0%)** | **7 (28.0%)** | **60.0%** |

All 15 non-Terra lines had `planKeyChanged === true` (9 of them were the seat's very first turn of that day).

#### B. Simulated whole games (20 × 6-seat + 20 × 12-seat per profile = 120 games)

| Profile | Seats | Spoken (passes) | Terra | Luna-reword | Raw template | Degraded | Avg OpenAI / Voice |
|---|---:|---|---:|---:|---:|---:|---|
| P1: Ideal mock provider, no voice charges | 6 | 291 (82) | 100.0% | 0.0% | 0.0% | 0/20 | \$0.15 / \$0.00 |
| | 12 | 1,356 (719) | 100.0% | 0.0% | 0.0% | 0/20 | \$0.76 / \$0.00 |
| P2: Ideal mock provider + shared \$3 voice ledger | 6 | 226 (41) | 100.0% | 0.0% | 0.0% | 0/20 | \$0.12 / \$0.48 |
| | 12 | 1,275 (675) | 86.2% | 11.4% | 2.4% | **16/20** | \$0.66 / **\$1.66** |
| P3: Realistic live hiccups (25% fail/invalid + 15% STT cancel) + voice | 6 | 286 (48) | 59.4% | 36.7% | 3.8% | 0/20 | \$0.21 / \$0.57 |
| | 12 | 1,314 (566) | 43.5% | 49.6% | 6.8% | **14/20** | \$0.87 / **\$1.60** |

Input byte bounds (`inputTokenUpperBound`) stayed below the 16,000-byte cap across all 120 simulated games (max 7,818 bytes in 6-seat; max 11,165 bytes in 12-seat).

#### C. Live OpenAI probe measurements

Executed against the real OpenAI Responses API via `createOpenAIProvider` ([live-openai-probe.ts](../../scratch/live-openai-probe.ts), [probe-speech-latency.ts](../../scratch/probe-speech-latency.ts)):

| Probe | Model / effort | First token | Total latency | Reserved vs. actual cost | Quality & validity |
|---|---|---:|---:|---:|---|
| Game B D1 Mara | `gpt-5.6-terra` / `medium` | — | 5,115 ms | \$0.0246 vs. **\$0.0051** | Completed, valid, 40w, sharp |
| Game B D2 Rook | `gpt-5.6-terra` / `medium` | — | 4,630 ms | \$0.0255 vs. **\$0.0058** | Completed, valid, 42w, sharp |
| Game C D3 Felix | `gpt-5.6-terra` / `medium` | — | 4,788 ms | \$0.0236 vs. **\$0.0045** | Completed, valid, 41w, noted Duncan died |
| Game B D2 Luna reword | `gpt-5.6-luna` / `none` | — | 934 ms | <\$0.0005 | **Returned template verbatim character-for-character** |
| Game B D2 Rook (split speech) | `gpt-5.6-terra` / `none` | **1,364 ms** | **2,292 ms** | **\$0.00164** | **0 factual errors** (35w, crisp) |
| Game B D2 Rook (split speech) | `gpt-5.6-luna` / `none` | **610 ms** | **1,363 ms** | **\$0.00018** | **2 subtle factual slips** (confused Mara/June & Elias/Duncan) |

### 1.2 Key surprises uncovered

1. **`planKey` unchanged on repeat turns was not the primary trigger:** when nothing new happened, `shouldYieldDiscussion` (`policy.ts:90-97`) returned `pass` before `planKey` was checked. Instead, templates fired because **(a)** Terra `medium` takes **4.6–5.1 s**, leaving a wide window where human STT fragments call `cancelDraft` (`rooms/index.ts:794`) *after* `runtime.ts:152` already persisted `discussionPlans.set(key, planKey)` (poisoning the retry into an instant template fallback), **(b)** shared voice charges (\$1.66/game in 12-seat) + 5× byte-bound over-reservation (\$0.025 reserved for a \$0.005 call + \$0.035 `upcomingVoiceMicros`) starve `routine` plans, and **(c)** even when Luna runs to "reword" a template, `SPEECH_INSTRUCTIONS` causes it to echo the template verbatim or with 1-word contractions.
2. **Templates self-retrigger the anti-loop gate:** `policy.ts:133` (`"...not because an accusation gets repeated"`) contains `"because"` and `policy.ts:145` (`"I am not supporting..."`) contains `"I am"`—both match `meaningfulDiscussionEvents` (`policy.ts:87`), reopening every other bot in a self-sustaining echo chain.
3. **Human STT fragments evict night death announcements on the same day:** `prompts.ts:46` keeps only the last 10 public events, so 10+ short STT fragments push `"Elias Reed did not survive the night. Their role was villager."` out of context mid-day.
4. **Revealed ballots never touch belief weights:** `voteHistory()` runs at `memory.ts:215` *after* belief scoring (`memory.ts:178-194`). Voting for someone who flips villager changes suspicion by `0.000`.

### 1.3 Root-cause summary & failing reproductions (16/16 failing today)

All 16 checks in `npx tsx evals/memory-repetition.repro.ts` currently fail cleanly, proving every Section 4 item plus `EXTRA-1`, `M4-BUDGET-SPLIT`, and `M5-SILENT-FALLBACK`:

| Repro ID | Problem | Measure | Root cause (`file:line`) | Fixed in |
|---|---|---|---|---|
| `C-M1` | Addressing dead Duncan on Day 3 | M0 | `policy.ts:105` missing `living` check; `policy.ts:290` allows dead `targetId` | Milestone 1 |
| `C-M2` | Answering Day 2 line on Day 3 as live | M5 | `policy.ts:104` resets `previousOwn` per round while `policy.ts:105` has no `round` filter | Milestone 1 |
| `A-M1` | Citing `"my actual votes and claims"` on Day 1 | M2 | `policy.ts:131-132` checks `round === 0`, not whether ballots/claims exist | Milestone 1 |
| `B1-R1`/`B2-R1`/`C-R1` | `"my position is provisional..."` repeated & loops back on Mara | R1, R2 | `policy.ts:105,133` fires on any name mention; `"because"` triggers `policy.ts:87`; `policy.ts:245` only dedupes exact self-repeats | Milestone 1 & 5 |
| `B1-R2` | Sheriff `"I am not supporting..."` fires with no case & leaks role | R1 | `policy.ts:143-146` fires with 0 accusations; `"I am"` re-triggers `policy.ts:87` | Milestone 1 |
| `EXTRA-1` | Aborted Terra draft permanently poisons `planKey` | A1 | `runtime.ts:151-153` writes `discussionPlans` before provider call completes | Milestone 1 |
| `B1-M1` | No awareness of abstaining on no-kill Day 1 | M6 | `prompts.ts:20` omits abstain; `memory.ts:45-92` ignores abstain; `policy.ts:79-82,248-262` always forces vote | Milestone 2 & 3 |
| `B2-M1` | Elias villager flip doesn't raise Theo/Rook suspicion | M4 | `memory.ts:215` computes ballots after scoring (`memory.ts:178-194`); ballots never weight worlds | Milestone 2 |
| `B2-M3`/`C-M3` | Night deaths evicted from last-10-events window | M1, M3 | `prompts.ts:46` caps `evidence` at 10 raw events; no structured death/flip ledger | Milestone 2 & 4 |
| `B2-M4` | 5 alive, 2 mafia (LYLO) unknown | M1 | No parity / LYLO / mistakes-remaining calculation in `memory.ts` or `prompts.ts` | Milestone 2 |
| `C-M4` | Self-identity & own spoken lines missing (misattribution) | M2 | `prompts.ts:28,46-48` sends opaque `seatId` without `seatName` or `ownPreviousLines` | Milestone 2 |
| `A-M2` | Open questions discarded & never tracked | L1 | `memory.ts:58` skips all clauses ending in `?`; no open-question store | Milestone 3 |
| `B2-M2` | Passing soft claim `"As villager..."` missed | M2 | `memory.ts:52` anchored to `^I(?: am\| was\|'m)` | Milestone 3 |
| `M4-BUDGET-SPLIT` | 4.3–5× byte over-reservation, voice starvation, no `strategyNote` | T1, M3 | `openai.ts:98-101` counts UTF-8 bytes as tokens; `runtime.ts:210-219` holds voice; no reflection store | Milestone 4 |
| `A-R1`/`R3` | Shared stock clichés & 95% cross-game opener reuse | R3 | Static `agent-${persona.id}` (`projections.ts:37`) hashed in `policy.ts:165,181`; academic clichés in `personalities.ts:426-446` | Milestone 5 |
| `M5-SILENT-FALLBACK` | Transient live provider error emits canned template | A1, H1 | `runtime.ts:181,247` returns deterministic template on live error instead of silent `pass` | Milestone 5 |

---

## 2. Memory Design (Step 9.3)

Guided by **C2-1 (Option C — Hybrid)**, **C2-2 (Option B — Table-wide Luna extractor)**, and **C2-3 (Option B — Tiered context + phase-boundary reflections)**, plus Duncan's explicit requirement that all three segments **directly drive speech, voting/abstaining, and night targets**.

### 2.1 The three memory segments

#### Segment 1: Deterministic Fact Ledger (`FactLedger` — Game truth)
Built purely from authoritative moderator events and `observation.players` synchronously on every observation update (`server/agents/ledger.ts`). **Never** depends on any LLM; always 100% aligned with the moderator record (**M1**).

```ts
export interface FactLedger {
  round: number
  phase: GamePhase
  living: { id: string; name: string; isHuman: boolean }[]
  dead: {
    id: string
    name: string
    round: number
    cause: 'night-kill' | 'vote-elimination'
    revealedRole: Role
    eventId: string
  }[]
  nightOutcomes: { round: number; killedId: string | null; revealedRole?: Role; eventId: string }[]
  ballotsByRound: {
    round: number
    eventId: string
    eliminatedId: string | null
    outcome: 'eliminated' | 'tie-no-elimination' | 'all-abstained'
    ballots: { voterId: string; targetId: string | null }[]
  }[]
  /** Deterministic joins linking revealed flips to prior ballots & vouches */
  flipVoterLinks: {
    victimId: string
    victimName: string
    revealedRole: Role
    deathCause: 'night-kill' | 'vote-elimination'
    votedForVictim: { round: number; voterId: string; voterName: string; alive: boolean; ballotEventId: string }[]
  }[]
  counts: {
    totalSeats: number
    livingCount: number
    remainingMafia: number
    livingTown: number
    mistakesTownCanAfford: number   // max mislynches before parity if night kill lands
    isLylo: boolean                 // livingTown - remainingMafia <= 1 (e.g., 5 alive / 2 mafia)
    isMylo: boolean                 // mislynch loses unless doc saves
  }
  rules: {
    abstainAllowed: boolean
    abstainRecommendedIfNoInfo: boolean  // true on even-parity no-kill Day 1 (6p: 2m/4t, 12p: 3m/9t)
    noInfoDayOne: boolean                // round === 1 && nightOutcomes[0].killedId === null && no verified claims/flips
  }
}
```

**Computed Day 1 / LYLO thresholds** (verified across all 4 Doctor+Sheriff+skill regimes in [day1-math.ts](../../scratch/day1-math.ts)):
- `mistakesTownCanAfford = Math.max(0, Math.floor((livingTown - remainingMafia - 1) / 2))` (for 6p: 4t/2m → 0 mislynches if odd-next-day, 1 buffer on abstain; for 5p: 3t/2m → `0`, `isLylo = true`).
- `abstainRecommendedIfNoInfo = (round === 1 && !night1Kill && livingCount % 2 === 0 && !isLylo)`: in [day1-math.ts](../../scratch/day1-math.ts), abstaining on no-kill Day 1 improves Town win rate by **+13% to +18%** across realistic and strong town models (6p: 34.5% vs. 21.3%; 12p: 60.4% vs. 47.9%), whereas on kill Day 1 (odd count / LYLO) eliminating always dominates (6p: 29.7% vs. 7.3%; 12p: 54.1% vs. 44.3%).

#### Segment 2: Per-Seat Strategy Note (`StrategyNote`)
Refreshed asynchronously at every **Dawn** and **Verdict** transition (during the 8 s phase window, 0 ms turn-time cost) and on rare mid-day Sheriff reveals, using **Terra `medium`** (combined with Segment 3's belief update in a single structured call per living bot seat).

```ts
export interface StrategyNote {
  phaseId: string
  round: number
  roleGoal: string            // e.g. "LYLO today (5 alive, 2 mafia): push a concrete case on an Elias voter; do not abstain."
  discussionPriority: string  // e.g. "Press Theo and Rook on why they voted confirmed villager Elias."
  votePlan: {
    stance: 'vote' | 'abstain' | 'undecided'
    preferredTargetId: string | null
    rationale: string
  }
  nightPlan?: {               // private; never leaks to public speech
    preferredTargetId: string | null
    rationale: string
  }
}
```

**How it directly powers decisions (Duncan's requirement):**
- **Discussion speech (Terra `none`):** Receives `strategyNote.roleGoal` and `strategyNote.discussionPriority` as its active plan for this turn, along with live `openQuestionsForYou` and `beliefs`.
- **Vote phase (Terra `medium` + deterministic fallback):** Receives `strategyNote.votePlan` + `factLedger.rules` (including `abstainRecommendedIfNoInfo` and `isLylo`) + updated `beliefs` with reasons, and explicitly allows `action: "pass"` (abstain) when `abstainRecommendedIfNoInfo` holds and no strong case emerged.
- **Night phase (Terra `medium` + deterministic fallback):** Receives `strategyNote.nightPlan` + `beliefs` + `factLedger.dead` (e.g., Doctor protects high-threat town voices or self on LYLO; Sheriff investigates highest-entropy / highest-leverage living player; Mafia coordinates around live threat/claimants).

#### Segment 3: Hybrid Player Beliefs (`BeliefEntry` — constrained worlds + spoken reasons)
Built in two synchronized layers inside `SeatMemory` (`server/agents/memory.ts`):
1. **Deterministic layer (runs synchronously on every event):**
   - Extends `memory.ts` world-weighting so **actual revealed ballots** (`ballotsByRound`) and **extracted vouches/accusations** immediately shift world weights when a target flips:
     - Voted for a player who flipped **villager/sheriff/doctor** → raises voter's suspicion weight (stronger if eliminated by vote, moderate if killed at night after receiving Day 1 votes as in Game B) and attaches a deterministic reason string (`"Voted for Elias Reed (Day 1), who flipped villager."`) — guaranteeing **M4** even offline, while respecting hard certainties (never raises suspicion on self or Sheriff-verified `not-mafia`).
     - Vouched for / defended a player who flipped **mafia** → raises voucher's suspicion weight (`+0.65`) with reason `"Vouched for X, who flipped mafia."`.
     - Accused a player later cleared (by flip or observer's own Sheriff check) → modest suspicion bump (`+0.30`) with reason `"Pushed X, who is confirmed town."`.
     - Voted against a player who flipped **mafia** → mild town lean (`-0.25`, discounted for possible bussing).
   - Hard certainties (`certain` map: self, revealed roles, Sheriff investigations, Mafia partners) remain 100% locked (`0` or `1`) and all worlds satisfy exact remaining Mafia count.
2. **Async LLM reasoning layer (runs at Dawn & Verdict via Terra `medium`):**
   - Reviews the updated `FactLedger`, extracted signals, and recent turns, then outputs per-player `{ targetId, direction: 'up' | 'down' | 'hold', targetProbability, reason, evidenceIds }`.
   - Feeds calibrated nudges into `applyModelBeliefs` (preserving exact role-count sum and Sheriff certainty) and stores each player's plain-English `spokenReason` + `privateNote` (keeping Mafia's true internal beliefs strictly separate from its public cover story).

### 2.2 Signal & Claim Extraction + STT Coalescing (C2-2 Option B)

1. **Deterministic Turn Coalescing (`coalescePublicTurns`):** Before context assembly or extraction, consecutive `speech` events from the same `speakerId` in the same `round`/`phase` with no intervening speaker (or within a short STT burst) are grouped into one logical turn (`text` joined cleanly, `eventIds: string[]` preserved so citations stay valid!). Duncan's 8-fragment Day 2 speech becomes **1 turn**, never burning 8 context slots.
2. **Table-Wide Background Luna Extractor (`server/agents/extractor.ts`):**
   - Triggered once per finalized public turn (after ~600 ms debounce on human turns so multi-fragment STT bursts coalesce first). Shared room-wide (not per seat!) because public speech is identical for everyone.
   - Calls `gpt-5.6-luna` (`effort: 'none'`, strict JSON schema, ~0.5–0.9 s background, ~\$0.0005/call) to extract:
     - `roleClaims`: `{ speakerId, role, kind: 'hard' | 'soft', eventId }` (catches `"As villager..."`, `"I'm just regular town"`, etc.)
     - `abstainProposals`: `{ speakerId, eventId }` (catches `"I might abstain"`, `"should we skip vote?"`)
     - `directedQuestions`: `{ fromId, toIds, summary, round, eventId }`
     - `answeredQuestionEventIds`: `string[]` (closes open questions once the target actually answers!)
     - `stances`: `{ speakerId, targetId, kind: 'accuse' | 'vouch' | 'vote-intent' | 'retract', summary, eventId }`
   - All extracted items are stored as **untrusted player claims** (never merged into the moderator `FactLedger`).
   - **Offline fallback:** Expanded deterministic rules (`extractPublicClaims` upgraded to handle `"as (a) villager"`, `"abstain"`, and directed `?` questions) run immediately synchronously so offline mode and pre-Luna turns still have signal coverage.

### 2.3 Context Assembly (C2-3 Option B)

Every model call receives a bounded, structured payload (staying ~1,800–2,600 tokens even in late 12-seat games):

| Section | Included in | What it guarantees |
|---|---|---|
| `you: { id, name, role, ... }` | All calls | Eliminates seatId-vs-name confusion & third-person slips (`C-M4`) |
| `factLedger` (Segment 1) | All calls | 100% accurate alive/dead, flips, all ballots, `flipVoterLinks`, night outcomes, LYLO, abstain legality (**M0, M1, M6**) |
| `strategyNote` (Segment 2) | Speech, Vote, Night | Role- and phase-specific game plan actively driving speech, vote/abstain, and night targets (**M3, M6**) |
| `beliefs` (Segment 3) | All calls | Every living player's `mafiaProbability`, certainty tag, and `spokenReason` (**M4**) |
| `openQuestions` | Speech, Reflection | Live unanswered questions directed *at you* (today) and *by you* (today + yesterday carry-overs tagged with day) (**L1, M5**) |
| `ownPreviousLines` | Speech | Last 8 lines this seat spoke (tagged with round) so it never repeats itself or misattributes (`C-M4`, **R1, R2**) |
| `recentTableLines` | Speech | Last 12–15 **coalesced** turns with `{ round, speakerName, speakerAlive, text }` (**M5, R1, R2**) |
| `pinnedKeyEvents` | Speech, Reflection, Vote | Deterministically pinned high-importance older events (all deaths/flips, role claims, contradictions, vote-switches) so nothing critical ever ages out (**M2, M3**) |

### 2.4 Worked Examples (Section 7.5 — All 8 Scenarios)

Every example specifies **Before → After** states for all 3 segments and a **reason the seat can say out loud**:

1. **Duncan (Sheriff) killed Night 3 after naming Felix & Miles on Day 2 (Game C) — perspective: Ada (Doctor, Town):**
   - *Before (Day 2 end):* Ledger: 5 alive (Duncan, Felix, Miles, Ada, Owen, Nora? Say 5 alive incl. Duncan), 2 mafia remaining. Beliefs: Felix 0.40, Miles 0.40 (untested). Strategy: watch Day 2 votes.
   - *After (Day 3 Dawn):*
     - **Ledger:** `dead` adds `{ Duncan, round: 3, cause: 'night-kill', revealedRole: 'sheriff' }`; `living` removes Duncan (`M0` enforced); `nightOutcomes` adds `{ round: 3, killed: Duncan, role: 'sheriff' }`; `openQuestions` from Duncan marked `askerDead: true` (NOT live to reply to!).
     - **Beliefs:** Dawn Terra `medium` raises attention on Felix & Miles (`+0.08` scrutiny, noting Duncan pressed both yesterday before Mafia removed him — could mean Duncan checked one of them or Mafia wanted to frame them).
     - **Strategy:** `"Sheriff is dead. Do NOT address Duncan. Ask why Mafia chose Duncan now and make Felix and Miles give real reads."`
     - **Spoken reason:** *"Duncan just died as Sheriff right after pressing Felix and Miles yesterday—I want both of you to explain your reads now instead of dodging."*

2. **Theo and Rook vote for Elias Day 1; Elias flips Villager Night 2 (Game B, Day 2) — perspective: Mara (Doctor, Town):**
   - *Before (Night 2):* Ledger: 6 alive, Day 1 tie (Theo & Rook voted Elias; Mara & Elias voted Duncan; June voted Mara; Duncan abstained). Beliefs: Theo 0.40, Rook 0.40, June 0.40, Duncan 0.40.
   - *After (Day 2 Dawn):*
     - **Ledger:** `dead` adds `{ Elias, round: 2, cause: 'night-kill', revealedRole: 'villager' }`; `flipVoterLinks` adds `Elias (villager) ← voted by Theo, Rook (Day 1)`; `counts`: `living=5, remainingMafia=2, isLylo=true, mistakesTownCanAfford=0`.
     - **Beliefs:** Deterministic ballot-on-flip immediately raises `P(Theo)` & `P(Rook)` (e.g. `0.40 → 0.56`), lowering `P(June)` & `P(Duncan)` (`0.40 → 0.44`); Dawn Terra `medium` adds reason `"Voted Elias on Day 1 with thin evidence, and Elias flipped villager"`. (If June had cleared Theo as Sheriff, June's `P(Theo)` stays locked at `0.00`.)
     - **Strategy:** `"LYLO (5 alive, 2 mafia, 0 mistakes left). Abstaining loses to night kill. Hold Theo and Rook accountable for voting confirmed villager Elias."`
     - **Spoken reason:** *"We're at five players with two Mafia, so we can't afford a bad vote or a skip—Theo and Rook, you both voted Elias and he just flipped villager, so explain that push."*

3. **Player A vouches for Player B, who later flips Mafia — perspective: Town Villager:**
   - *Before:* Extracted stance `{ speaker: A, target: B, kind: 'vouch' }`. Beliefs: A `0.33`, B `0.55`.
   - *After (B eliminated & flips Mafia):*
     - **Ledger:** `dead` adds `{ B, revealedRole: 'mafia' }`; `remainingMafia` decrements by 1; `flipVoterLinks` records who voted B vs. who voted off-wagon.
     - **Beliefs:** Deterministic vouch-on-mafia rule (`+0.65` log-odds) + Dawn reflection raise `P(A)` sharply (e.g. `0.33 → 0.62`), attaching `evidenceIds: [vouchEventId, flipEventId]`.
     - **Strategy:** `"One Mafia down; investigate A's earlier defense of confirmed Mafia B."`
     - **Spoken reason:** *"A went out of their way to defend B before B flipped Mafia—A, what made you so comfortable vouching for them?"*

4. **Player A accuses Player B, who is later cleared (by flip or Sheriff check) — perspective: (a) Sheriff who checked B `not-mafia`, (b) Town after B flips Villager:**
   - *Before:* Extracted stance `{ speaker: A, target: B, kind: 'accuse' }`.
   - *After:*
     - **Ledger:** (a) Sheriff's private `investigations[B] = 'not-mafia'`; (b) `dead` adds `{ B, revealedRole: 'villager' }`.
     - **Beliefs:** `P(B)` locks to `0.00`; deterministic rule + reflection nudge `P(A)` up mildly (`+0.25` to `+0.35`, acknowledging townies can also be wrong, so a nudge rather than certainty). Sheriff's private reason (`"A pushed my cleared townie B"`) stays strictly private; public `spokenReason` cites only A's weak public arguments.
     - **Strategy:** (a) `"Keep check private until needed, but test A's public reasoning on B."` (b) `"Question why A pushed confirmed villager B."`
     - **Spoken reason:** *"A, you pushed B hard and they turned out to be town—looking back, what made you so sure?"*

5. **Night 1 passes with no kill (Games A & B) — perspective: Town Villager on Day 1:**
   - *Before (Night 1):* Round 1 starts.
   - *After (Day 1 Dawn):*
     - **Ledger:** `nightOutcomes` adds `{ round: 1, killedId: null }`; `counts`: `living=6, remainingMafia=2, isLylo=false`; `rules`: `{ abstainAllowed: true, noInfoDayOne: true, abstainRecommendedIfNoInfo: true }`.
     - **Beliefs:** Uniform `0.40` across the 5 other seats (`reason: "No behavioral or vote evidence yet."`).
     - **Strategy:** `"No-kill Night 1 (possible Doctor save or withheld kill). Keep Day 1 short and light—don't manufacture certainty; abstaining is a strong option if no real contradiction surfaces."`
     - **Spoken reason:** *"Nobody died last night and we have zero hard info yet—I'm open to abstaining today unless someone actually slips up."*

6. **Player says they'll vote X in discussion, then casts ballot for Y (or abstains) — perspective: Town Villager:**
   - *Before (Day 1 Vote):* Extracted `vote-intent`: `{ speaker: A, target: X, round: 1 }`.
   - *After (Verdict / Day 2 Dawn):*
     - **Ledger:** `ballotsByRound[0]` records `{ voter: A, target: Y }` (or `null`); `voteChanges` flags `{ speaker: A, promised: X, actual: Y }`, pinned in `pinnedKeyEvents`.
     - **Beliefs:** Verdict Terra `medium` nudges `P(A)` up slightly (`+0.08`, `"Committed to X then switched to Y without explanation"` — noting a switch is a lead, not proof).
     - **Strategy:** `"Ask A directly why their sealed ballot diverged from their stated vote."`
     - **Spoken reason:** *"A, you said you were voting X before the vote locked, then your ballot landed on Y—what changed your mind?"*

7. **Human claims a role in passing (`"As villager, I don't really have any..."`) — perspective: Any living bot:**
   - *Before:* Human speaks 8 STT fragments including `"As villager, I don't really have any..."`.
   - *After (Coalescer + Luna extractor):*
     - **Ledger:** Unchanged (claims are never authoritative facts!).
     - **Extracted Claims & Pinned Events:** Coalescer merges fragments into 1 turn; Luna emits `{ speakerId: Duncan, role: 'villager', kind: 'soft', eventId }` and pins it so it never scrolls out.
     - **Beliefs:** Noted in Duncan's belief record (`"Soft-claimed villager on Day 2 (unverified)"`); Mafia sees Duncan as less likely to be Doctor/Sheriff; Town checks for future role contradictions.
     - **Strategy:** `"Note Duncan's soft villager claim; weigh it against claims if roles counter-claim."`
     - **Spoken reason:** *"Duncan, you mentioned being a villager—if you're town without night info, who looks worse to you between Theo and Rook?"*

8. **A question was asked yesterday and never answered — perspective: (a) Asker (living), (b) Target (living):**
   - *Before (Day 1 end):* `openQuestions` has `{ from: June, to: Elias, round: 1, summary: "Give a starting suspect", answered: false }`.
   - *After (Day 2 Dawn — assuming both still alive):*
     - **Ledger:** `round: 2` (`openQuestions` marks Day 1 question `age: 'yesterday'`, NOT a live immediate interruption).
     - **Beliefs:** June's Dawn reflection nudges `P(Elias)` up slightly (`"Dodged a direct question yesterday"`).
     - **Strategy:** June: `"If still relevant after today's flip, follow up explicitly mentioning it was from yesterday."` Elias: `"Do NOT answer it as if June just asked it this second; only address it if brought up or framed as yesterday's thread."`
     - **Spoken reason (June):** *"Before we move on, Elias, you never answered yesterday when I asked who your suspect was—who is it now after last night's flip?"*

---

## 3. Reasoning on Every Turn, Anti-Repetition & Fallback (Step 9.4)

Guided by **C3-1 (Option B)**, **C3-2 (Option B)**, **C3-3 (Option B)**, **C3-4 (Option B)**, and **C3-5 (Option A)**.

### 3.1 Two-stage execution architecture

```mermaid
flowchart LR
    M["Moderator Event (Dawn / Verdict / Flip)"] --> L["Deterministic Fact Ledger + Hybrid World Math (<1ms)"]
    L --> BG["Background Terra medium (during 8s Dawn/Verdict): Strategy Note + Belief Reasons"]
    S["Public Speech (STT Coalesced)"] --> EX["Table-Wide Background Luna Extractor (~0.7s): Claims, Questions, Abstain"]
    EX --> L
    L --> GATE{"Deterministic Eligibility Pass-Gate (C3-2)"}
    GATE -- "Nothing new / cap hit / R4 pair cap" --> PASS["Silent Pass (0ms, $0)"]
    GATE -- "Eligible" --> SP["Turn-Time Terra none (~1.4s first token / ~2.3s total)"]
    BG --> SP
    SP --> GUARD{"Validator + 8-Word Dup Guard (C3-4)"}
    GUARD -- "Overlap / Cliché (1st try)" --> SP
    GUARD -- "Still fails / live timeout" --> PASS2["Logged Silent Pass (C3-5)"]
    GUARD -- "Valid & Unique" --> OUT["Commit Speech -> Voice TTS -> Mark Turn Consumed"]
```

### 3.2 Live-thread rules & turn eligibility gate (C3-2 Option B)

Replaces `meaningfulDiscussionEvents` (`policy.ts:84-88`) and `discussionPlans` (`runtime.ts:145-154`):
- **What counts as a live thread to reply to:**
  1. `speaker.alive === true` (**M0**),
  2. `event.round === observation.round && event.phase === 'discussion'` (**M5**),
  3. Not yet answered by this seat (`event.sequence > lastCommittedOwnSequenceInRound`),
  4. Pair `(seat, speaker)` has `< 2` exchanges since the last new ballot/flip/role-claim (**R4**).
- **Eligibility rule (when a seat takes the floor vs. yields silently):**
  A living seat is eligible to call Terra `none` if **any** of the following holds (subject to a per-day cap: e.g., max 2 speeches on `noInfoDayOne` unless directly questioned, max 4 on later days):
  1. Seat has **not spoken yet** this day,
  2. A **living human** committed a speech turn since this seat's last committed speech (only the most relevant 1–2 bots respond per human remark unless addressed),
  3. A **living player** directly addressed/asked this seat an unanswered question today (live thread),
  4. A **new high-importance extracted event** (role claim, contradiction, major accusation targeting this seat or its ally/suspect) occurred since its last committed speech.
- **Zero `planKey` poisoning (`EXTRA-1`):** Eligibility reads committed `publicEvents` (never an un-committed pre-write map). If human STT triggers `cancelDraft` mid-call, nothing was marked consumed—so the next eligible tick cleanly calls Terra `none` again.

### 3.3 Anti-repetition stack (C3-4 Option B)

1. **Prompt & personality hygiene:** Rewrite `SOCIAL_TACTICS` and `SPEAKING_STYLES` in [personalities.ts](../../src/domain/personalities.ts#L426-L446) to remove uniform debate-club phrasing (`"provisional theory"`, `"shared test"`, `"specific commitments"`, `"costly to retract"`), replacing them with distinct natural conversational styles. Keep `DECISION_INSTRUCTIONS` & speech prompt explicit: *"Never reuse phrases from `ownPreviousLines` or `recentTableLines`; speak plainly like a real player."*
2. **Pre-call R4 pair-exchange guard:** Track `(seatA, seatB)` exchange count since the last new fact (flip, ballot, role claim, vote commitment). After 2 exchanges with no new information, block a 3rd direct back-and-forth (seat either addresses a different topic/player or passes).
3. **Post-call deterministic overlap & cliché guard (`server/agents/repetition.ts`):**
   - Normalize text (lowercase, collapse contractions/punctuation, whitespace).
   - Check against **every earlier spoken line in the game (all seats)**:
     - Exact match (**R1**),
     - Any shared contiguous **8-word n-gram** (**R2**),
     - Banned legacy clichés (`"my position is provisional"`, `"which part of my account should we test"`, `"I am not supporting a case against"` when no case exists).
   - **Action on violation:** Run **at most 1 fast Terra `none` retry** (~1.5–2.0 s, \$0.0016) with explicit feedback (`avoidPhrase: "<matched 8-word run>"`) if ≥2.5 s remain before deadline; if the retry still trips the guard (or time is short), **pass silently** and log `repetition_guard_pass`.

### 3.4 Fallback behavior (C3-5 Option A)

- **Enhanced / live mode (`provider` configured and room not degraded):**
  - On any transient failure during discussion (timeout, HTTP error, JSON parse failure, unrecoverable validation failure, repetition retry exhausted): **log structured reason** (`stage`, `reason`, `elapsedMs`) and return **`action: 'pass'`** (stay quiet). No canned template ever leaks into a live voice game.
  - On Vote or Night failure: fall back to deterministic legal action selector (upgraded with extended Hybrid beliefs + abstain on `noInfoDayOne` even-parity when no strong suspect exists) so the phase always resolves legally.
- **Offline / budget-exhausted text mode (`!provider` or `budgetTextGames.has(gameId)`):**
  - Rewritten `buildDeterministicSpeech` reads `FactLedger` + `SeatMemory` directly:
    - Only replies to **living, current-day** threats/questions (**M0, M5**),
    - Never cites `"actual votes and claims"` when `ballotsByRound.length === 0` (`A-M1`),
    - Can comment on today's flip/voters (`flipVoterLinks`) or no-kill Day 1 abstain option,
    - Removes `"my position is provisional"` and removes phantom Sheriff defense (only defends a checked innocent if someone actually accused/voted them!),
    - Strips `"because"`/`"I am"` loop triggers and hashes opener choice with `hash(gameId + seatId + round)` (**R3**), passing output through the same game-wide duplicate guard (**R1, R2**).

### 3.5 Cost & latency estimates (C3-1 Option B + C3-3 Option B)

#### Dedicated OpenAI Budget Split (`\$3.00` target per game; voice decoupled)
- **Token reservation fix (`openai.ts:98-101`):** `ceil(utf8Bytes / 3) + 256` (~1.3× safety margin instead of ~4.8× byte overestimate).
- **Split:** `\$0.60` protected essential (Vote + Night) · `\$0.30` overhead headroom · `\$2.10` shared (Speech + Dawn/Verdict Reflections + Luna Extractor + up to 2 Astra calls).
- **Voice ledger:** Decoupled behind separate configurable cap / `ELEVENLABS_FREE_CREDITS=true` flag so ElevenLabs credits never block OpenAI calls (`upcomingVoiceMicros` no longer holds OpenAI budget).

#### Per-turn and per-game OpenAI cost estimate (grounded in live probe measurements)

| Call type | Model / effort | Measured / est. cost per call | 6-seat game (~3 rounds) | 12-seat game (~5 rounds) |
|---|---|---:|---:|---:|
| Turn-time speech | Terra `none` | \$0.0016 (measured) | ~35 calls = **\$0.06** | ~110 calls = **\$0.18** |
| Repetition retry (~4%) | Terra `none` | \$0.0016 | ~2 calls = **\$0.003** | ~5 calls = **\$0.008** |
| Signal extraction (table-wide) | Luna `none` | \$0.0005 | ~40 calls = **\$0.02** | ~120 calls = **\$0.06** |
| Dawn/Verdict reflections + beliefs | Terra `medium` | \$0.0055 (measured) | ~26 calls = **\$0.14** | ~75 calls = **\$0.41** |
| Sealed Vote + Night actions | Terra `medium` | \$0.0050 (measured) | ~24 calls = **\$0.12** | ~70 calls = **\$0.35** |
| Optional Astra (max 2/game) | Astra `high` | ~\$0.04 | ≤2 calls = **\$0.08** | ≤2 calls = **\$0.08** |
| **Total estimated OpenAI spend** | | | **~\$0.42 / game** | **~\$1.09 / game** |

Both 6-seat (~\$0.42) and 12-seat (~\$1.09) sit comfortably under the ~\$3/game target even with 100% model-driven turns.

#### Latency estimate (turn-time critical path)

| Stage | Estimated latency | Notes |
|---|---:|---|
| Fact Ledger + eligibility + context assembly | <5 ms | Pure synchronous JS |
| Background reflections & Luna extraction | **0 ms turn-time** | Runs during 8 s Dawn/Verdict or async after speech |
| Turn-time Terra `none` generation | **1.36 s first token / 1.8–2.3 s full** (cold measured 2.29 s; faster with warm prompt cache) | Cuts current 4.6–5.1 s Terra `medium` latency by >50% |
| Validation + 8-word overlap guard | <2 ms | Pure JS |
| ElevenLabs Flash TTS first audio | ~300–500 ms | Outside OpenAI call |
| **End-of-turn to first audio** | **~2.1–2.8 s (full-paragraph validate) / ~1.7–2.1 s (if warm cached)** | Inside **3.0 s P95** target; honest caveat: hitting **1.5 s P50** strictly on warm turns will be verified in Milestone 6 (levers if warm P50 > 1.5 s: tighter prompt caching, shorter max output, or testing constrained Luna on simple turns) |

---

## 4. Ordered Tracer-Bullet Milestones

Ordered cheapest bleeding-stoppers first, then core memory, then two-stage reasoning & polish. Every milestone leaves `npm test` + `npm run build` green and turns a specific set of currently failing checks in [memory-repetition.repro.ts](../../evals/memory-repetition.repro.ts) from **FAIL → PASS**.

### Milestone 1 — Stop the Bleeding: Liveness, Current-Day Filter, `planKey` Poisoning & Duplicate Guard
- **Changes:**
  - `server/agents/policy.ts`: Require `living` + `event.round === observation.round` on `latestChallenge`; reject dead `targetId` in `validateSpeechIntent` (for questions/challenges); check `memory.ballots.length > 0` before citing votes/claims; remove phantom Sheriff defense (only trigger if someone accused/voted the cleared player); strip `"because"` / `"I am"` from templates so templates never self-retrigger `meaningfulDiscussionEvents`.
  - `server/agents/runtime.ts`: Only record `discussionPlans` *after* a model decision actually succeeds and commits (fixes `EXTRA-1` draft-cancel poisoning).
  - `server/agents/repetition.ts` (new): Deterministic game-wide exact (R1) + 8-word n-gram (R2) duplicate guard applied to outgoing speech.
- **Measures hit:** **M0, M5, R1, R2** (and partial **A1, M2**).
- **Failing checks today → pass when landed:** `C-M1`, `C-M2`, `A-M1`, `B1-R1/B2-R1/C-R1`, `B1-R2`, `EXTRA-1`.

### Milestone 2 — Deterministic Fact Ledger, Computed LYLO/Abstain Math & Ballot-on-Flip Beliefs
- **Changes:**
  - `server/agents/ledger.ts` (new): Build `FactLedger` (Segment 1) deterministically from moderator events: living/dead with roles & causes, night outcomes, all ballots by round, `flipVoterLinks`, parity / `mistakesTownCanAfford` / `isLylo`, `abstainAllowed` / `abstainRecommendedIfNoInfo` (from [day1-math.ts](../../scratch/day1-math.ts)).
  - `server/agents/memory.ts`: Compute `voteHistory` *before* belief scoring; feed revealed ballots on flipped villagers/mafia and vouches/accusations on flipped players into world weights with deterministic reason strings (preserving 100% Sheriff/Mafia invariants).
  - `server/agents/prompts.ts`: Include `you: { id, name }`, full `factLedger`, `ownPreviousLines`, and explicit abstain instructions in `DECISION_INSTRUCTIONS`.
  - `server/agents/policy.ts`: Allow `deterministicDecision` to abstain (`pass`) on `noInfoDayOne` even-parity when no suspect exceeds baseline.
- **Measures hit:** **M1, M4, M6** (and partial **M2, M3**).
- **Failing checks today → pass when landed:** `B1-M1`, `B2-M1`, `B2-M3/C-M3`, `B2-M4`, `C-M4`.

### Milestone 3 — STT Turn Coalescing & Table-Wide Background Luna Signal Extractor
- **Changes:**
  - `server/agents/coalesce.ts` (new): Merge consecutive same-speaker STT fragments into logical turns while preserving raw event IDs for citations.
  - `server/agents/extractor.ts` (new): Table-wide async **Luna** structured signal extractor (role/soft claims, abstain proposals, directed & answered open questions, vouches, accusations, vote commitments) + upgraded offline deterministic rule fallback (catching `"As villager..."`, abstain proposals, and directed `?` questions).
  - `server/agents/memory.ts` & `prompts.ts`: Store extracted signals + `openQuestions` + `pinnedKeyEvents` (flips, role claims, contradictions, vote-switches) and pass last 12–15 coalesced turns instead of 10 raw events.
- **Measures hit:** **M2, L1, M6**.
- **Failing checks today → pass when landed:** `A-M2`, `B2-M2`.

### Milestone 4 — Budget Decoupling, Two-Stage Split & Async Dawn/Verdict Reflections
- **Changes:**
  - `server/providers/openai.ts` & `server/agents/budget.ts` & `server/gameRuntime.ts`: Fix `inputTokenUpperBound` (`ceil(utf8Bytes / 3) + 256`); decouple ElevenLabs voice from the ~\$3 OpenAI ledger behind a clean env switch; remove `upcomingVoiceMicros` from blocking OpenAI calls.
  - `server/agents/reflector.ts` (new): Async per-seat **Terra `medium`** pass triggered at Dawn & Verdict (and rare mid-day Sheriff reveals) producing `StrategyNote` (Segment 2) + plain-English belief reasons & calibrated nudges into `applyModelBeliefs` (Segment 3).
  - `server/agents/runtime.ts` & `prompts.ts`: Route turn-time discussion speech to **Terra `none`** over `FactLedger` + `StrategyNote` + `Beliefs` + `openQuestions` + `ownPreviousLines` + `recentTableLines` + `pinnedKeyEvents`; wire `StrategyNote` + `Beliefs` directly into sealed Vote (including abstain!) and Night (Terra `medium`) decisions; retire the Luna template-rewording pass in `speak()`.
- **Measures hit:** **A1, M3, T1**.
- **Failing checks today → pass when landed:** `M4-BUDGET-SPLIT` (plus new Milestone 4 unit tests for Dawn/Verdict reflection triggering, 0 ms turn-time overhead, and strategy-driven vote/night choices).

### Milestone 5 — Eligibility Pass-Gate, Repetition Retry, Vocabulary Hygiene & Silent Live Fallback
- **Changes:**
  - `server/agents/policy.ts` & `server/agents/runtime.ts`: Replace `meaningfulDiscussionEvents` regex with C3-2 deterministic eligibility pass-gate + R4 pair-exchange cap; wire C3-4 1-retry Terra `none` regeneration on 8-word overlap / banned cliché → silent `pass`; implement C3-5 silent logged `pass` on transient live-mode failures + rewritten ledger-safe, game-seeded (`gameId + seatId + round`) varied offline fallback.
  - `src/domain/personalities.ts`: Clean debate-club clichés (`"provisional theory"`, `"shared test"`, `"specific commitments"`, etc.) out of `SOCIAL_TACTICS` and `SPEAKING_STYLES` into distinct natural speaking styles.
- **Measures hit:** **A1, R1, R2, R3, R4, L1, H1**.
- **Failing checks today → pass when landed:** `A-R1/R3`, `M5-SILENT-FALLBACK` (all **16/16** checks in [memory-repetition.repro.ts](../../evals/memory-repetition.repro.ts) now pass!).

### Milestone 6 — Evaluation Harness, Validated Graders, Live Verification & Blind Read
- **Changes:**
  - `evals/memory-eval.ts` (new): Runs full acceptance checks on Games A/B/C fixtures + simulated 6-seat and 12-seat games (mocked + bounded live OpenAI run), records structured latency/cost telemetry, runs LLM rubric graders for M2/M3/L1/R4, and exports 10 anonymized transcripts for Duncan's blind read (**H1**).
  - Run `npm test`, `npm run eval:agents` (200 tactical invariants = 100%), and `npm run eval:paired -- --pairs 200` (**W1**).
- **Measures hit:** **All measures (A1, M0–M6, R1–R4, L1, T1, W1, H1)**.

---

## 5. Measurement & Grader Plan (All Acceptance Measures)

| # | Measure | How measured | Target |
|---|---|---|---|
| **A1** | Model-driven share (saw current memory) | **Deterministic telemetry:** tag every committed bot line with `source` + `memoryVersion` + fallback reason | ≥ 95%; templates only on budget exhaustion/offline, logged |
| **M0** | Dead-player addressing/voting | **Deterministic check:** regex/salutation & `targetId` check against `dead` players after death event + `validateDecision` | 0 |
| **M1** | Fact ledger parity with moderator record | **Deterministic unit/integration test:** assert `FactLedger` matches `MultiplayerMatch` after every event across 40+ games | 100% |
| **M2** | False statements about past events | **Hybrid:** deterministic fact-check for simple role/death claims + **LLM rubric grader** (see below) checking each bot claim against the exact `FactLedger` & transcript | 0 on fixtures; < 2% in sim |
| **M3** | Day after flip connects flip to votes/vouches | **Hybrid:** deterministic check for naming the flipped player + a prior voter/voucher in the same turn + **LLM rubric grader** verifying genuine causal connection | 100% on fixtures; ≥ 80% in sim |
| **M4** | Suspicion rises on villager-flip voters with stated reason | **Deterministic assertion:** inspect `SeatMemory.beliefs` before vs. after villager flip for every applicable living town seat (excluding self & Sheriff-cleared `not-mafia`) | 100% of applicable town seats |
| **M5** | Answering earlier-day line as just said | **Deterministic check:** verify no live-challenge response cites an `eventId` from `round < currentRound` without explicit past-day framing + repro `C-M2` | 0 |
| **M6** | Abstain awareness & usage on no-info Day 1 | **Deterministic check:** `FactLedger.rules.abstainAllowed` = true for all seats; measure abstain rate across 20+ no-kill no-info Day 1s | All seats aware; abstains occur on no-info Day 1s |
| **R1** | Exact duplicate lines within a game | **Deterministic:** normalized string set across all seats per game | 0 |
| **R2** | Near-duplicate lines (8+ word run) within a game | **Deterministic:** 8-word shingle index across all seats per game | 0 |
| **R3** | Opening lines reused across 20 games (8+ word overlap) | **Deterministic:** 8-word shingle overlap across Day 1 opening lines over 20 games | < 5% |
| **R4** | Same pair trading same point without new info | **Hybrid:** deterministic pair-exchange counter between new-fact boundaries + **LLM rubric grader** for semantic rehash detection | ≤ 2 exchanges |
| **L1** | Direct question to living seat answered next line | **Hybrid:** extractor flags directed questions → **LLM rubric grader** scores whether the target's next spoken line actually answers it | ≥ 90% |
| **T1** | Latency & per-game OpenAI cost | **Deterministic telemetry:** monotonic timers (`decideStart → firstToken → speechReady → firstAudio`) + dedicated OpenAI ledger total | Within `evals/README.md` targets & ~\$3 OpenAI/game |
| **W1** | Paired-game win rate | `npm run eval:paired -- --pairs 200` (free deterministic benchmark) | No regression; report delta |
| **H1** | Blind human read ("feels like real players") | Export 10 anonymized transcripts (names randomized, metadata hidden) for Duncan to rate 1–5 | Average ≥ 4.0 |

### LLM Rubric Grader Design (for M2, M3, L1, R4)
- **Model:** **`gpt-5.6-terra` (`effort: 'none'`)** (chosen over Luna because our live probe showed Luna making subtle factual slips, whereas Terra `none` had 0 slips on the exact same fact-checking task!).
- **Method:** One structured JSON grading pass per completed game transcript paired with the authoritative `FactLedger`, returning item-level citations (`{ eventId, verdict, explanation }`) for:
  - **M2:** Flag any statement asserting a false vote, death, flip, or quote relative to the `FactLedger` and earlier transcript.
  - **M3:** On each day following a flip, check whether at least one living bot causally links the flip to prior ballots, vouches, or accusations.
  - **L1:** For each direct question addressed to a living bot, score `answered: true | false` on that bot's next spoken line.
  - **R4:** Flag any pair of seats exchanging ≥3 turns repeating the same argument without new evidence.
- **Estimated grader cost:** ~3,000 input / ~500 output tokens per game on Terra `none` → **~\$0.012 / game** (~**\$0.12** for 10 live games, or ~**\$0.48** for 40 games).
- **Hand-validation gate (Section 2):** Before trusting the grader on any new games, we run it on **Games A, B, and C** and manually verify its labels against our known ground-truth tags in Section 4 (must agree ≥95% on M2/M3/L1/R4).

---

## 6. Open Items for Checkpoint C4 Approval

Everything from C2 and C3 is decided. Two final items (Seed #9) need your sign-off before Phase 2 starts:

1. **Milestone order:** Confirm Milestones 1 → 6 above (cheapest bleeding-stoppers first, then Fact Ledger, Extractor, Two-Stage Split/Reflections, Eligibility/Retry/Hygiene, and Full Eval).
2. **Acceptance thresholds & Phase 2 live OpenAI validation budget:** Confirm whether the Section 2 thresholds look right as-is (with the honest latency caveat on Terra `none` warm P50 vs. 1.5 s) and how many live OpenAI games you want budgeted for Phase 2 final validation (e.g., **10 live games** — 6 six-seat + 4 twelve-seat + 10 blind-read transcripts + grader = **~\$8–\$10 total**, plus 40 free mocked/offline games for deterministic M0/M1/M4/M5/M6/R1–R3 checks, vs. the brief's full 40 live games = **~\$30–\$35 total**).
