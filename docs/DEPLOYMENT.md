# Staging and release

## Current boundary

The source contains the full text-game path, advanced-agent adapter, and shared-voice worker integration. Local deterministic tests do not establish deployed durability, real audio latency, provider account access, or an eight-point improvement in win rate. Keep paid switches off until the corresponding gates below have been demonstrated.

No Render, Postgres, or LiveKit deployment was provisioned during implementation. No paid model or audio evaluation was launched. The repository does not contain deployment credentials.

## 1. Durable text rooms

1. Create a staging Render Blueprint from `render.yaml`. Keep one coordinator instance initially. It creates the Node service, a private Postgres database, and the Python worker. Fixed hosting charges are separate from the per-game limit; review the selected plans in Render before provisioning.
2. Set `ROOM_ALLOWED_ORIGINS` to the exact staging Vercel origin (and any explicitly supported custom origin), separated by commas. Avoid wildcard preview origins.
3. Set `ROOM_PUBLIC_WS_URL=wss://YOUR-RENDER-HOST/api/rooms/socket` on the coordinator.
4. Set `ROOM_SERVICE_URL=https://YOUR-RENDER-HOST` in the Vercel staging environment. The `/api/rooms` functions forward HTTP without moving guest cookies to a different browser origin; the socket ticket goes to Render in its first frame, never in the URL.
5. Confirm `MULTIPLAYER_ENABLED=true`, `ADVANCED_AGENTS_ENABLED=false`, `SHARED_VOICE_ENABLED=false`.
6. Deploy the website, then check the Render `/api/ready` endpoint. It queries the durable store and returns 503 if state is unavailable. Production refuses to start without `DATABASE_URL`.
7. Complete six- and twelve-seat games with separate browser profiles. Restart the coordinator during a night and after a sealed vote. Verify the same guest recovers the same seat and committed choice.

Database schema initialization is transactional, serialized by an advisory lock. Rooms, commands, pending work and budget state are in a private JSONB row; each mutation uses a row lock and version check. Coordinator leases fence stale jobs. Treat the database and backups as sensitive: they include secret roles and guest token hashes. Do not expose the database to browser clients.

`docker-compose.test.yml` is an optional disposable local Postgres 17 instance at 127.0.0.1:55432. It requires a running Docker daemon. Use its explicit test credentials only for this local instance. A local memory-store test does not validate Postgres operational behavior.

## 2. Advanced strategy

1. Set the coordinator's `OPENAI_API_KEY` using the platform secret UI. Verify this account has direct API access to `gpt-5.6-terra`, `gpt-5.6-luna`, and `gpt-6-astra` before attempting a match.
2. Compare current account tariffs and supported reasoning controls against `server/providers/openai.ts`. Input cache-write and maximum output/reasoning costs must be covered by its reservation calculation.
3. Set `PROVIDER_RATES_VERIFIED=true` only after that comparison. Set `ADVANCED_AGENTS_ENABLED=true` for staging. The worker does not need the OpenAI key.
4. Run bounded tactical experiments only after supplying an explicit overall experiment budget, for example `npm run eval:agents -- --live --budget-usd 0.25 --limit 8`. The invocation refuses a missing budget and caps the entire run, not each case, at the requested amount. Credentials alone are not authorization to run paid evaluations.
5. Exercise provider refusal, timeout, malformed structured output, cancellation, retry and budget denial. Unknown provider charges must remain reserved after restart. Fall back to deterministic text when essential admission ends.

The first 200 checked-in tactical positions are a regression suite, not a fresh blinded benchmark. Create a separate held-out set for the quality promotion gate. The free paired runner compares the new deterministic strategy to an adapter of the original heuristics; it cannot prove paid-model quality.

## 3. Shared voice

1. Use **LiveKit Cloud**: permission/token revocation is part of this security design. Set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` on the coordinator.
2. Configure a LiveKit webhook pointing directly to `https://YOUR-RENDER-HOST/api/voice/livekit-webhook`, signed with the same LiveKit API key. The route verifies the signature over the raw request body. Subscribe to participant join and track publication events. Human join tokens start with publishing disabled; the authoritative webhook promotes only a present, living human in discussion.
3. Set `ROOM_WORKER_WS_URL=wss://YOUR-RENDER-HOST/api/voice/worker/socket` and `ELEVENLABS_API_KEY` on the Python worker. The Blueprint shares a generated `VOICE_WORKER_SECRET` with the coordinator; otherwise generate and configure at least 32 random characters in both places.
4. Verify ElevenLabs Scribe realtime and Flash TTS access, all eleven assigned character voice IDs, the selected language and output format. No ElevenAgents templates or per-seat browser sessions are needed for the new path.
5. Enter conservative integer microdollar upper rates: `LIVEKIT_MAX_MICROS_PER_PARTICIPANT_MINUTE`, `SCRIBE_MAX_MICROS_PER_SECOND`, and `TTS_MAX_MICROS_PER_CHARACTER`. Include any billing minimums, credits/conversion, regional/network media charges and overage rates that can apply. `$1 = 1,000,000` microdollars. If a tariff cannot be bounded by these configured units, leave voice disabled until the ledger supports it.
6. Set `PROVIDER_RATES_VERIFIED=true` and `SHARED_VOICE_ENABLED=true`. The voice availability endpoint requires an authenticated, healthy worker connection. Check two independent listeners hear the same bot audio and their own distinct human tracks. Local microphone denial must leave text usable.
7. Test two overlapping humans, interrupted AI before first audio and mid-sentence, transient worker loss, stale audio after phase change, phase microphone revocation, and old token reconnect. No unheard text may enter Town record or private agent memory. A failed permission update must stop media.

Media is admitted in short leases, TTS by submitted characters, and transcription per identified microphone. Worker disconnect, all-human absence, game end and budget denial close provider sessions. Do not enable recording, egress, video or extra metered subscriptions without extending the budget model. The worker receives public speech and microphone identities only; private role briefings stay visual.

## Release evidence

Promote each switch separately after recording evidence in `docs/RELEASE-CHECKS.md`:

- **Security/rules:** legal simultaneous actions, secret projections, actor forgery, ticket replay, prompt injection, private-memory isolation, night secrecy and cached media-token restrictions.
- **Recovery:** 30-second host transfer, 90-second proxy/reclaim, preserved committed choices, all-offline immediate suspension, two-hour recovery, coordinator/worker restart, stale work and exclusive speaker ownership.
- **UI:** complete games at390px,768px and desktop; keyboard-only controls; reduced motion; readable contrast; blocked microphone and exhausted budget.
- **Cost:** concurrent model/media admission, billing increments, physical retries, unknown outcomes, retained in-flight charges and paid shutdown before the configured limit.
- **Latency:** measure audible meaningful output at listeners, not the first generated token or provider audio byte. Warm response median≤1.5s/P95≤3s; cold first response P95≤5s; interruption P95≤400ms; bot handoff P95≤1.2s. Report actual sample sizes, regions, devices, fallback frequency and cold/warm splits.
- **Quality:** 200 newly held-out role-balanced tactical cases and paired whole games against the existing policy. Target≥8 percentage points in role-weighted win rate; report a paired 95% interval, each role's result and budget fallbacks. A passing legality suite is insufficient evidence of strength.

## Rollback

Turn off a capability's flag in Render, redeploy, and keep the frontend on the same contracts. Disabling advanced agents uses deterministic policies. Disabling shared voice closes media when the coordinator restarts, retains durable game state, and continues with text. Disable new multiplayer admission with `MULTIPLAYER_ENABLED=false` while keeping solo practice available. Preserve the database for recovery and investigate failed gates before promoting again.

## Primary references

- [Render WebSockets](https://render.com/docs/websocket) and [Blueprint specification](https://render.com/docs/blueprint-spec).
- [LiveKit participant management](https://docs.livekit.io/intro/basics/rooms-participants-tracks/participants/), [token revocation](https://docs.livekit.io/frontends/reference/tokens-grants/), [webhooks](https://docs.livekit.io/intro/basics/rooms-participants-tracks/webhooks-events/) and [billing](https://docs.livekit.io/deploy/admin/billing/).
- [ElevenLabs LiveKit integration](https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-engine/livekit-integration).
- [OpenAI Terra](https://developers.openai.com/api/docs/models/gpt-5.6-terra), [Luna](https://developers.openai.com/api/docs/models/gpt-5.6-luna) and [Astra](https://developers.openai.com/api/docs/models/gpt-6-astra).

The coordinator verifies its ElevenLabs catalog at startup when shared voice is enabled. Eleven distinct available voices are assigned in stable character order and persisted with the match. Optionally set `ELEVENLABS_CHARACTER_VOICE_IDS` to eleven comma-separated account voice IDs in `ALL_PERSONAS` order to curate the cast. An incomplete or unavailable pinned cast fails validation instead of assigning one fallback voice to every agent.

CI (`.github/workflows/ci.yml`) starts a disposable Postgres17 service and sets `TEST_DATABASE_URL`. This runs the real adapter test for row-lock spending, ticket consumption, rollback, lease fencing and re-opening private state after a store restart. Local runs skip that one test unless an explicit disposable `TEST_DATABASE_URL` is supplied. The workflow has been added; a remote CI execution still needs to be observed.
