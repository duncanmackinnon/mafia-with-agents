# Agent Memory & Repetition — Design Decisions

Source of truth for design decisions made during Phase 1 (brief section 0.2).

---

## Checkpoint C2 — Memory Design (2026-12-19)

### C2-1: Belief engine
- **Decision:** How should per-player beliefs be updated from spoken claims, ballots, flips, and night kills?
- **Chosen:** **Option C — Hybrid (`memory.ts` constrained weighted-worlds + async per-seat LLM belief notes).**
  - Extend `memory.ts` so revealed ballots and vouches involving flipped players update the constrained world weights immediately (passing M4 even offline and keeping 100% Sheriff/Mafia role-count invariants).
  - Run an async per-seat LLM pass at phase boundaries (Dawn and Verdict) that produces plain-English reasons per player and feeds calibrated nudges into `applyModelBeliefs`.
  - **Duncan's explicit requirement:** Ensure all three memory segments (Fact Ledger, Strategy note, Player Beliefs) directly drive **speech, voting/abstaining, and night-target decisions**, not just sit passively in context.
- **Rejected:**
  - *Option A (Extended deterministic weighted-worlds only):* Misses nuanced Mafia reasoning (kill analysis, bussing vs. sincere pushes) and yields formulaic reason strings.
  - *Option B (Pure per-seat LLM belief notes replacing `memory.ts` world-weighting):* Loses exact probabilistic role-count constraints and weakens the offline/fallback tactical scorer.

### C2-2: Claim & signal extraction
- **Decision:** How should structured signals (soft role claims like `"As villager..."`, abstain proposals, directed/answered open questions, vouches, accusations, vote commitments) be extracted from public speech?
- **Chosen:** **Option B — Table-wide background Luna extractor + simple deterministic rule fallback.**
  - Coalesce rapid human STT fragments and run one fast structured Luna call per finalized public turn *shared across the whole table* (since public speech is identical for all seats), with deterministic rule fallback for offline play.
  - Extracted claims remain explicitly tagged as unverified claims, separate from authoritative moderator facts.
- **Rejected:**
  - *Option A (Improved deterministic rules only):* Brittle on casual spoken phrasing, soft claims, and hypotheticals.
  - *Option C (Hybrid: rules for bots, Luna only for humans):* Once bots speak via models instead of templates, bot-to-bot natural phrasing would still miss regex rules and require maintaining two divergent parsers.

### C2-3: Context assembly & reflection strategy
- **Decision:** Alongside the always-present deterministic Fact Ledger, what conversation history and reflections go into every turn's prompt, and when do reflections refresh?
- **Chosen:** **Option B — Fact Ledger + last 12–15 coalesced turns + pinned high-importance events + phase-boundary reflections.**
  - Always include: (1) deterministic **Fact Ledger** (alive/dead, every flip, every round's ballots with flip-voter joins, night outcomes, LYLO/mistakes-remaining, abstain legality), (2) per-seat **Strategy & Belief Reflection** refreshed asynchronously at **Dawn and Verdict** (during the 8 s pause, combined with the C2-1 belief pass, plus on rare mid-day Sheriff claims), (3) **Open Questions**, seat's **Own Previous Lines**, and **Recent Table Lines**, and (4) **Last 12–15 coalesced turns** + deterministically pinned high-importance events (flips, role claims, contradictions, vote switches).
  - **Duncan's explicit requirement:** Wire these memory segments directly into speech, voting/abstain, and night decision selection so they actively power decisions.
- **Rejected:**
  - *Option A (Fact Ledger + 20-turn sliding window, no reflections):* Drops important early-round arguments/vouches in longer 12-seat games and omits an explicit Strategy segment.
  - *Option C (Full coalesced transcript + per-turn reflection):* Unbounded token growth in 12-seat games, higher latency, context dilution, and budget risk.

---

## Checkpoint C3 — Reasoning, Repetition, Fallback & Budget (2026-12-19)

### C3-1: Turn-time speech & reasoning split
- **Decision:** Which model architecture should produce a bot's spoken line at turn time?
- **Chosen:** **Option B — Two-stage split: Background Terra `medium` (Dawn/Verdict reflections + Vote/Night decisions) + Turn-time Terra `none` (fast speech over ledger & reflection).**
  - Measured live: Terra `none` hit 1.36 s first token / 2.29 s total (~2× faster than Terra `medium`'s 4.6–5.1 s), \$0.0016/speech, with 0 factual slips (vs. Luna's 2 subtle factual slips on the same scene).
- **Rejected:**
  - *Option A (Monolithic Terra `medium` at turn time):* 4.6–5.1 s latency misses the 1.5 s median / 3.0 s P95 targets and leaves a wide window for human STT `cancelDraft` aborts.
  - *Option C (Background Terra `medium` + Turn-time Luna `none`):* Faster (~1.36 s), but live testing showed Luna making factual slips on past events, risking acceptance bar M2.

### C3-2: Replacing the `meaningfulDiscussionEvents` gate
- **Decision:** When should the model run during discussion, and what replaces the broken regex + `planKey` gate?
- **Chosen:** **Option B — Deterministic "something new to react to" pass-gate + ALWAYS model when speaking.**
  - A living seat is eligible to speak only if: (1) it hasn't spoken yet today, (2) a living human spoke since its last line, (3) a living player directly addressed/asked it an unanswered question today, or (4) a newly extracted major claim, contradiction, or flip occurred since its last line (bounded by a per-day cap, tighter on no-kill Day 1).
  - If ineligible, the seat passes silently (0 ms, \$0, never a template). When eligible, it always invokes the model; turn state is only marked consumed *after* speech commits (fixing `EXTRA-1` `planKey` poisoning), and the model may still return `pass`.
- **Rejected:**
  - *Option A (Model on every turn with only a per-phase cap):* Wastes calls when nothing changed and risks chatty Day 1s.
  - *Option C (Extra Luna "should I speak?" pre-call):* Adds 600–900 ms onto every spoken turn.

### C3-3: Budget coupling & OpenAI spend split
- **Decision:** Should ElevenLabs voice spending be decoupled from the ~\$3 OpenAI ledger and the 5× byte-bound over-reservation fixed?
- **Chosen:** **Option B — Decouple voice from the dedicated ~\$3 OpenAI ledger + fix token estimation (`ceil(utf8Bytes / 3) + 256`) + explicit OpenAI split.**
  - Remove `upcomingVoiceMicros` from blocking OpenAI calls. Split the dedicated OpenAI ledger into \$0.60 protected essential (votes/night), \$0.30 overhead headroom, and \$2.10 shared (speech, reflections, Luna extraction, up to 2 Astra calls). Keep voice metering behind a separate configurable cap/flag so ElevenLabs billing can be re-enabled later if credits end.
- **Rejected:**
  - *Option A (Keep combined \$3 ledger, only fix byte bound):* Voice alone spent \$1.66/game and degraded 16/20 12-seat games in simulation.
  - *Option C (Keep combined ledger, raise cap to \$6):* Conflates free ElevenLabs credits with real OpenAI spend and obscures T1 cost tracking.

### C3-4: Repetition guard
- **Decision:** What should the post-generation repetition guard do when a candidate spoken line overlaps too much with an earlier line?
- **Chosen:** **Option B — Pre-call pair-exchange cap (R4) + post-call game-wide exact & 8-word n-gram / cliché guard + at most 1 fast Terra `none` retry with explicit avoid-phrase feedback, then silent `pass` if still overlapping.**
  - Guarantees R1 = 0 and R2 = 0 deterministically while preserving direct-question answers (L1) via a single ~1.8 s / \$0.0016 retry when needed (0 ms / \$0 on ~95%+ of turns).
- **Rejected:**
  - *Option A (Reject & pass silently with no retry):* Risks dropping answers to direct questions (hurting L1) whenever a seat echoes an 8-word phrase from the question.
  - *Option C (Multi-retry up to 3× or semantic embedding similarity):* Adds latency spikes and unnecessary API/infra complexity.

### C3-5: Deterministic fallback behavior
- **Decision:** What should the deterministic speech path do when OpenAI is unavailable (transient live failure vs. offline / budget-exhausted text mode)?
- **Chosen:** **Option A — Silent `pass` (logged) on transient live-mode failures; rewritten ledger-safe, varied deterministic fallback ONLY for offline / budget-exhausted text mode.**
  - Keeps live voice games free of jarring canned templates (protecting A1 and H1) while keeping local offline play and existing deterministic tests working with a fixed, Fact-Ledger-backed fallback (never addresses dead players, current-day threads only, checks actual ballots/flips, varied by `gameId + seatId + round`, duplicate-guarded). Vote/Night phases keep deterministic legal fallback (with no-info Day 1 abstain support) so games never stall.
- **Rejected:**
  - *Option B (Emit deterministic template on every transient live failure):* Lets robotic lines leak into live voice play on brief API hiccups.
  - *Option C (Remove deterministic discussion speech completely):* Breaks offline free-text play without API keys and existing offline evals.

---

## Checkpoint C4 — Plan Approval, Milestone Order & Validation Budget (2026-12-19)

### C4-1: Milestone order
- **Decision:** Order of Phase 2 tracer-bullet milestones.
- **Chosen:** **Option A — Bleeding-stoppers first: M1 → M2 → M3 → M4 → M5 → M6.**
  - Lands cheap, high-leverage correctness fixes (M0, M5, R1, R2, `EXTRA-1`) first so later memory and two-stage reasoning work builds on a clean baseline.
- **Rejected:**
  - *Option B (Core memory & two-stage split first):* Leaves dead-player and echo-loop bugs active longer during intermediate testing.

### C4-2: Acceptance thresholds & Phase 2 live validation budget
- **Decision:** Acceptance thresholds and live OpenAI test budget for Milestone 6 final validation.
- **Chosen:** **Option A — Keep Section 2 thresholds as written; validate with 40 free simulated/deterministic games + 10 live OpenAI games (6 six-seat + 4 twelve-seat, also supplying the 10 blind-read transcripts) + Terra `none` rubric grader (~\$7–\$9 total).**
  - Measure warm prompt-cached Terra `none` latency honestly in M6; if warm P50 exceeds 1.5 s, raise a decision card with the exact measurement rather than moving the threshold silently.
- **Rejected:**
  - *Option B (40 live OpenAI games, ~\$31–\$35):* Unnecessary API spend when free suites cover structural invariants and 10 live games cover real language/memory/latency grading.
  - *Option C (Pre-emptively relax P50 latency to 2.0 s):* Keep the original target until measured warm.

---

## Phase 2 Mid-Validation Decisions (2026-12-19)

### P2-1: Turn-time discussion speech schema & latency
- **Decision:** How should discussion turns handle structured output to meet the 1.5 s warm P50 latency target?
- **Chosen:** **Option A — Lean `SPEECH_DECISION_SCHEMA` (`{ action, targetId, statement, claimKind }`, streaming) on Terra `none` for discussion turns** (keeping full `DECISION_SCHEMA` on Terra `medium` for Vote, Night, and phase reflections).
  - Measured in live probe: cuts warm Terra `none` speech latency from **3,189–3,449 ms → ~1,366 ms** (700–1,273 ms first sentence), cuts discussion speech cost ~28%, keeps 0 factual slips (`M2`), and removes `evidenceIds` from discussion prompts.
  - Mid-day beliefs continue updating deterministically + via the table-wide Luna extractor on every speech, with full Terra `medium` belief/strategy updates at phase boundaries and Vote/Night.
- **Rejected:**
  - *Option B (Lean schema on Luna `none`):* Slightly faster (~1.16 s) and cheaper, but made factual slips in both live probes, risking `M2`.
  - *Option C (Keep full 7-field `DECISION_SCHEMA` and relax P50 target to 3.5 s):* Leaves voice play sluggish and vulnerable to human STT interruptions.

### P2-2: 12-seat phase-reflection cadence & budget headroom
- **Decision:** How often should Terra `medium` phase reflections run so 12-seat games stay inside the \$2.10 `routine` pool and ~\$3/game target?
- **Chosen:** **Option B — Dawn reflections for all living seats + Verdict reflections only for Night-active roles (Mafia, Sheriff, Doctor; skip Villagers at Verdict).**
  - Preserves pre-Night Strategy Note & belief refreshes for every role that actually acts at Night while eliminating wasted Verdict reflections for Villagers (whose notes were overwritten 45 s later at Dawn without ever being used), cutting 12-seat reflection calls by ~30%.
- **Rejected:**
  - *Option A (Dawn-only reflections for all seats):* Saves more (~50%), but drops the pre-Night Strategy Note refresh for Mafia/Sheriff/Doctor before Night actions.
  - *Option C (Keep Dawn + Verdict for all seats and raise 12-seat budget cap to \$5):* Exceeds the ~\$3/game target and still pays for unused Villager Verdict reflections.

### P2-3: Majority "Call the vote" quorum (humans + agents)
- **Decision:** How should living agents decide when to call the vote toward a majority table quorum (`> living / 2`) so one player cannot invoke the vote unilaterally and bots do not loop to fill remaining clock time?
- **Chosen:** **Option A — Hybrid: model `readyToVote` boolean in `SPEECH_DECISION_SCHEMA` + deterministic belief-readiness fallback, advancing once a strict majority of living players (`Math.floor(living / 2) + 1`, humans + agents combined) signal ready across BOTH Round 0 ("Begin Night 1") and Day 1+ ("Call the vote").**
  - Any living human (host or guest, solo or multiplayer) sees live quorum progress (`2 of 4 ready for Night 1` / `2 of 4 ready to vote`) and registers their call; no single player ends opening talk or Day discussion unilaterally.
  - Bots call ready via the model's `readyToVote` flag OR proactive per-tick deterministic readiness (Round 0 greeting complete, public vote/abstain commitment stated today, confirmed Sheriff check, belief separation, or yielded saturation), and stop looping on generic vote echoes once already committed.
- **Rejected:**
  - *Option B (Pure deterministic belief-readiness):* Less sensitive to live conversational moments such as a fresh Sheriff counterclaim.
  - *Option C (Model `readyToVote` only, no deterministic fallback):* Fails when bots yield early via the deterministic pass-gate (`nothing-new`) or run in offline mode.





