# Mafia — Voice Game

A complete, voice-first game of Mafia for one human and five distinct AI characters. The game is fully playable without credentials, then upgrades to five isolated live-agent conversations through one shared ElevenLabs Agent template, automatically routed reasoning LLMs, and ElevenLabs speech when configured.

## What is included

- Six-player rules engine: 2 Mafia, 1 Sheriff, 1 Doctor, 2 Villagers
- Day-zero introductions so the player cannot die before meeting the cast
- Simultaneous night resolution, Doctor protection, Sheriff investigations, role reveals, votes, ties, eliminations, and win checks
- Five stable seats/voices with seeded random public names and rotation across 18 strategy-complete archetypes
- 9,216 deterministic personality profiles composed from archetype, reasoning lens, social tactic, cadence, and numeric behavior traits
- Private role-scoped prompt builder that excludes private transcript entries from other agents
- Copyable game seeds that reproduce roles, personality assignments, suspicion updates, local dialogue, live-model assignments against the same model catalog, votes, and night choices
- Deterministic strategy engine with per-agent suspicion maps and trait-aware discussion, voting, and night targeting
- Ordered voice queue so characters never talk over one another
- A silent deterministic text demo plus direct-from-click Web Speech recognition for microphone input
- Actionable microphone permission/device errors plus a MediaRecorder → ElevenLabs Scribe fallback when configured
- Optional text-only ElevenLabs Agent turns using one shared template, app-generated private prompts, and provider-diverse LLM routing
- Separate per-character TTS voices and speech models, applied after the reasoning turn
- Secure Node proxy: the ElevenLabs API key is never placed in a `VITE_` variable or sent to the browser
- Responsive lobby, round table, transcript, voting, private role panel, and redacted prompt studio

## Run it

Requirements: Node.js 20 or newer.

```bash
npm install
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). Without credentials, the deterministic text demo is selected automatically and needs no account or API key.

Other commands:

```bash
npm test          # rules, win conditions, voting, and prompt-secrecy tests
npm run build     # type-check and build the production client
npm start         # locally serve the API and an existing dist/ build on port 8787
npm run check:agent  # verify the live shared Agent permissions
npm run setup:agent  # safely configure the shared Agent permissions/events
```

## Enable ElevenLabs

1. Copy `.env.example` to `.env`.
2. Set `ELEVENLABS_API_KEY` and one shared `ELEVENLABS_AGENT_ID` in `.env`.
3. Run `npm run setup:agent`. It preserves the Agent's existing configuration while enabling the minimum runtime overrides and text response events Mafia needs.
4. Run `npm run check:agent`, then restart `npm run dev`.
5. Open **Voice studio** in the lobby to inspect or change the automatically assigned character voices and speech models.

There are no per-seat Agent IDs. Mafia rebuilds each NPC's authorized role, beliefs, negotiation strategy, personality, and public context in the app, then sends that private system prompt through a new one-shot conversation with the shared template.

Reasoning LLMs are also automatic. By default, the server discovers the workspace's active catalog from `/v1/convai/llm/list`, removes deprecated entries, and builds a latency-conscious, provider-diverse deck. Set the optional comma-separated `ELEVENLABS_LLM_MODELS` variable to use a specific global cost/latency allowlist instead. The game seed and seat position deterministically assign that deck, so no personality needs separate ElevenLabs configuration.

The reasoning LLM and the speech model are separate choices: the routed LLM writes the turn, while `eleven_flash_v2_5`, `eleven_multilingual_v2`, or `eleven_v3` voices the accepted line. Distinct workspace voices are assigned automatically and can be changed in Voice studio. In Agentic mode, failed reasoning skips and reports the turn instead of substituting deterministic dialogue. If ElevenLabs TTS fails, the line stays silent and reports the error rather than falling back to robotic browser speech.

The onboarding guide uses one server-owned ElevenLabs voice that is reserved from the player cast. It explains the rules first, reveals the human role privately second, and coaches the first night, discussion, and vote with visual coach marks. The sequence advances on its own; only real choices such as selecting a target, speaking, or voting require input. It defaults to the neutral River voice; set the optional `ELEVENLABS_GUIDE_VOICE_ID` variable to choose another workspace voice without exposing that choice to the browser.

### Deterministic personality testing

The lobby exposes the strategy seed. Copying the same seed reproduces the role draw, randomized public agent names, hidden personality profiles, local dialogue, belief updates, votes, and night actions. Generate a new seed to rotate the table.

In Agentic mode, the same seed also reproduces the personality inputs, generation temperature, and routed LLM for every stable seat while the server uses the same model catalog. Provider sampling, catalog changes after a server restart, and upstream model updates mean the exact live prose is intentionally not guaranteed to replay word-for-word.

Each NPC receives one unique archetype per game (until the 18-archetype library is exhausted), then seeded modifiers are layered on top:

- 8 reasoning lenses
- 8 social/negotiation tactics
- 8 speaking cadences
- 8 numeric traits, including assertiveness, risk tolerance, trust, volatility, independence, and evidence focus

These values change target scoring and belief updates as well as wording. Open **Voice & prompt studio** during a game to inspect the selected seat's complete redacted personality profile.

### Mobile and responsive behavior

The lobby, game table, transcript, onboarding guide, action dock, and voice settings adapt from small phones through tablets and desktop. Mobile layouts use dynamic viewport units so browser chrome and the on-screen keyboard can resize the UI, respect device safe areas, keep primary controls at least 44×44 pixels, and collapse the game into a scrollable single-column flow without horizontal page scrolling.

### Microphone behavior

- In text Demo mode, Mafia starts browser recognition directly from the mic click. It does not open and immediately close a throwaway microphone stream before dictation begins.
- Without an ElevenLabs key, current Chrome/Edge browser speech recognition supplies live interim and final text. Typed input always remains available.
- With `ELEVENLABS_API_KEY` configured, Mafia records a short clip locally, sends it through the server-side proxy to ElevenLabs Scribe v2, and inserts the returned transcript for review before submission.
- Microphone capture requires `localhost` or HTTPS. Embedded previews and some WebViews block microphone permission; in that case, open `http://127.0.0.1:5173` directly in Chrome or Edge. If permission was previously blocked, use the microphone icon in the address bar to choose **Allow**, then try again.

### ElevenLabs Agent checklist

Create one neutral Agent template and place its ID in the server-side `ELEVENLABS_AGENT_ID` variable. Mafia supplies every seat's identity and strategy at runtime. In that template's Security settings:

- Enable the **System prompt** override.
- Enable the **LLM** override.
- Enable the conversation **Text only** override.
- Add `agent_response`, `agent_chat_response_part`, and `agent_response_complete` to client events.
- Prefer no unsolicited first message for the one-turn adapter.
- Keep the template neutral and free of privileged tools or knowledge bases; all game-specific behavior comes from the private runtime prompt.
- Do not create or paste Agent IDs for individual seats. Mafia selects each reasoning model from the server-controlled pool.

`npm run setup:agent` applies this checklist automatically. `/api/health` also reads the live Agent configuration instead of treating the presence of an Agent ID as proof of readiness; a broken shared Agent is shown and blocked in the lobby rather than silently falling back to deterministic dialogue.

Current ElevenLabs references:

- [Create an Agent](https://elevenlabs.io/docs/eleven-agents/api-reference/agents/create)
- [Agent WebSocket protocol](https://elevenlabs.io/docs/eleven-agents/api-reference/eleven-agents/websocket)
- [Runtime overrides](https://elevenlabs.io/docs/eleven-agents/customization/personalization/overrides)
- [Client events](https://elevenlabs.io/docs/eleven-agents/customization/events/client-events)
- [Streaming text-to-speech](https://elevenlabs.io/docs/api-reference/text-to-speech/stream)
- [Speech-to-text / Scribe](https://elevenlabs.io/docs/api-reference/speech-to-text/convert)
- [Voice search API](https://elevenlabs.io/docs/api-reference/voices/search)

`eleven_flash_v2_5` is the default TTS speech model because it keeps spoken turns responsive. `eleven_multilingual_v2` and `eleven_v3` remain available in the studio for quality or dramatic narration. These are not the reasoning LLMs returned by `/v1/convai/llm/list`.

## Architecture

```text
React game table
  ├─ pure Mafia rules + legal-action validation
  ├─ private prompt composer per NPC
  ├─ seeded personality composer + deterministic strategy engine
  ├─ microphone / typed player dialogue
  └─ serialized speech playback
             │
             ▼
Express provider proxy
  ├─ GET  /api/elevenlabs/voices
  ├─ GET  /api/elevenlabs/models
  ├─ POST /api/elevenlabs/agent-turn
  ├─ POST /api/elevenlabs/transcribe
  ├─ POST /api/elevenlabs/guide-speech
  └─ POST /api/elevenlabs/speech
             │
             ▼
Shared ElevenLabs Agent template + routed reasoning LLMs + TTS
```

The game engine—not the language model—owns role assignment, legal targets, night resolution, voting, elimination, and victory. Dialogue is never parsed to infer a structured game action.

Each NPC prompt contains:

1. Immutable game and safety rules
2. Rotating archetype, reasoning lens, negotiation tactic, cadence, and numeric behavior traits
3. That NPC's private role module
4. Only that NPC's authorized knowledge and fallible working reads
5. The current living cast, revealed roles, and phase
6. Its own prior commitments, direct challenges, and public vote history
7. A bounded public transcript with private entries removed
8. A phase-specific objective and enforced 55-word spoken-output limit

ElevenLabs Agent conversations are one-shot and text-only. Every seat uses the same server-owned template ID, but receives its own complete prompt and deterministic model assignment. This keeps seats isolated, lets the current authorized state be rebuilt every turn, and avoids Agent Transfer, whose shared conversation history is a poor fit for hidden-role players.

## Deploy on Vercel

This repository deploys as a Vite static site plus explicit Node.js Vercel Functions for each API route. The frontend stays on the same origin as the API, so the browser continues to call `/api/*` without a production URL or CORS setting. The local listener in `server/local.ts` is not used by Vercel; the files under `api/` export the same Express app for their matching routes.

1. Push the repository to GitHub, then import it as a Vercel project.
2. Vercel reads `vercel.json` and runs `npm run build`, publishing `dist/` and the `/api/*` function.
3. In Vercel Project Settings, set `ELEVENLABS_API_KEY` and `ELEVENLABS_AGENT_ID` for both Preview and Production. Set `ELEVENLABS_GUIDE_VOICE_ID` and `ELEVENLABS_LLM_MODELS` only if you use those overrides.
4. Do not configure `PORT`, copy `.env`, or use a `VITE_` prefix for any ElevenLabs value. Keep the API key server-side.
5. Run `npm run check:agent` locally after changing the shared Agent template. It validates the required template capabilities without exposing credentials to the browser.

The function allows 60 seconds for the longest ElevenLabs calls. Microphone uploads are capped at 4 MB so they stay below Vercel's function request-body limit; keep a recording brief if the game asks you to retry.

## Security notes

- Keep `.env` out of source control; it is already ignored.
- Use an ElevenLabs key restricted to the required endpoints, with an account credit limit.
- Keep both `ELEVENLABS_API_KEY` and the shared `ELEVENLABS_AGENT_ID` server-side. Neither is accepted from or returned to the browser.
- Signed Agent URLs are minted and consumed internally for one-shot turns. There is no public signed-URL proxy endpoint.
- Incoming text, route metadata, temperature, voice IDs, and TTS model IDs are validated before provider calls. Reasoning LLMs come only from the server-discovered catalog or `ELEVENLABS_LLM_MODELS`, never an arbitrary browser value.
- TTS text is capped, requests time out, and provider errors return controlled responses.
- Vercel serves basic anti-sniffing, framing, referrer, and same-origin microphone headers from `vercel.json`; deploy the API key with an account credit limit and endpoint restrictions.
- Keep the shared template tool-free unless every runtime personality is meant to inherit the same carefully scoped capability.
- The redacted prompt studio never renders a live NPC's role or investigation ledger.

This version is a local, single-player experience. The role state lives in the local React game for instant play, so browser developer tools are outside its secrecy boundary. For hosted multiplayer, move `GameState` and its public/private selectors into the Node process, issue an opaque game token, and send the client only its authorized view.

## Project map

- `src/domain/gameEngine.ts` — state transitions, night actions, discussion heuristics, votes, wins
- `src/domain/agentRouting.ts` — seeded provider-diverse reasoning-model deck and personality-aware temperature
- `src/domain/personalities.ts` — 18 archetypes and seeded personality composition
- `src/domain/prompts.ts` — private role-scoped prompt composition
- `src/domain/roster.ts` — persona, voice, and strategy defaults
- `src/App.tsx` — orchestrated turns and complete game flow
- `src/services/elevenlabs.ts` — live Agent, transcription, voice-assignment, and TTS adapters
- `src/hooks/useSpeechInput.ts` — permission-aware Web Speech and recorded-audio input
- `server/app.ts` — reusable Express API: Agent template, LLM catalog/routing boundary, Agent WebSocket, Scribe, and TTS proxies
- `server/local.ts` — local-only API listener and static `dist/` preview server
- `api/**/*.ts` — explicit Vercel function entry points for the health, Agent, Scribe, voice-catalog, and TTS routes
- `vercel.json` — Vite build, function-duration, and security-header configuration
- `src/domain/agentRouting.test.ts` — deterministic model diversity and temperature checks
- `src/services/elevenlabs.test.ts` — browser request boundary for shared Agent turns
- `src/domain/gameEngine.test.ts` — deterministic engine and secrecy checks
- `src/hooks/useSpeechInput.test.ts` — microphone lifecycle, retry, error, and transcript-segment checks
