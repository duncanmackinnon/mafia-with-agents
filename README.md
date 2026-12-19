# Mafia with Agents

A social deduction game for private tables of six or twelve. Play solo or invite friends by room code. Computer players fill the empty seats. Bluff, read the room, and vote to eliminate suspects. No accounts are required.

- **Private rooms.** The server deals secret roles, resolves night actions and counts sealed votes. Refreshing the page reconnects you to your seat.
- **Customizable creatures.** Pick a species, color, eyes and accessory. Rotate the 3D preview by dragging or using the keyboard.
- **Text play by default.** Deterministic computer players work without API keys. Shared voice and model-driven agents can be enabled on a configured deployment.

**Live demo:** [mafia-with-agents.vercel.app](https://mafia-with-agents.vercel.app/) runs solo practice: you play one seat at a local table against the deterministic computer players. Room invitations, shared voice and model-driven agents need the room coordinator, so try those by running the game locally (below) or on a full deployment ([deployment guide](docs/DEPLOYMENT.md)).

![A six-seat table during discussion, with computer players and the town record](docs/images/discussion.png)

## Run locally

Use Node.js 22, the version used by CI.

```sh
npm ci
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). Enter a name and choose solo practice or create a room. To test a guest on the same machine, open the invitation in a separate browser profile or a private window. Everyone marks themselves ready before the host deals. A second tab in the same profile reconnects the existing seat.

A Vercel preview without a configured room coordinator can run a game in the current browser. Its lobby is labeled **Local table** because invitations cannot reach other devices. Local audio, when available, plays computer voices. Players reply in text.

The code button copies the room code; the link button on the lobby invitation copies a direct invitation. Clipboard restrictions produce a selectable manual-copy field. Personal creature choices are remembered locally and can be edited in the lobby before the cards are dealt. Saving updates the appearance for everyone in the room.

By default, local rooms live in memory and disappear when the development API restarts. For optional settings, copy `.env.example` to `.env` and edit the values you need. Hosted production requires Postgres. To serve the production build locally, run `npm run build` followed by `npm start` and open [http://127.0.0.1:8787](http://127.0.0.1:8787).

## Game rules

- Six seats: two Mafia, one Sheriff, one Doctor, two Villagers. Twelve seats: three Mafia, one Sheriff, one Doctor, seven Villagers. Humans and agents share the same random role deal.
- At least one human and one agent; new guests cannot enter after dealing. Existing guests can reconnect with their cookie.
- Role reveal: 30 seconds, or all acknowledgements. Night: fixed 45 seconds. Discussion: 180/360 seconds for six/twelve seats. Vote: 30 seconds, or all ballots. Dawn/verdict: eight seconds.
- Day votes are sealed until resolution; missing votes abstain and ties eliminate nobody. Mafia can vote against teammates.
- Any player can bluff about their role, actions or voting intentions. The moderator publishes the actual ballots after voting closes.
- Mafia have a private night text channel and individual kill nominations. The largest nomination group wins; secret server randomness breaks a tie. No nomination means no kill.
- Night choices resolve simultaneously. No self-targeting, no consecutive Doctor protection when alternatives exist, and no special first-night immunity for humans.
- A disconnected seat is reserved for 90 seconds before temporary agent control. Reconnect never replaces a committed choice. Host privileges transfer after 30 seconds. When all humans disconnect, timers and paid work stop; recovery state remains available for two hours.

## Shared voice and advanced agents

The production layout is Vercel for the website, an always-on Render Node coordinator, Render Postgres, a Python media worker, and LiveKit Cloud. The worker uses identified microphone tracks, ElevenLabs Scribe realtime transcription, and ElevenLabs character TTS. One AI player speaks at a time. Players can talk over a bot without cutting it off. The next bot waits for human speech to finish. Night and eliminated-player microphone restrictions are enforced by server media permissions, with signed LiveKit webhooks checking joins and publication attempts.

When advanced agents are enabled, the models choose legal actions, including whether to speak, bluff or pass. Each seat tracks public claims, confirmed ballots and its own evidence-linked beliefs. Terra medium plans and writes the selected agent’s line. Luna can rephrase a deterministic fallback line using public information. Up to two affordable consequential calls can use Astra high. Deterministic policies cover unavailable or unfunded model calls. Voice dialogue enters the record only when playback is confirmed, up to the played portion if interrupted.

Feature switches default paid capabilities off. Model and media account access, rates, actual playback latency, and live match strength still require staging verification. The code does not treat a configured key or a passing mocked provider test as that verification.

## Spending

The per-game variable usage ceiling is US$3, excluding fixed hosting and taxes. Of this, $0.60 protects essential decisions, $0.30 is shutdown/billing headroom, and $2.10 is shared by voice and optional analysis. Model requests reserve conservative maximum input/output costs before dispatch; reasoning tokens count. Physical retries reserve separately. Unknown charges remain reserved. Scribe gets short leases per microphone; TTS reserves submitted characters; media leases reserve a conservative participant upper bound.

A deployment must enter verified account-specific upper rates and billing increments before enabling paid work. Media upper rates must include every applicable metered media charge. Reservations intentionally overestimate usage; a full twelve-seat voice game is not promised for $3. On budget exhaustion, paid sessions close and the room visibly continues with deterministic text agents.

## Development checks

```sh
npm test
npm run build
npx playwright install chromium
npm run test:e2e
npm run eval:agents
npm run eval:paired -- --pairs 8
```

The JavaScript suite covers game rules, guest sessions, private state, reconnects and provider boundaries. CI also runs the Postgres integration test. To run it locally, start the disposable database with `docker compose -f docker-compose.test.yml up -d --wait`, then set `TEST_DATABASE_URL` for `npm test` using the connection string in the deployment guide. [Local Postgres configuration](docs/DEPLOYMENT.md#1-durable-text-rooms)

The browser smoke suite uses an isolated text coordinator with paid providers disabled. It checks six- and twelve-seat rooms on desktop and phone, including invitations, role reveal and reload recovery. CI retains traces and screenshots on failure.

The optional voice worker uses Python 3.12 in CI. Run its checks in a Python virtual environment:

```sh
python -m pip install -r workers/voice/requirements.txt
python -m unittest discover -s workers/voice -p "test_*.py"
```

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

## License

MIT. See [LICENSE](LICENSE).
