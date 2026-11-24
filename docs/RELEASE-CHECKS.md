# Release checks — 2026-09-13

Status: local implementation validated; production promotion is still gated.

## Completed locally

- Clean `npm ci` succeeded after updating the test runner and a transitive dependency. `npm audit` reported zero vulnerabilities.
- Full JavaScript/TypeScript suite after creature customization: 462 passed, 1 skipped. The skipped test requires an explicitly configured disposable Postgres instance.
- Production type-check and Vite build succeeded. The 3D renderer and LiveKit client are separate dynamic imports; their optional bundles produce size advisories.
- Python media-worker checks: 19 passed, covering independent human VAD, caption alignment, cancellation, warming pools and session/lease cleanup. No real microphone or provider was used by those tests.
- Tactical regression: 200/200 passed, balanced 50 per role across 40 scenario families. These are checked-in regressions, not newly blinded quality evidence.
- Backend tests complete six- and twelve-seat games through authenticated commands and exercise simultaneous choices, private projections, ticket replay, stale/deadline work, command deduplication, reconnect, host transfer, temporary control, lease fencing and budget races.
- UI was inspected in the browser at 390px, 768px and 1280px. Welcome/lobby, role reveal, acknowledgement, sealed night action, discussion, roster and Town record were exercised. Native dialogs support keyboard dismissal and return focus. Component tests cover reduced-motion layout contracts, voice denial, overlapping captions, reconnect controls and preserving failed action drafts.
- Creature follow-up: all six species and a twelve-seat lobby/game rendered successfully with WebGL. Pointer rotation, keyboard rotation/reset, phone/tablet/desktop layouts and saved appearance after reconnect were checked. One shared renderer supplies cached roster portraits; a procedural creature illustration covers missing WebGL. New room tests enforce self-only lobby customization and role-independent appearances.
- Invitation follow-up: browser clipboard contents were verified for raw room codes and separate direct invite URLs. All 7 final clipboard checks pass, including denial, selectable manual copy, focus restoration, unresolved permission prompts and delayed-write races across controls. The pending-write guard was checked after the full-suite run above; the final production build includes it.
- Free whole-game comparisons are recorded separately: the initial policy in `paired-baseline-2026-09-13.json` and the final dialogue refinement in `paired-final-2026-09-13.json`. No paid provider calls were made.

## Gates still open

- Provision Render/Postgres/LiveKit staging and observe remote CI's real database test. A Docker CLI was present locally, but no running daemon or installed Docker Desktop/database was available.
- Verify account access to the configured OpenAI models and ElevenLabs voices. Enter verified upper tariffs and billing increments before enabling paid features.
- Exercise actual shared audio with independent clients, microphone permissions, overlap, interruption and worker/network restart. The worker and controller tests use synthetic/mocked streams; they do not prove real playback latency.
- Measure listener-side meaningful audio against warm median 1.5s / P95 3s, cold P95 5s, interruption P95 400ms and handoff P95 1.2s targets, including the consequential discussion-planning path and budget fallbacks.
- Complete staged full-game UI walkthroughs, including results/rematch, on phone/tablet/desktop and real assistive technology. The local browser inspection is not a replacement for those staging sessions.
- Run newly held-out tactical and paired provider games with an explicit overall paid-run budget. The initial free comparison did not meet the required 8-point improvement; regression accuracy and legal actions do not establish stronger playing ability.

`SHARED_VOICE_ENABLED` and `ADVANCED_AGENTS_ENABLED` remain off by default. No public deployment, paid evaluation, or claim of improved win rate is included in this local release.

## Final free whole-game comparison

The final 400-game run (200 pairs, 25 original seed clusters) measured 28.0% role-balanced focal-seat wins for the candidate and 31.0% for the original policy adapter: −3.0 percentage points, paired 95% interval [−8.0,+1.5] points. Per-role candidate/original: Villager 14/12%, Sheriff 6/12%, Doctor 14/12%, Mafia 78/88%. There were no draws or invalid-action fallbacks, no provider calls, and no usage cost.

The 8-point improvement gate did not pass. The interval does not establish superiority or a clear regression. These are scripted deterministic opponents and one changed focal seat per pair; paid models and human/voice play remain unmeasured. The report includes source hashes so later changes are distinguishable. See `paired-final-2026-09-13.json`.
