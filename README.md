# Mafia — Cinematic Game Night

A private social-deduction game for friends and a cast of AI rivals. Six or twelve seats, one to eleven humans, shared text, secret roles, and a server-owned game. Empty seats are filled by agents. There are no accounts or public matchmaking.

The interface includes customizable 3D creature avatars, private role cards, an active-speaker table, a browsable Town record, and phone layouts with a roster grid and persistent actions. Choose a species, color, eyes and accessory, or shuffle a random creature. The editor supports drag and keyboard rotation; one shared WebGL renderer supplies the whole cast, with a creature illustration fallback when WebGL is unavailable. Appearance never encodes a hidden role or a suspicion score.

## Run locally

Requires Node 22 (minimum 20.19).

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:5173. Enter a name and create a room, or choose solo practice. Share the room code with another browser on the same reachable server; every human readies up before the host deals. A different browser profile represents a different guest. A second tab in the same profile reconnects the existing seat.

The code button copies the room code; the link button on the lobby invitation copies a direct invitation. Clipboard restrictions produce a selectable manual-copy field. Personal creature choices are remembered locally and can be edited in the lobby before the cards are dealt. Saving updates the appearance for everyone in the room.

No credentials are needed for deterministic text practice or local text multiplayer. Local rooms use memory unless `DATABASE_URL` is set; restarting the development API then removes those rooms. Hosted production requires Postgres. To preview the built app, run `npm run build` followed by `npm start` and open http://127.0.0.1:8787.

## Game rules

- Six seats: one Mafia, one Sheriff, one Doctor, three Villagers. Twelve seats: three Mafia, one Sheriff, one Doctor, seven Villagers. Humans and agents share the same random role deal.
- At least one human and one agent; new guests cannot enter after dealing. Existing guests can reconnect with their cookie.
- Role reveal: 30 seconds, or all acknowledgements. Night: fixed 45 seconds. Discussion: 180/360 seconds for six/twelve seats. Vote: 30 seconds, or all ballots. Dawn/verdict: eight seconds.
- Day votes are sealed until resolution; missing votes abstain and ties eliminate nobody. Mafia can vote against teammates.
- Mafia have a private night text channel and individual kill nominations. The largest nomination group wins; secret server randomness breaks a tie. No nomination means no kill.
- Night choices resolve simultaneously. No self-targeting, no consecutive Doctor protection when alternatives exist, and no special first-night immunity for humans.
- A disconnected seat is reserved for 90 seconds before temporary agent control. Reconnect never replaces a committed choice. Host privileges transfer after 30 seconds. When all humans disconnect, timers and paid work stop; recovery state remains available for two hours.

## Shared voice and advanced agents

The production layout is Vercel for the website, an always-on Render Node coordinator, Render Postgres, a Python media worker, and LiveKit Cloud. The worker uses identified microphone tracks, ElevenLabs Scribe realtime transcription, and ElevenLabs character TTS. Only one AI speaker holds the floor; human speech interrupts it. Night and eliminated-player microphone restrictions are enforced by server media permissions, with signed LiveKit webhooks checking joins and publication attempts.

Models propose legal votes and night actions. Each seat has its own evidence-linked memory and role hypotheses. The private strategy planner uses Terra medium; the public-only wording pass uses Luna with no reasoning. Up to two affordable consequential calls can use Astra high. Deterministic policies remain available when a provider is unavailable or spending cannot be admitted. Generated words become evidence only when confirmed as played; an interrupted, unheard tail is discarded.

Feature switches default paid capabilities off. Model and media account access, rates, actual playback latency, and live match strength still require staging verification. The code does not treat a configured key or a passing mocked provider test as that verification.

## Spending

The per-game variable usage ceiling is US$3, excluding fixed hosting and taxes. Of this, $0.60 protects essential decisions, $0.30 is shutdown/billing headroom, and $2.10 is shared by voice and optional analysis. Model requests reserve conservative maximum input/output costs before dispatch; reasoning tokens count. Physical retries reserve separately. Unknown charges remain reserved. Scribe gets short leases per microphone; TTS reserves submitted characters; media leases reserve a conservative participant upper bound.

A deployment must enter verified account-specific upper rates and billing increments before enabling paid work. Media upper rates must include every applicable metered media charge. Reservations intentionally overestimate usage; a full twelve-seat voice game is not promised for $3. On budget exhaustion, paid sessions close and the room visibly continues with deterministic text agents.

## Checks

```sh
npm test
npm run build
npm run test:e2e
npm run eval:agents
npm run eval:paired -- --pairs 8
python -m unittest discover -s workers/voice -p "test_*.py"
```

The JavaScript suite covers rules, real HTTP/WebSocket guest flows, private projections, sealed simultaneous choices, stale work, interrupted speech receipts, reconnect/host/proxy behavior, spending races, provider boundaries, and UI controls. Worker protocol/lifecycle checks require the packages in `workers/voice/requirements.txt`.

The browser smoke suite runs the built app against an isolated, free text coordinator. Install its browser once with `npx playwright install chromium`. It checks six- and twelve-seat games on desktop and phone layouts, separate guest sessions, direct invitations, readiness, dealing, private roles, reload recovery, dialog keyboard dismissal, and horizontal overflow. CI retains traces and screenshots on failure. Provider switches are forced off for this suite.

The 200 tactical fixtures are regression cases across 40 scenario families, balanced across the four roles. They are not a blinded proof of stronger play. The paired runner is free and bounded. Any provider evaluation requires both `--live` and an explicit overall `--budget-usd`; an unbounded paid run is refused. See [agent evaluation details](evals/README.md).

## Deployment

Follow [the staging and deployment guide](docs/DEPLOYMENT.md). `render.yaml` defines the durable coordinator, Postgres, and media worker; it does not deploy them by itself. Vercel only needs `ROOM_SERVICE_URL` for same-origin HTTP proxying. Browser WebSocket connections use short-lived single-use tickets for the Render endpoint. Never expose provider keys in `VITE_` variables.

The legacy single-player engine and provider adapters remain as regression references. They are no longer composed into the application. Browser-supplied prompts and legacy per-seat voice session endpoints are blocked in production.

## Project map

| Path | Responsibility |
| --- | --- |
| `src/shared/rooms.ts` | Explicit public/private wire contracts |
| `src/App.tsx` | Application composition |
| `src/components/RoomExperience.tsx` | Welcome, lobby, table, role cards, settings, results |
| `src/components/CharacterPortrait.tsx` | Role-neutral character artwork |
| `src/styles/cinematic.css` | Responsive cinematic design and reduced motion |
| `src/services/roomClient.ts` | Guest HTTP commands, ticket authentication, reconnect |
| `src/services/roomAudio.ts` | Shared audio playback and personal microphone controls |
| `src/domain/multiplayerEngine.ts` | Authoritative rules and simultaneous resolution |
| `server/rooms/` | Rooms, private projections, leases, persistence and game coordination |
| `server/agents/`, `server/providers/` | Strategy, memory, speech, provider adapter and budget |
| `server/gameRuntime.ts` | Integration of rooms, agent runtime and media |
| `server/voiceBridge.ts`, `server/voicePermissions.ts` | Funded worker protocol and media authorization |
| `workers/voice/` | Identified transcription, AI TTS and interruption handling |
| `server/roomProxy.ts`, `api/rooms/` | Vercel same-origin HTTP boundary |
| `evals/` | Bounded tactical and paired-game evaluation |
