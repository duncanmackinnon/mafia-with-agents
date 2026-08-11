# Mafia — Voice Game

A complete game of Mafia for one human and either five or eleven distinct AI characters. It is fully playable as a deterministic text game without credentials, then upgrades to a two-Agent ElevenLabs system: one private shared strategist plans each opening and one shared live voice Agent receives the current seat's role, personality, LLM, and voice dynamically.

## What is included

- Selectable six-player quick game (2 Mafia, 1 Sheriff, 1 Doctor, 2 Villagers) or 12-player full village (3 Mafia, 1 Sheriff, 1 Doctor, 7 Villagers)
- Day-zero introductions so the player cannot die before meeting the cast
- Simultaneous night resolution, Doctor protection, Sheriff investigations, role reveals, votes, ties, eliminations, and win checks
- Eleven stable seats/voices with seeded random public names and rotation across 18 strategy-complete archetypes
- 9,216 deterministic personality profiles composed from archetype, reasoning lens, social tactic, cadence, and numeric behavior traits
- Private role-scoped prompt builder that excludes private transcript entries from other agents
- Copyable game seeds that reproduce roles, personality assignments, suspicion updates, local dialogue, live-model assignments against the same model catalog, votes, and night choices
- Deterministic strategy engine with per-agent suspicion maps and trait-aware discussion, voting, and night targeting
- Sequential Agent seats with natural human barge-in, so the player can interrupt the current speaker without five NPCs talking over one another
- Rotating four-Agent discussion groups at the 12-player table, keeping large rounds focused while eventually giving every living seat the floor
- A credential-free deterministic text game with no robotic browser speech
- Selectable microphone input for the real-time ElevenLabs conversation
- A central round-table hourglass with one shared discussion cap: up to three minutes for six players or six minutes for twelve
- Optional private ElevenLabs orchestrator turns using one shared template, app-generated role prompts, and provider-diverse LLM routing with a quality floor
- Browser-to-Agent WebRTC audio from one shared live voice Agent, with server-authorized short-lived tokens, live VAD, interruption correction, and dynamic prompt/LLM/voice overrides
- Evidence-gated Day 1 openings: an Agent must gather public statements before accusing a specific player unless the Sheriff has a genuine confirmed result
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
npm run check:agents  # verify both shared Agent templates
npm run setup:agents  # configure both; creates the live voice Agent when it is missing
```

## Enable ElevenLabs

1. Copy `.env.example` to `.env`.
2. Set `ELEVENLABS_API_KEY` and the existing private orchestrator's `ELEVENLABS_AGENT_ID` in `.env`.
3. Run `npm run setup:agents`. It configures the strategist and, when `ELEVENLABS_VOICE_AGENT_ID` is blank, creates one shared live voice Agent and saves its ID to `.env`.
4. Run `npm run check:agents`, then restart `npm run dev`.
5. Open **Voice studio** in the lobby to inspect or change the automatically assigned character voices.

There are no per-seat Agent IDs. Mafia rebuilds each NPC's authorized role, beliefs, negotiation strategy, personality, and public context for every turn. The strategist generates the seat's evidence-grounded opening line. That line becomes the live Agent's first message, while the same authorized seat prompt, routed LLM, `seat_name`, `personality`, `speaking_style`, `voice_signature`, and `voice_id` are applied to the WebRTC conversation. This lets follow-up speech reason from the correct role and Sheriff ledger instead of merely performing a frozen draft.

Reasoning LLMs are also automatic. By default, the server discovers the workspace's active catalog from `/v1/convai/llm/list`, removes deprecated entries, excludes lite, nano, mini, Haiku, Qwen, and similar weak models whenever at least two strong providers are available, then builds a provider-diverse live-turn deck. Set the optional comma-separated `ELEVENLABS_LLM_MODELS` variable to use a specific global allowlist instead. The game seed and stable seat deterministically assign that deck, so no personality needs separate ElevenLabs configuration.

The routed strategist supplies each opening; the routed live Agent owns the ensuing spoken exchange. Distinct workspace voices are assigned automatically and can be changed in Voice studio. There is no standalone NPC TTS endpoint, browser speech fallback, recorded-message review step, or Send button in voice mode. A failure in either Agent stops and reports the round instead of substituting deterministic dialogue or robotic browser speech.

The onboarding guide uses one server-owned ElevenLabs voice that is reserved from the player cast. It explains the rules first, reveals the human role privately second, and coaches the first night, discussion, and vote with visual coach marks. The fixed opening cue is preloaded in the lobby through a cacheable streaming response, so playback can begin with the game transition instead of waiting for a complete MP3 download. The sequence advances on its own; only real choices such as selecting a target, speaking, or voting require input. It defaults to the neutral River voice; set the optional `ELEVENLABS_GUIDE_VOICE_ID` variable to choose another workspace voice without exposing that choice to the browser.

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

- Text mode is intentionally text-only. It never synthesizes NPC speech or pretends a recorded message is a live conversation.
- In ElevenLabs mode, select a microphone in the lobby, Voice & prompt studio, or live-discussion panel. The chosen device is passed directly to the ElevenLabs WebRTC SDK.
- Press **Join live table** once for the browser's required microphone permission. After that, speech streams continuously during each active seat; VAD ends human turns automatically and there is nothing to review or send.
- Speak while an Agent is talking to interrupt it. ElevenLabs stops playback, sends the interruption to the Agent, and returns a corrected truncated transcript for the town record.
- After a short natural silence, the table hands off to the next NPC automatically. Later rounds reconnect automatically after the first successful join.
- The central hourglass starts when you join the live table and counts down one shared limit across every Agent handoff. The round can move to voting early when the scheduled conversation finishes.
- Microphone capture requires `localhost` or HTTPS. Embedded previews and some WebViews block microphone permission; in that case, open the site directly in Chrome or Edge. If permission was previously blocked, use the microphone icon in the address bar to choose **Allow**, then try again.

### ElevenLabs Agent checklist

The private orchestrator uses `ELEVENLABS_AGENT_ID`. In that template's Security settings:

- Enable the **System prompt** override.
- Enable the **LLM** override.
- Enable the conversation **Text only** override.
- Add `agent_response`, `agent_chat_response_part`, and `agent_response_complete` to client events.
- Prefer no unsolicited first message for the one-turn adapter.
- Keep the template neutral and free of privileged tools or knowledge bases; all game-specific behavior comes from the private runtime prompt.
- Keep this Agent text-only. It never produces player audio.

The shared live voice Agent uses `ELEVENLABS_VOICE_AGENT_ID`. It must:

- Run with text-only mode disabled.
- Include the `seat_name`, `personality`, `speaking_style`, and `voice_signature` variables in its system prompt.
- Allow the **System prompt**, **LLM**, and **First message** overrides.
- Allow the **Voice ID** override.
- Emit `audio`, `agent_response`, `agent_response_complete`, `agent_response_correction`, `user_transcript`, `tentative_user_transcript`, `interruption`, and `vad_score` client events.
- Use normal turn eagerness, a 30-second turn timeout, interruptions enabled, and soft-timeout filler disabled.
- Have no privileged external tools or stored hidden knowledge. Its authorized per-seat game context is supplied only for the current live connection.
- Remain a single shared Agent. Do not create Agent IDs for individual seats.

`npm run setup:agents` applies both checklists automatically and creates the live voice Agent when needed. `/api/health` reads both live configurations instead of treating IDs as proof of readiness; voice mode remains blocked until both pass.

Current ElevenLabs references:

- [Create an Agent](https://elevenlabs.io/docs/eleven-agents/api-reference/agents/create)
- [React SDK and WebRTC sessions](https://elevenlabs.io/docs/eleven-agents/libraries/react)
- [Conversation tokens](https://elevenlabs.io/docs/api-reference/conversations/get-webrtc-token)
- [Conversation flow and interruption settings](https://elevenlabs.io/docs/eleven-agents/customization/conversation-flow)
- [Dynamic variables](https://elevenlabs.io/docs/eleven-agents/customization/personalization/dynamic-variables)
- [Runtime overrides](https://elevenlabs.io/docs/eleven-agents/customization/personalization/overrides)
- [Client events](https://elevenlabs.io/docs/eleven-agents/customization/events/client-events)
- [Voice search API](https://elevenlabs.io/docs/api-reference/voices/search)

## Architecture

```text
React game table
  ├─ pure Mafia rules + legal-action validation
  ├─ private prompt composer per NPC
  ├─ seeded personality composer + deterministic strategy engine
  ├─ deterministic typed dialogue, or live WebRTC microphone audio
  └─ interruption-aware transcript corrections and automatic seat handoff
             │
             ▼
Express provider proxy
  ├─ GET  /api/elevenlabs/voices
  ├─ GET  /api/elevenlabs/models
  ├─ POST /api/elevenlabs/agent-turn
  ├─ POST /api/elevenlabs/live-session
  └─ GET/POST /api/elevenlabs/guide-speech
             │
             ▼
Private strategist Agent → shared dynamic live voice Agent over WebRTC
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

The strategist conversation is one-shot; the voice conversation is live. Every seat uses the same strategist ID and the same voice Agent ID, but receives its own complete role prompt, deterministic model assignment, personality variables, opening message, and voice override. The browser streams the selected microphone directly to ElevenLabs for that seat, then hands off after a natural silence or an internal 55-second per-seat safety limit. A separate central clock keeps the shared three- or six-minute round budget running across those handoffs. Separate seat sessions keep hidden-role histories isolated without requiring Agent Transfer or per-character dashboard configurations.

## Deploy on Vercel

This repository deploys as a Vite static site plus explicit Node.js Vercel Functions for each API route. The frontend stays on the same origin as the API, so the browser continues to call `/api/*` without a production URL or CORS setting. The local listener in `server/local.ts` is not used by Vercel; the files under `api/` export the same Express app for their matching routes.

1. Push the repository to GitHub, then import it as a Vercel project.
2. Vercel reads `vercel.json` and runs `npm run build`, publishing `dist/` and the `/api/*` function.
3. In Vercel Project Settings, set `ELEVENLABS_API_KEY`, `ELEVENLABS_AGENT_ID`, and the live voice Agent ID printed by setup as `ELEVENLABS_VOICE_AGENT_ID` for both Preview and Production. Set `ELEVENLABS_GUIDE_VOICE_ID` and `ELEVENLABS_LLM_MODELS` only if you use those overrides.
4. Do not configure `PORT`, copy `.env`, or use a `VITE_` prefix for any ElevenLabs value. Keep the API key server-side.
5. Run `npm run check:agents` locally after changing either shared Agent template. It validates the required capabilities without exposing credentials to the browser.

The function allows 60 seconds for the longest strategist call. Live microphone audio travels over WebRTC directly between the browser and ElevenLabs rather than through the Vercel function body.

## Security notes

- Keep `.env` out of source control; it is already ignored.
- Use an ElevenLabs key restricted to the required endpoints, with an account credit limit.
- Keep `ELEVENLABS_API_KEY`, `ELEVENLABS_AGENT_ID`, and `ELEVENLABS_VOICE_AGENT_ID` server-side. None is accepted from or returned to the browser.
- Signed URLs for the private strategist are consumed only by the server. The browser receives a short-lived conversation token for the configured live voice Agent; the API key and Agent ID are never returned.
- Incoming text, route metadata, temperature, dynamic personality fields, and voice IDs are validated before provider calls. Reasoning LLMs come only from the server-discovered catalog or `ELEVENLABS_LLM_MODELS`, never an arbitrary browser value.
- Strategist requests time out, live seat sessions have a bounded duration, and provider errors return controlled responses.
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
- `src/services/elevenlabs.ts` — strategist, live-session authorization, voice-assignment, and guide adapters
- `src/services/liveAgentConversation.ts` — WebRTC microphone streaming, VAD, interruptions, transcript callbacks, and seat handoff
- `server/app.ts` — reusable Express API: Agent readiness, LLM routing, private strategist WebSockets, live conversation tokens, and guide speech
- `server/local.ts` — local-only API listener and static `dist/` preview server
- `api/**/*.ts` — explicit Vercel function entry points for health, strategist, live-session, voice-catalog, and guide routes
- `vercel.json` — Vite build, function-duration, and security-header configuration
- `src/domain/agentRouting.test.ts` — deterministic model diversity and temperature checks
- `src/services/elevenlabs.test.ts` — browser request boundary for shared Agent turns
- `src/domain/gameEngine.test.ts` — deterministic engine and secrecy checks
