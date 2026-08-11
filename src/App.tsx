import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  Bot,
  BrainCircuit,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  HeartPulse,
  Info,
  LoaderCircle,
  LockKeyhole,
  Mic,
  Moon,
  MoonStar,
  Send,
  Settings2,
  Shield,
  Square,
  Skull,
  Sparkles,
  SunMedium,
  Swords,
  UserRoundSearch,
  UsersRound,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { PhaseRail } from './components/PhaseRail'
import { OnboardingGuide } from './components/OnboardingGuide'
import { PlayerCard } from './components/PlayerCard'
import { SetupScreen } from './components/SetupScreen'
import { TranscriptPanel } from './components/TranscriptPanel'
import {
  addHumanStatement,
  appendTranscript,
  beginDiscussion,
  beginNight,
  canResolveNight,
  canResolveVote,
  createGame,
  generateAgentStatement,
  legalNightTargets,
  legalVoteTargets,
  resolveNight,
  resolveVote,
  setPhase,
  voteSummary,
} from './domain/gameEngine'
import { estimatedGuideReadingMs, guideCue, type GuideStep } from './domain/onboarding'
import { buildAgentPrompt } from './domain/prompts'
import { assignSeededAgentNames, DEFAULT_PERSONAS, ROLE_BRIEFS, ROLE_LABELS } from './domain/roster'
import { selectAgentSpeakers } from './domain/turnOrder'
import type { ElevenLabsVoice, GameState, Persona, Player, Role, VoiceMode } from './domain/types'
import { useSpeechInput, type SpeechInputMode, type SpeechInputStatus } from './hooks/useSpeechInput'
import {
  assignAvailableElevenLabsVoices,
  getElevenLabsAgentPerformance,
  getElevenLabsVoices,
  getElevenLabsAgentTurn,
  getProviderStatus,
  playElevenLabsAgentAudio,
  speakGuideLine,
  stopSpeaking,
  transcribeWithElevenLabs,
} from './services/elevenlabs'

const delay = (milliseconds: number) => new Promise((resolve) => window.setTimeout(resolve, milliseconds))

function createSeedLabel() {
  const randomPart = typeof crypto !== 'undefined' && 'getRandomValues' in crypto
    ? crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
    : Math.floor(Math.random() * 0xffffffff).toString(36)
  return `mafia-${randomPart.slice(0, 7)}`
}

function hashGameSeed(value: string) {
  let hash = 2166136261
  for (const character of value.trim().toLowerCase()) {
    hash ^= character.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) || 1
}

const ROLE_ICONS: Record<Role, React.ReactNode> = {
  mafia: <Swords size={25} />,
  sheriff: <UserRoundSearch size={25} />,
  doctor: <HeartPulse size={25} />,
  villager: <UsersRound size={25} />,
}

function currentPhaseLabel(game: GameState) {
  if (game.phase === 'role-reveal') return 'Private role'
  if (game.phase === 'game-over') return 'Final reveal'
  return game.phase.charAt(0).toUpperCase() + game.phase.slice(1)
}

function roleActionCopy(role: Role) {
  if (role === 'mafia') return { title: 'Choose who disappears', detail: 'Your living Mafia partner is protected from selection.' }
  if (role === 'sheriff') return { title: 'Choose an investigation', detail: 'At dawn, only you will see whether the player is Mafia.' }
  if (role === 'doctor') return { title: 'Choose who to guard', detail: 'If the Mafia chooses the same player, no one dies tonight.' }
  return { title: 'The town is asleep', detail: 'You have no night action. Listen for what changes by dawn.' }
}

function agentTurnInstruction(state: GameState, speaker: Player) {
  const latestPublic = [...state.transcript]
    .reverse()
    .find((item) => item.kind !== 'private' && item.speakerId !== speaker.id)
  const wasAddressed = latestPublic?.text.toLocaleLowerCase().includes(speaker.name.toLocaleLowerCase())

  return wasAddressed
    ? 'The latest public contribution addresses you. Answer it directly, then give one public reason for your strongest current read and end with a concrete question or commitment.'
    : 'Advance the discussion: give one public reason for your strongest current read, distinguish observation from inference, and end with a concrete question or commitment.'
}

export function App() {
  const [userName, setUserName] = useState('Duncan')
  const [voiceMode, setVoiceMode] = useState<VoiceMode>('silent')
  const [pace, setPace] = useState<'measured' | 'lively'>('measured')
  const [gameSeed, setGameSeed] = useState(createSeedLabel)
  const [personas, setPersonas] = useState<Persona[]>(DEFAULT_PERSONAS)
  const [providerConfigured, setProviderConfigured] = useState(false)
  const [agentCredentialsConfigured, setAgentCredentialsConfigured] = useState(false)
  const [agenticConfigured, setAgenticConfigured] = useState(false)
  const [agenticIssues, setAgenticIssues] = useState<string[]>([])
  const [voices, setVoices] = useState<ElevenLabsVoice[]>([])
  const [loadingVoices, setLoadingVoices] = useState(false)
  const [game, setGame] = useState<GameState | null>(null)
  const gameRef = useRef<GameState | null>(null)
  const [processing, setProcessing] = useState(false)
  const [muted, setMuted] = useState(false)
  const [selectedTarget, setSelectedTarget] = useState('')
  const [draft, setDraft] = useState('')
  const [userHasSpoken, setUserHasSpoken] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [roleVisible, setRoleVisible] = useState(false)
  const [guideStep, setGuideStep] = useState<GuideStep | null>(null)
  const [guideSpeaking, setGuideSpeaking] = useState(false)
  const [notice, setNotice] = useState('')
  const cancelledRef = useRef(false)
  const guideRunRef = useRef(0)
  const guideAudioNoticeShownRef = useRef(false)
  const runtimeRef = useRef({ muted, pace, voiceMode })
  const setupPersonas = useMemo(
    () => assignSeededAgentNames(personas, hashGameSeed(gameSeed || 'mafia-preview')),
    [gameSeed, personas],
  )

  useEffect(() => {
    runtimeRef.current = { muted, pace, voiceMode }
  }, [muted, pace, voiceMode])

  const speechInput = useSpeechInput(
    useCallback((text: string) => setDraft(text), []),
    {
      transcribe: providerConfigured ? transcribeWithElevenLabs : undefined,
      preferRemote: providerConfigured,
    },
  )

  useEffect(() => {
    void getProviderStatus()
      .then((status) => {
        setProviderConfigured(status.elevenLabsConfigured)
        setAgentCredentialsConfigured(status.agentCredentialsConfigured ?? status.agenticConfigured)
        setAgenticConfigured(status.agenticConfigured)
        setAgenticIssues(status.agenticIssues ?? [])
        setVoiceMode(status.agenticConfigured ? 'elevenlabs' : 'silent')
      })
      .catch(() => {
        setProviderConfigured(false)
        setAgentCredentialsConfigured(false)
        setAgenticConfigured(false)
        setAgenticIssues(['The local server could not verify the shared Agent.'])
        setVoiceMode('silent')
      })
  }, [])

  useEffect(() => {
    if (!providerConfigured) return
    setLoadingVoices(true)
    void getElevenLabsVoices()
      .then((availableVoices) => {
        setVoices(availableVoices)
        setPersonas((current) => assignAvailableElevenLabsVoices(current, availableVoices))
      })
      .catch(() => setNotice('ElevenLabs is configured, but its voice library could not be loaded.'))
      .finally(() => setLoadingVoices(false))
  }, [providerConfigured])

  useEffect(() => () => {
    cancelledRef.current = true
    stopSpeaking()
  }, [])

  const commit = useCallback((updater: GameState | ((current: GameState) => GameState)) => {
    if (!gameRef.current) return null
    const next = typeof updater === 'function' ? updater(gameRef.current) : updater
    gameRef.current = next
    setGame(next)
    return next
  }, [])

  const startGame = () => {
    cancelledRef.current = false
    const normalizedSeed = gameSeed.trim() || createSeedLabel()
    if (!gameSeed.trim()) setGameSeed(normalizedSeed)
    const next = createGame({ userName, voiceMode, pace, personas, seed: hashGameSeed(normalizedSeed) })
    gameRef.current = next
    setGame(next)
    setSelectedTarget('')
    setDraft('')
    setUserHasSpoken(false)
    setRoleVisible(false)
    setGuideSpeaking(false)
    guideAudioNoticeShownRef.current = false
    guideRunRef.current += 1
    setGuideStep('game')
    setNotice('')
  }

  const runAgentRound = useCallback(async (limit?: number) => {
    if (!gameRef.current || processing) return
    setProcessing(true)
    const initial = gameRef.current
    const speakers = selectAgentSpeakers(initial, limit)
    const agentSeats = initial.players.filter((player) => !player.isHuman)

    try {
      for (const original of speakers) {
        if (cancelledRef.current || !gameRef.current) break
        const currentSpeaker = gameRef.current.players.find((player) => player.id === original.id)
        if (!currentSpeaker?.alive) continue
        let line: string
        let agentAudio: Awaited<ReturnType<typeof getElevenLabsAgentPerformance>>['audio'] | undefined
        if (voiceMode === 'elevenlabs') {
          if (!agenticConfigured) {
            setNotice('Voice mode needs both the orchestrator and performer Agents. This round was stopped without deterministic substitution.')
            break
          }
          try {
            const turn = await getElevenLabsAgentTurn({
              systemPrompt: buildAgentPrompt(gameRef.current, currentSpeaker),
              userText: agentTurnInstruction(gameRef.current, currentSpeaker),
              route: {
                gameSeed: gameRef.current.seed,
                seatId: currentSpeaker.id,
                seatIds: agentSeats.map((player) => player.id),
                personalityId: currentSpeaker.personality.id,
              },
              temperature: currentSpeaker.agentRuntime.temperature,
            })
            line = turn.text
            if (turn.llmModel && turn.llmModel !== currentSpeaker.agentRuntime.llmModel) {
              commit((current) => ({
                ...current,
                players: current.players.map((player) => player.id === currentSpeaker.id
                  ? { ...player, agentRuntime: { ...player.agentRuntime, llmModel: turn.llmModel } }
                  : player),
              }))
            }

            if (!muted) {
              const performance = await getElevenLabsAgentPerformance({
                draft: line,
                voiceId: currentSpeaker.voice.voiceId,
                seat: {
                  name: currentSpeaker.name,
                  personality: `${currentSpeaker.personality.label}. ${currentSpeaker.personality.summary} ${currentSpeaker.personality.socialTactic}`,
                  speakingStyle: currentSpeaker.personality.speakingStyle,
                  voiceSignature: currentSpeaker.personality.signature,
                },
              })
              line = performance.text
              agentAudio = performance.audio
            }
          } catch (error) {
            const detail = error instanceof Error ? error.message : 'Unknown Agent error.'
            setNotice(`${currentSpeaker.name}'s live Agent pipeline failed: ${detail}`)
            commit((current) => appendTranscript(
              current,
              'System',
              `${currentSpeaker.name}'s live Agent pipeline failed (${detail.slice(0, 280)}). The rest of this round was stopped; no deterministic dialogue or standalone TTS was substituted.`,
              'system',
            ))
            break
          }
        } else {
          line = generateAgentStatement(gameRef.current, currentSpeaker)
        }
        commit((current) => ({ ...current, activeSpeakerId: currentSpeaker.id }))
        await delay(pace === 'lively' ? 180 : 320)
        commit((current) => appendTranscript(current, currentSpeaker.name, line, 'speech', currentSpeaker.id))
        if (!muted && agentAudio) {
          const result = await playElevenLabsAgentAudio(agentAudio)
          if (result.error) {
            setNotice(`${currentSpeaker.name}'s Agent-native voice could not be played, so the line was left silent. ${result.error}`)
          }
          if (!result.played) await delay(pace === 'lively' ? 320 : 560)
        } else {
          await delay(pace === 'lively' ? 220 : 360)
        }
        commit((current) => ({ ...current, activeSpeakerId: undefined }))
        await delay(pace === 'lively' ? 100 : 220)
      }
    } finally {
      commit((current) => ({ ...current, activeSpeakerId: undefined }))
      setProcessing(false)
    }
  }, [agenticConfigured, commit, muted, pace, processing, voiceMode])

  const runAgentRoundRef = useRef(runAgentRound)
  useEffect(() => {
    runAgentRoundRef.current = runAgentRound
  }, [runAgentRound])

  useEffect(() => {
    if (!guideStep || !gameRef.current) return
    const runId = ++guideRunRef.current

    const runGuideStep = async () => {
      const current = gameRef.current
      if (!current) return
      const human = current.players.find((player) => player.id === current.userId)!
      const partners = current.players.filter(
        (player) => player.role === 'mafia' && player.id !== human.id,
      )
      const cue = guideCue(guideStep, human, partners)
      const runtime = runtimeRef.current

      setGuideSpeaking(true)
      await delay(180)
      if (guideRunRef.current !== runId || cancelledRef.current) return

      const result = runtime.muted
        ? { played: false, source: 'silent' as const }
        : await speakGuideLine(cue.narration, runtime.voiceMode)
      if (guideRunRef.current !== runId || cancelledRef.current) return

      if (result.error && !guideAudioNoticeShownRef.current) {
        guideAudioNoticeShownRef.current = true
        setNotice(`The Guide's voice was unavailable, so the visual tour continued silently. ${result.error}`)
      }
      if (!result.played) {
        await delay(estimatedGuideReadingMs(cue.body, runtime.pace))
      }
      if (guideRunRef.current !== runId || cancelledRef.current) return

      setGuideSpeaking(false)
      await delay(runtime.pace === 'lively' ? 260 : 460)
      if (guideRunRef.current !== runId || cancelledRef.current) return

      if (guideStep === 'game') {
        setRoleVisible(true)
        setGuideStep('role')
        return
      }
      if (guideStep === 'role') {
        commit((state) => beginNight(state))
        setGuideStep('night')
        return
      }
      if (guideStep === 'night') {
        if (!human.alive || human.role === 'villager') setGuideStep(null)
        return
      }
      if (guideStep === 'discussion') {
        setGuideStep(null)
        await delay(180)
        await runAgentRoundRef.current(2)
        return
      }
      setGuideStep(null)
    }

    void runGuideStep()
  }, [commit, guideStep])

  const skipGuide = () => {
    guideRunRef.current += 1
    stopSpeaking()
    setGuideSpeaking(false)
    setRoleVisible(true)
    const current = gameRef.current
    if (current?.phase === 'role-reveal') commit((state) => beginNight(state))
    setGuideStep(null)
    if (current?.phase === 'discussion') {
      void runAgentRoundRef.current(2)
    }
  }

  const submitStatement = async () => {
    if (!draft.trim() || !gameRef.current) return
    speechInput.stop()
    commit((current) => addHumanStatement(current, draft))
    setDraft('')
    setUserHasSpoken(true)
    if (gameRef.current.phase === 'discussion') {
      await delay(180)
      await runAgentRound(2)
      if (gameRef.current?.phase === 'discussion') {
        callVote()
        if (gameRef.current.round === 1) setGuideStep('vote')
      }
    }
  }

  const passTurn = async () => {
    setUserHasSpoken(true)
    commit((current) => appendTranscript(current, 'Moderator', `${current.players.find((player) => player.id === current.userId)?.name} passes.`, 'system'))
    if (gameRef.current?.phase === 'discussion') {
      await delay(pace === 'lively' ? 220 : 380)
      callVote()
      if (gameRef.current?.round === 1) setGuideStep('vote')
    }
  }

  const moveToNight = () => {
    guideRunRef.current += 1
    setGuideStep(null)
    setGuideSpeaking(false)
    setSelectedTarget('')
    setUserHasSpoken(false)
    commit((current) => beginNight(current))
  }

  const finishNight = () => {
    const current = gameRef.current
    const targetId = selectedTarget || undefined
    if (!current || !canResolveNight(current, targetId)) return
    guideRunRef.current += 1
    setGuideStep(null)
    setGuideSpeaking(false)
    const next = commit((state) => resolveNight(state, targetId))
    setSelectedTarget('')
    if (next?.privateNotice) {
      commit((current) => appendTranscript(current, 'Private note', next.privateNotice!, 'private'))
    }
  }

  const startDiscussion = async () => {
    setUserHasSpoken(false)
    const next = commit((current) => beginDiscussion(current))
    if (!next) return
    await delay(160)
    if (next.round === 1) {
      setGuideStep('discussion')
      return
    }
    await runAgentRound()
    const currentHuman = gameRef.current?.players.find((player) => player.id === gameRef.current?.userId)
    if (currentHuman && !currentHuman.alive && gameRef.current?.phase === 'discussion') callVote()
  }

  const callVote = () => {
    setSelectedTarget('')
    commit((current) => setPhase(current, 'vote', 'Every living player writes one name. Votes stay hidden until the count.'))
  }

  const castVote = () => {
    const current = gameRef.current
    const targetId = selectedTarget || undefined
    if (!current || !canResolveVote(current, targetId)) return
    commit((state) => resolveVote(state, targetId))
    setSelectedTarget('')
  }

  const rematch = () => {
    cancelledRef.current = true
    guideRunRef.current += 1
    stopSpeaking()
    gameRef.current = null
    setGame(null)
    setProcessing(false)
    setGuideStep(null)
    setGuideSpeaking(false)
    setSettingsOpen(false)
  }

  const updatePersona = (id: string, persona: Persona) => {
    setPersonas((current) => current.map((item) =>
      item.id === id ? { ...item, voice: persona.voice } : item,
    ))
    if (gameRef.current) {
      commit((current) => ({
        ...current,
        players: current.players.map((player) =>
          player.id === id ? { ...player, voice: persona.voice } : player,
        ),
      }))
    }
  }

  useEffect(() => {
    const current = gameRef.current
    if (!current || guideStep || processing) return
    const human = current.players.find((player) => player.id === current.userId)
    if (!human) return

    const isPassiveNight = current.phase === 'night' && (!human.alive || human.role === 'villager')
    const isPassiveVote = current.phase === 'vote' && !human.alive
    const isAutomaticPhase = isPassiveNight || current.phase === 'dawn' || isPassiveVote || current.phase === 'verdict'
    if (!isAutomaticPhase) return

    const phase = current.phase
    const round = current.round
    const delayMs = phase === 'dawn'
      ? (pace === 'lively' ? 1_250 : 1_900)
      : phase === 'verdict'
        ? (pace === 'lively' ? 1_600 : 2_300)
        : (pace === 'lively' ? 650 : 950)

    const timer = window.setTimeout(() => {
      const latest = gameRef.current
      if (!latest || latest.phase !== phase || latest.round !== round) return
      if (phase === 'night') finishNight()
      if (phase === 'dawn') void startDiscussion()
      if (phase === 'vote') castVote()
      if (phase === 'verdict') moveToNight()
    }, delayMs)

    return () => window.clearTimeout(timer)
  }, [game?.phase, game?.round, guideStep, pace, processing])

  if (!game) {
    return (
      <SetupScreen
        userName={userName}
        onUserNameChange={setUserName}
        voiceMode={voiceMode}
        onVoiceModeChange={setVoiceMode}
        pace={pace}
        onPaceChange={setPace}
        gameSeed={gameSeed}
        onGameSeedChange={setGameSeed}
        onRandomizeSeed={() => setGameSeed(createSeedLabel())}
        personas={setupPersonas}
        onPersonaChange={updatePersona}
        voices={voices}
        configured={providerConfigured}
        agentCredentialsConfigured={agentCredentialsConfigured}
        agenticConfigured={agenticConfigured}
        agenticIssues={agenticIssues}
        loadingVoices={loadingVoices}
        onStart={startGame}
      />
    )
  }

  const human = game.players.find((player) => player.id === game.userId)!
  const mafiaPartners = game.players.filter((player) => player.role === 'mafia' && player.id !== human.id)
  const selectableNightTargets = legalNightTargets(game)
  const voteTargets = legalVoteTargets(game)
  const currentTargets = game.phase === 'night' ? selectableNightTargets : voteTargets
  const activeGuideCue = guideStep ? guideCue(guideStep, human, mafiaPartners) : null
  const voteTotals = game.votes.reduce<Record<string, number>>((totals, vote) => {
    totals[vote.targetId] = (totals[vote.targetId] ?? 0) + 1
    return totals
  }, {})

  return (
    <div className={[
      'game-shell',
      `phase-${game.phase}`,
      activeGuideCue ? 'guide-active' : '',
      activeGuideCue ? `guide-target-${activeGuideCue.target}` : '',
    ].filter(Boolean).join(' ')}>
      <a className="skip-link" href="#game-main">Skip to the table</a>
      <header className="brand-header game-header">
        <div className="brand-lockup">
          <MoonStar size={19} strokeWidth={1.7} />
          <span className="brand-name">Mafia</span>
          <span className="brand-rule" />
          <span className="brand-subtitle" title={`Deterministic seed: ${gameSeed}`}>Seed · {gameSeed.replace(/^mafia-/, '')}</span>
        </div>
        <div className="game-header-center" aria-live="polite">
          <span className="status-light" />
          {guideStep
            ? guideSpeaking ? 'The Guide is speaking' : 'Guided setup'
            : processing
              ? `${game.players.find((player) => player.id === game.activeSpeakerId)?.name ?? 'The table'} is speaking`
              : currentPhaseLabel(game)}
        </div>
        <div className="header-actions">
          <button type="button" className="icon-button" onClick={() => setMuted((value) => !value)} aria-label={muted ? 'Unmute voices' : 'Mute voices'}>
            {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>
          <button type="button" className="icon-button" onClick={() => setSettingsOpen(true)} aria-label="Open voice settings">
            <Settings2 size={18} />
          </button>
        </div>
      </header>

      {notice && (
        <div className="notice-bar" role="status">
          <Info size={15} /><span>{notice}</span><button type="button" aria-label="Dismiss notice" onClick={() => setNotice('')}><X size={14} /></button>
        </div>
      )}

      <main id="game-main" className="game-layout">
        <PhaseRail phase={game.phase} round={game.round} />

        <section className="table-column" aria-label="Mafia table">
          <div className="table-stage">
            <div className="table-aura" aria-hidden="true" />
            <div className="table-center" aria-hidden="true">
              {game.phase === 'night' ? <Moon size={27} /> : game.phase === 'dawn' ? <SunMedium size={27} /> : game.phase === 'game-over' ? <Skull size={27} /> : <Shield size={27} />}
              <span>{game.round === 0 ? 'Prologue' : `Day ${game.round}`}</span>
              <strong>{guideStep === 'game' ? 'How to play' : currentPhaseLabel(game)}</strong>
              <i />
              <small>{game.players.filter((player) => player.alive).length} remain</small>
            </div>

            <div className="seats-grid">
              {game.players.map((player, index) => (
                <div className={`seat seat-${index}`} key={player.id}>
                  <PlayerCard
                    player={player}
                    active={game.activeSpeakerId === player.id}
                    selected={selectedTarget === player.id}
                    selectable={(
                      (game.phase === 'night' && human.alive && human.role !== 'villager') ||
                      (game.phase === 'vote' && human.alive)
                    ) && currentTargets.some((target) => target.id === player.id) && !processing && !guideSpeaking}
                    revealed={game.revealedIds.includes(player.id) || (player.isHuman && roleVisible)}
                    voteCount={game.phase === 'verdict' || game.phase === 'game-over' ? voteTotals[player.id] : undefined}
                    onSelect={setSelectedTarget}
                  />
                </div>
              ))}
            </div>
          </div>

          <section className="action-dock" aria-label="Your action">
            {game.phase === 'role-reveal' && (
              roleVisible
                ? <RoleReveal human={human} mafiaPartners={mafiaPartners} />
                : <GamePrimerAction />
            )}

            {game.phase === 'night' && (
              <NightAction
                human={human}
                selectedTarget={selectedTarget}
                requiresTarget={human.alive && human.role !== 'villager'}
                guideSpeaking={guideSpeaking}
                onResolve={finishNight}
              />
            )}

            {game.phase === 'dawn' && (
              <DawnAction game={game} human={human} />
            )}

            {game.phase === 'discussion' && (
              <DiscussionAction
                title={guideStep === 'discussion' ? 'Listen to the table first' : processing ? 'The table is making its case…' : human.alive ? 'The floor is yours' : 'You are watching as a spectator'}
                detail={guideStep === 'discussion' ? 'The Guide will hand the floor to two players before opening your microphone.' : processing ? 'Listen for a contradiction worth carrying into the vote.' : human.alive ? 'Name a player, make a case, or challenge someone directly.' : 'Dead players cannot speak or vote, but the game will continue.'}
                draft={draft}
                setDraft={setDraft}
                processing={processing || guideStep === 'discussion'}
                alive={human.alive}
                hasSpoken={userHasSpoken || !human.alive}
                speechInput={speechInput}
                onSubmit={() => void submitStatement()}
                onPass={passTurn}
              />
            )}

            {game.phase === 'vote' && (
              <VoteAction selectedTarget={selectedTarget} players={game.players} onVote={castVote} humanAlive={human.alive} />
            )}

            {game.phase === 'verdict' && (
              <VerdictAction game={game} />
            )}

            {game.phase === 'game-over' && (
              <GameOverAction game={game} onRematch={rematch} />
            )}
          </section>
        </section>

        <TranscriptPanel game={game} />
      </main>

      {guideStep !== 'game' && (
        <div className="private-role-tab">
          <button type="button" onClick={() => setRoleVisible((value) => !value)} aria-expanded={roleVisible}>
            <LockKeyhole size={14} /> Your role {roleVisible ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
          {roleVisible && <span className={`role-${human.role}`}>{ROLE_LABELS[human.role]}</span>}
        </div>
      )}

      {guideStep && activeGuideCue && (
        <OnboardingGuide
          step={guideStep}
          cue={activeGuideCue}
          human={human}
          mafiaPartners={mafiaPartners}
          speaking={guideSpeaking}
          onSkip={skipGuide}
        />
      )}

      {settingsOpen && (
        <VoiceSettings
          game={game}
          personas={personas}
          voices={voices}
          configured={providerConfigured}
          agenticConfigured={agenticConfigured}
          voiceMode={voiceMode}
          onVoiceModeChange={setVoiceMode}
          onPersonaChange={updatePersona}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  )
}

function GamePrimerAction() {
  return (
    <div className="guide-primer-action">
      <div className="action-copy">
        <span><UsersRound size={17} /></span>
        <div>
          <h2>Meet the table</h2>
          <p>The Guide will explain the day, the night, and how each side wins before revealing your private role.</p>
        </div>
      </div>
      <AutomaticProgress label="The tour advances on its own" />
    </div>
  )
}

function AutomaticProgress({ label }: { label: string }) {
  return (
    <div className="automatic-progress" role="status">
      <LoaderCircle className="spin" size={15} aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}

function RoleReveal({ human, mafiaPartners }: { human: Player; mafiaPartners: Player[] }) {
  return (
    <div className={`role-reveal role-${human.role}`}>
      <div className="role-seal">{ROLE_ICONS[human.role]}</div>
      <div className="role-reveal-copy">
        <span>For your eyes only</span>
        <h2>You are the {ROLE_LABELS[human.role]}</h2>
        <p>{ROLE_BRIEFS[human.role]}</p>
        {human.role === 'mafia' && <strong>Your partner: {mafiaPartners.map((player) => player.name).join(', ')}</strong>}
      </div>
      <AutomaticProgress label="Night 1 begins after this briefing" />
    </div>
  )
}

interface SpeechInputShape {
  supported: boolean
  listening: boolean
  status: SpeechInputStatus
  mode: SpeechInputMode | null
  error: string | null
  start: () => void
  stop: () => void
  clearError: () => void
}

function microphoneStatusCopy(speechInput: SpeechInputShape) {
  if (speechInput.error) return speechInput.error
  if (speechInput.status === 'requesting-permission') return 'Starting the microphone — choose Allow if your browser asks…'
  if (speechInput.status === 'transcribing') return 'Transcribing your recording with ElevenLabs…'
  if (speechInput.status === 'listening' && speechInput.mode === 'remote') return 'Recording — press stop when you finish, then review the transcript.'
  if (speechInput.status === 'listening') return 'Listening — your words will appear here as you speak.'
  if (!speechInput.supported) return 'Voice input is unavailable here. Use Chrome or Edge on localhost/HTTPS, or configure ElevenLabs transcription.'
  return ''
}

function DiscussionAction({
  title,
  detail,
  draft,
  setDraft,
  processing,
  alive,
  hasSpoken,
  speechInput,
  onSubmit,
  onPass,
}: {
  title: string
  detail: string
  draft: string
  setDraft: (value: string) => void
  processing: boolean
  alive: boolean
  hasSpoken: boolean
  speechInput: SpeechInputShape
  onSubmit: () => void
  onPass: () => void
}) {
  const microphoneCopy = microphoneStatusCopy(speechInput)
  const microphoneBusy = speechInput.status === 'requesting-permission' || speechInput.status === 'transcribing'
  const microphoneActive = speechInput.listening || microphoneBusy
  const microphoneLabel = speechInput.status === 'requesting-permission'
    ? 'Cancel microphone request'
    : speechInput.status === 'transcribing'
      ? 'Cancel transcription'
      : speechInput.listening
        ? speechInput.mode === 'remote' ? 'Stop recording and transcribe' : 'Stop listening'
        : 'Start voice input'

  return (
    <div className="discussion-action">
      <div className="action-copy"><span>{processing ? <AudioLines size={16} /> : <Mic size={16} />}</span><div><h2>{title}</h2><p>{detail}</p></div></div>
      {!processing && alive && !hasSpoken && (
        <div className="speech-composer">
          <button
            type="button"
            className={`mic-button ${speechInput.listening ? 'is-listening' : ''} ${microphoneBusy ? 'is-busy' : ''}`}
            disabled={!speechInput.supported}
            onClick={microphoneActive ? speechInput.stop : speechInput.start}
            aria-label={microphoneLabel}
            aria-describedby={microphoneCopy ? 'microphone-feedback' : undefined}
            title={speechInput.supported ? microphoneLabel : 'Voice input is unavailable; type instead'}
          >
            {microphoneBusy ? <LoaderCircle className="spin" size={19} /> : speechInput.listening ? <Square size={16} fill="currentColor" /> : <Mic size={20} />}
          </button>
          <label className="composer-field">
            <span className="sr-only">Your statement</span>
            <textarea value={draft} maxLength={420} onChange={(event) => setDraft(event.target.value)} placeholder={speechInput.listening ? 'Listening…' : 'Make your case to the table…'} />
            <small>{draft.length}/420</small>
          </label>
          <button type="button" className="send-button" onClick={onSubmit} disabled={!draft.trim()} aria-label="Submit statement"><Send size={18} /></button>
          <button type="button" className="text-action" onClick={onPass}>Pass</button>
          {microphoneCopy && (
            <div id="microphone-feedback" className={`mic-feedback ${speechInput.error ? 'is-error' : ''}`} role={speechInput.error ? 'alert' : 'status'}>
              <span>{microphoneCopy}</span>
              {speechInput.error && <button type="button" onClick={speechInput.clearError}>Dismiss</button>}
            </div>
          )}
        </div>
      )}
      {!processing && hasSpoken && (
        <AutomaticProgress label={alive ? 'The table responds, then voting begins' : 'The living players are moving to a vote'} />
      )}
    </div>
  )
}

function NightAction({
  human,
  selectedTarget,
  requiresTarget,
  guideSpeaking,
  onResolve,
}: {
  human: Player
  selectedTarget: string
  requiresTarget: boolean
  guideSpeaking: boolean
  onResolve: () => void
}) {
  const copy = roleActionCopy(human.role)
  return (
    <div className="night-action">
      <div className="action-copy"><span><Moon size={17} /></span><div><h2>{human.alive ? copy.title : 'The game continues without you'}</h2><p>{human.alive ? copy.detail : 'Watch the surviving players make their hidden choices.'}</p></div></div>
      {requiresTarget ? (
        <button className="primary-action dock-primary" type="button" onClick={onResolve} disabled={guideSpeaking || !selectedTarget}>
          {selectedTarget ? 'Confirm night action' : 'Select a player above'}
          <ChevronRight size={17} />
        </button>
      ) : (
        <AutomaticProgress label={human.alive ? 'The hidden roles are acting' : 'The night resolves automatically'} />
      )}
    </div>
  )
}

function DawnAction({ game, human }: { game: GameState; human: Player }) {
  const victim = game.players.find((player) => player.id === game.dawnVictimId)
  return (
    <div className="dawn-action">
      <div className="action-copy"><span><SunMedium size={17} /></span><div><h2>{victim ? `${victim.name} is gone` : 'No empty chair'}</h2><p>{victim ? `${victim.name} was the ${ROLE_LABELS[victim.role]}.` : 'The Doctor found the Mafia’s target in time.'}</p></div></div>
      {game.privateNotice && human.alive && <div className="private-notice"><LockKeyhole size={14} /><span>{game.privateNotice}</span></div>}
      <AutomaticProgress label="Discussion opens automatically" />
    </div>
  )
}

function VoteAction({ selectedTarget, players, onVote, humanAlive }: { selectedTarget: string; players: Player[]; onVote: () => void; humanAlive: boolean }) {
  const target = players.find((player) => player.id === selectedTarget)
  return (
    <div className="vote-action">
      <div className="action-copy"><span><Shield size={17} /></span><div><h2>{humanAlive ? 'Commit your vote' : 'The living cast their votes'}</h2><p>{humanAlive ? (target ? `${target.name} will receive your vote.` : 'Select one living player above. Votes reveal together.') : 'The count will appear as soon as their votes are ready.'}</p></div></div>
      {humanAlive ? (
        <button className="primary-action dock-primary" type="button" onClick={onVote} disabled={!selectedTarget}>
          Seal my vote <ChevronRight size={17} />
        </button>
      ) : (
        <AutomaticProgress label="Votes reveal automatically" />
      )}
    </div>
  )
}

function VerdictAction({ game }: { game: GameState }) {
  const summary = voteSummary(game)
  return (
    <div className="verdict-action">
      <div className="action-copy"><span><Skull size={17} /></span><div><h2>The count is final</h2><p>{game.transcript.at(-1)?.text}</p></div></div>
      <div className="vote-ledger">{summary.map((vote) => <span key={`${vote.voter}-${vote.target}`}><strong>{vote.voter}</strong> → {vote.target}</span>)}</div>
      <AutomaticProgress label={`Night ${game.round + 1} begins automatically`} />
    </div>
  )
}

function GameOverAction({ game, onRematch }: { game: GameState; onRematch: () => void }) {
  return (
    <div className={`game-over-action winner-${game.winner}`}>
      <div className="game-over-mark"><Sparkles size={25} /></div>
      <div><span>Game complete</span><h2>{game.winner === 'town' ? 'The town survives.' : 'The Mafia takes the table.'}</h2><p>Every role is now revealed above. The town record keeps the full trail.</p></div>
      <button className="primary-action" type="button" onClick={onRematch}>Play a rematch <ChevronRight size={17} /></button>
    </div>
  )
}

function VoiceSettings({
  game,
  personas,
  voices,
  configured,
  agenticConfigured,
  voiceMode,
  onVoiceModeChange,
  onPersonaChange,
  onClose,
}: {
  game: GameState
  personas: Persona[]
  voices: ElevenLabsVoice[]
  configured: boolean
  agenticConfigured: boolean
  voiceMode: VoiceMode
  onVoiceModeChange: (mode: VoiceMode) => void
  onPersonaChange: (id: string, persona: Persona) => void
  onClose: () => void
}) {
  const [selectedId, setSelectedId] = useState(personas[0].id)
  const selectedPersona = personas.find((persona) => persona.id === selectedId) ?? personas[0]
  const selectedPlayer = game.players.find((candidate) => candidate.id === selectedId)
  const promptPreview = useMemo(() => {
    const player = game.players.find((candidate) => candidate.id === selectedId)
    if (!player) return ''
    const redactedPlayer = { ...player, role: 'villager' as const, knowledge: {} }
    return buildAgentPrompt({ ...game, transcript: [] }, redactedPlayer)
      .replace(
        /YOUR PRIVATE ROLE[\s\S]*?YOUR ROTATING PERSONALITY PROFILE/,
        'YOUR PRIVATE ROLE\n[Role strategy and private knowledge are inserted server-side.]\n\nYOUR ROTATING PERSONALITY PROFILE',
      )
  }, [game, selectedId])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const copyPrompt = async () => {
    await navigator.clipboard?.writeText(promptPreview)
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <header><div><span>Voice &amp; prompt studio</span><h2 id="settings-title">Seat configuration</h2></div><button className="icon-button" type="button" autoFocus onClick={onClose} aria-label="Close settings"><X size={19} /></button></header>
        <div className="settings-mode">
          <button type="button" className={voiceMode === 'silent' ? 'is-selected' : ''} onClick={() => onVoiceModeChange('silent')}><Bot size={16} /> Text only</button>
          <button type="button" className={voiceMode === 'elevenlabs' ? 'is-selected' : ''} onClick={() => onVoiceModeChange('elevenlabs')} disabled={!agenticConfigured}><AudioLines size={16} /> ElevenLabs</button>
        </div>
        <div className="settings-body">
          <nav aria-label="Agent seats">{personas.map((persona) => {
            const gamePersona = game.players.find((candidate) => candidate.id === persona.id)
            const displayPersona = gamePersona ?? persona
            return <button type="button" key={persona.id} className={selectedId === persona.id ? 'is-selected' : ''} onClick={() => setSelectedId(persona.id)}><span style={{ background: displayPersona.color }}>{displayPersona.monogram}</span><div><strong>{displayPersona.name}</strong></div></button>
          })}</nav>
          <div className="settings-detail">
            {selectedPlayer && (
              <section className="personality-panel" aria-label={`${selectedPlayer.name}'s seeded personality`}>
                <header>
                  <span><BrainCircuit size={14} /> Seeded mind</span>
                  <strong>{selectedPlayer.personality.label}</strong>
                </header>
                <p>{selectedPlayer.personality.summary}</p>
                <dl>
                  <div><dt>Reasoning lens</dt><dd>{selectedPlayer.personality.reasoningLens}</dd></div>
                  <div><dt>Social tactic</dt><dd>{selectedPlayer.personality.socialTactic}</dd></div>
                  <div><dt>Speaking style</dt><dd>{selectedPlayer.personality.speakingStyle}</dd></div>
                  <div><dt>Reasoning LLM</dt><dd>{selectedPlayer.agentRuntime.llmModel ?? (agenticConfigured ? 'Automatically routed' : 'Local strategist')}</dd></div>
                </dl>
                <div className="personality-traits" aria-label="Behavior traits out of 100">
                  <span><small>Assert</small><strong>{selectedPlayer.personality.traits.assertiveness}</strong></span>
                  <span><small>Risk</small><strong>{selectedPlayer.personality.traits.riskTolerance}</strong></span>
                  <span><small>Trust</small><strong>{selectedPlayer.personality.traits.socialTrust}</strong></span>
                  <span><small>Independent</small><strong>{selectedPlayer.personality.traits.independence}</strong></span>
                </div>
              </section>
            )}
            <div className="settings-fields">
              <label><span>ElevenLabs voice</span><select value={selectedPersona.voice.voiceId} disabled={!configured} onChange={(event) => { const voice = voices.find((item) => item.voice_id === event.target.value); onPersonaChange(selectedId, { ...selectedPersona, voice: { ...selectedPersona.voice, voiceId: event.target.value, voiceName: voice?.name ?? 'ElevenLabs voice' } }) }}><option value="">Choose a voice</option>{voices.map((voice) => <option key={voice.voice_id} value={voice.voice_id}>{voice.name}</option>)}</select></label>
            </div>
            <div className="prompt-preview-heading"><span>Redacted prompt preview</span><button type="button" onClick={() => void copyPrompt()}><Copy size={13} /> Copy</button></div>
            <pre className="prompt-preview">{promptPreview}</pre>
            <p className="settings-safety"><LockKeyhole size={13} /> The real role module and investigation ledger are never shown in this editor.</p>
          </div>
        </div>
      </section>
    </div>
  )
}
