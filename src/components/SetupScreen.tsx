import {
  AudioLines,
  ChevronRight,
  Fingerprint,
  Headphones,
  KeyRound,
  Mic2,
  MoonStar,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react'
import { PERSONALITY_VARIATION_COUNTS } from '../domain/personalities'
import type { ElevenLabsVoice, Persona, PlayerCount, VoiceMode } from '../domain/types'

interface SetupScreenProps {
  userName: string
  onUserNameChange: (name: string) => void
  playerCount: PlayerCount
  onPlayerCountChange: (count: PlayerCount) => void
  voiceMode: VoiceMode
  onVoiceModeChange: (mode: VoiceMode) => void
  pace: 'measured' | 'lively'
  onPaceChange: (pace: 'measured' | 'lively') => void
  gameSeed: string
  onGameSeedChange: (seed: string) => void
  onRandomizeSeed: () => void
  personas: Persona[]
  onPersonaChange: (id: string, persona: Persona) => void
  voices: ElevenLabsVoice[]
  configured: boolean
  agentCredentialsConfigured: boolean
  agenticConfigured: boolean
  agenticIssues: string[]
  loadingVoices: boolean
  audioInputs: MediaDeviceInfo[]
  selectedMicrophoneId: string
  onMicrophoneChange: (deviceId: string) => void
  onStart: () => void
}

export function SetupScreen({
  userName,
  onUserNameChange,
  playerCount,
  onPlayerCountChange,
  voiceMode,
  onVoiceModeChange,
  pace,
  onPaceChange,
  gameSeed,
  onGameSeedChange,
  onRandomizeSeed,
  personas,
  onPersonaChange,
  voices,
  configured,
  agentCredentialsConfigured,
  agenticConfigured,
  agenticIssues,
  loadingVoices,
  audioInputs,
  selectedMicrophoneId,
  onMicrophoneChange,
  onStart,
}: SetupScreenProps) {
  const missingVoiceCount = personas.filter((persona) => !persona.voice.voiceId).length
  const waitingForVoices = voiceMode === 'elevenlabs' && (loadingVoices || missingVoiceCount > 0)
  const waitingForAgentRepair = voiceMode === 'elevenlabs' && !agenticConfigured
  const mafiaCount = playerCount === 12 ? 3 : 2
  const villagerCount = playerCount - mafiaCount - 2

  return (
    <div className="setup-shell">
      <a className="skip-link" href="#setup-main">Skip to game setup</a>
      <header className="brand-header setup-header">
        <div className="brand-lockup" aria-label="Mafia voice game">
          <MoonStar size={20} strokeWidth={1.7} />
          <span className="brand-name">Mafia</span>
        </div>
        <div className={`provider-status ${agenticConfigured ? 'is-live' : ''}`}>
          <span className="status-light" aria-hidden="true" />
          {agenticConfigured
            ? 'The town is awake'
            : agentCredentialsConfigured
              ? 'Putting out chairs'
              : configured
                ? 'Voices are ready'
                : 'Cards are shuffled'}
        </div>
      </header>

      <main id="setup-main" className="setup-main">
        <section className="setup-intro" aria-labelledby="setup-title">
          <div className="eyebrow"><Sparkles size={13} /> A tiny town with big secrets</div>
          <h1 id="setup-title">Tonight, someone<br /><em>is absolutely lying.</em></h1>
          <p className="setup-lede">
            Pick a name, meet {personas.length} suspicious strangers, and make wildly confident accusations.
            It&apos;s only a game. Probably.
          </p>

          <p className="cast-label">Tonight&apos;s suspects</p>
          <div className="cast-preview" aria-label="Tonight's cast">
            {personas.map((persona, index) => (
              <div className="cast-avatar" key={persona.id} style={{ '--agent-color': persona.color, '--delay': `${index * 70}ms` } as React.CSSProperties}>
                <span>{persona.monogram}</span>
                <div>
                  <strong>{persona.name}</strong>
                </div>
              </div>
            ))}
          </div>

          <div className="setup-principles">
            <div><ShieldCheck size={17} /><span><strong>Keep a secret.</strong> Your role is yours alone.</span></div>
            <div><AudioLines size={17} /><span><strong>Make a case.</strong> Every voice gets its turn.</span></div>
            <div><Sparkles size={17} /><span><strong>Cause a little chaos.</strong> The text game is ready anytime.</span></div>
          </div>
        </section>

        <section className="setup-card" aria-labelledby="table-settings-title">
          <div className="setup-card-heading">
            <div>
              <span className="section-number">FIRST THINGS FIRST</span>
              <h2 id="table-settings-title">What&apos;s your table name?</h2>
            </div>
            <Users size={21} />
          </div>

          <label className="field-label" htmlFor="player-name">Put it on the name tag</label>
          <input
            id="player-name"
            className="text-field"
            value={userName}
            maxLength={28}
            onChange={(event) => onUserNameChange(event.target.value)}
            placeholder="Enter a name"
          />

          <fieldset className="choice-fieldset">
            <legend>How crowded is the town?</legend>
            <div className="choice-grid">
              <button
                className={`choice-button ${playerCount === 6 ? 'is-selected' : ''}`}
                type="button"
                aria-pressed={playerCount === 6}
                onClick={() => onPlayerCountChange(6)}
              >
                <Users size={18} />
                <span><strong>6 players</strong><small>Quick game · 2 Mafia</small></span>
              </button>
              <button
                className={`choice-button ${playerCount === 12 ? 'is-selected' : ''}`}
                type="button"
                aria-pressed={playerCount === 12}
                onClick={() => onPlayerCountChange(12)}
              >
                <Users size={18} />
                <span><strong>12 players</strong><small>Full village · 3 Mafia</small></span>
              </button>
            </div>
          </fieldset>

          <fieldset className="choice-fieldset">
            <legend>How should the town sound?</legend>
            <div className="choice-grid">
              <button
                className={`choice-button ${voiceMode === 'silent' ? 'is-selected' : ''}`}
                type="button"
                aria-pressed={voiceMode === 'silent'}
                onClick={() => onVoiceModeChange('silent')}
              >
                <Mic2 size={18} />
                <span><strong>Keep it quiet</strong><small>Text-only game night</small></span>
              </button>
              <button
                className={`choice-button ${voiceMode === 'elevenlabs' ? 'is-selected' : ''}`}
                type="button"
                aria-pressed={voiceMode === 'elevenlabs'}
                disabled={!agenticConfigured}
                title={agenticConfigured ? 'Use both shared ElevenLabs Agents' : agenticIssues.join(' ') || 'Configure both shared ElevenLabs Agents to enable'}
                onClick={() => onVoiceModeChange('elevenlabs')}
              >
                <Headphones size={18} />
                <span><strong>Let them talk</strong><small>{agenticConfigured ? 'Live mic, interruptible Agents' : configured ? 'Voice Agents need setup' : 'Voices need a key'}</small></span>
              </button>
            </div>
          </fieldset>

          {voiceMode === 'elevenlabs' && (
            <label className="setup-microphone-field">
              <span><Mic2 size={14} /> Your microphone</span>
              <select value={selectedMicrophoneId} onChange={(event) => onMicrophoneChange(event.target.value)}>
                <option value="">System default</option>
                {audioInputs.map((device, index) => (
                  <option key={device.deviceId || `setup-microphone-${index}`} value={device.deviceId}>
                    {device.label || `Microphone ${index + 1}`}
                  </option>
                ))}
              </select>
              <small>Permission is requested when you join the first live discussion.</small>
            </label>
          )}

          <fieldset className="choice-fieldset">
            <legend>How fast should everyone panic?</legend>
            <div className="pace-control">
              <button type="button" className={pace === 'measured' ? 'is-selected' : ''} onClick={() => onPaceChange('measured')}>Slow burn</button>
              <button type="button" className={pace === 'lively' ? 'is-selected' : ''} onClick={() => onPaceChange('lively')}>Full chaos</button>
            </div>
          </fieldset>

          <div className="seed-field">
            <div className="seed-heading">
              <span><Fingerprint size={14} /> Tonight&apos;s little universe</span>
              <small>Same faces, same secrets</small>
            </div>
            <div className="seed-control">
              <input
                value={gameSeed}
                maxLength={48}
                spellCheck={false}
                aria-label="Deterministic game seed"
                onChange={(event) => onGameSeedChange(event.target.value)}
              />
              <button type="button" onClick={onRandomizeSeed} aria-label="Generate a new game seed" title="Generate a new personality mix">
                <RefreshCw size={15} />
              </button>
            </div>
            <p>Use the same seed to replay the cast, hidden roles, and personality mix. Live banter can still surprise you.</p>
            <div className="variation-matrix" aria-label={`${PERSONALITY_VARIATION_COUNTS.profiles.toLocaleString()} deterministic personality profiles`}>
              <span><strong>{PERSONALITY_VARIATION_COUNTS.archetypes}</strong> archetypes</span>
              <i>×</i>
              <span><strong>{PERSONALITY_VARIATION_COUNTS.reasoningLenses}</strong> lenses</span>
              <i>×</i>
              <span><strong>{PERSONALITY_VARIATION_COUNTS.socialTactics}</strong> tactics</span>
              <i>×</i>
              <span><strong>{PERSONALITY_VARIATION_COUNTS.speakingStyles}</strong> cadences</span>
            </div>
          </div>

          <details className="voice-lab">
            <summary>
              <span><KeyRound size={16} /> Tinker with the cast</span>
              <small>{configured ? `${voices.length || '…'} voices waiting` : 'Optional'}</small>
            </summary>
            <div className="voice-lab-body">
              {!configured && (
                <p className="inline-note">
                  Add <code>ELEVENLABS_API_KEY</code> to a local <code>.env</code> file, then restart. The key never reaches the browser.
                </p>
              )}
              {configured && !agenticConfigured && (
                <p className="inline-note">
                  {agentCredentialsConfigured
                    ? `One or both shared Agents are not ready: ${agenticIssues.join(' ') || 'their permissions could not be verified.'} Run npm run setup:agents, then restart this server.`
                    : <>Add the shared strategist <code>ELEVENLABS_AGENT_ID</code> and live voice <code>ELEVENLABS_VOICE_AGENT_ID</code>. The voice Agent receives every seat personality dynamically, so no per-seat Agent setup is needed.</>}
                </p>
              )}
              {personas.map((persona) => (
                <div className="voice-row" key={persona.id}>
                  <div className="voice-persona" style={{ '--agent-color': persona.color } as React.CSSProperties}>
                    <span>{persona.monogram}</span>
                    <div><strong>{persona.name}</strong></div>
                  </div>
                  <label>
                    <span>Voice</span>
                    <select
                      value={persona.voice.voiceId}
                      disabled={!configured || loadingVoices}
                      onChange={(event) => {
                        const match = voices.find((voice) => voice.voice_id === event.target.value)
                        onPersonaChange(persona.id, {
                          ...persona,
                          voice: { ...persona.voice, voiceId: event.target.value, voiceName: match?.name ?? 'ElevenLabs voice' },
                        })
                      }}
                    >
                      <option value="">{loadingVoices ? 'Loading voices…' : 'Choose a voice'}</option>
                      {voices.map((voice) => <option key={voice.voice_id} value={voice.voice_id}>{voice.name}</option>)}
                    </select>
                  </label>
                </div>
              ))}
              <p className="voice-lab-footnote">
                {agenticConfigured
                  ? 'The private strategist plans each opening; one shared live Agent receives the seat prompt, personality, LLM, and voice dynamically. Distinct voices remain editable here.'
                  : agentCredentialsConfigured
                    ? 'Both Agent IDs were found, but one of their required capabilities is not ready yet.'
                    : 'The credential-free demo keeps decisions and dialogue local and text-only.'}
              </p>
            </div>
          </details>

          <button
            className="primary-action setup-start"
            type="button"
            onClick={onStart}
            disabled={waitingForVoices || waitingForAgentRepair}
          >
            Deal me in
            <ChevronRight size={18} />
          </button>
          <p className="start-note">
            {waitingForAgentRepair
              ? 'Configure both shared Agents before entering the voice room.'
              : waitingForVoices
                ? loadingVoices
                  ? 'Loading and assigning ElevenLabs voices…'
                  : `Choose a voice for ${missingVoiceCount} remaining ${missingVoiceCount === 1 ? 'seat' : 'seats'}.`
                : `${playerCount} players · ${mafiaCount} liars · one very bad alibi`}
          </p>
        </section>
      </main>

      <footer className="setup-footer">
        <span>In the box</span>
        <strong>{mafiaCount} Mafia</strong><i /> <strong>1 Sheriff</strong><i /> <strong>1 Doctor</strong><i /> <strong>{villagerCount} Villagers</strong>
      </footer>
    </div>
  )
}
