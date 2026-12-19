import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowRight, AudioLines, BookOpen, Check, CheckCheck, ChevronDown,
  CircleHelp, Crown, DoorOpen, Eye, Fingerprint, Headphones, Heart, Info, LockKeyhole,
  MessageCircle, Mic, MicOff, Moon, MoonStar, RotateCcw, Send, Settings2,
  Shield, Skull, Sun, Users, Volume2, VolumeX, Wifi, WifiOff, X,
} from 'lucide-react'
import type {
  AudioUiState, ConnectionState, CreateRoomInput, JoinRoomInput, PublicEvent, PublicSeat,
  RoomAction, RoomPhase, RoomSnapshot, RoomView, SelfView,
} from '../shared/rooms'
import type { Role } from '../domain/types'
import { MATCH_MAFIA_COUNT } from '../domain/multiplayerEngine'
import { ALL_PERSONAS, assignSeededAgentNames } from '../domain/roster'
import { CharacterPortrait } from './CharacterPortrait'
import { CopyInvite } from './CopyInvite'
import { CreatureCustomizer, initialCreature, rememberCreature } from './CreatureCustomizer'

type UiCallback<T = void> = (value: T) => void | Promise<void>

export interface RoomExperienceProps {
  snapshot: RoomSnapshot | null
  connection: ConnectionState
  pending: boolean
  error: string
  audio: AudioUiState
  inviteCode?: string
  localRoom?: boolean
  onCreate: UiCallback<CreateRoomInput>
  onJoin: UiCallback<JoinRoomInput>
  onCommand: UiCallback<RoomAction>
  onLeave: () => void | Promise<void>
  onConnectAudio: () => void | Promise<void>
  onMicrophoneToggle: () => void | Promise<void>
  onPlaybackChange: UiCallback<boolean>
  onPushToTalkChange: UiCallback<boolean>
  onPushToTalk: UiCallback<boolean>
  onMicrophoneChange: UiCallback<string>
}

const PHASE_LABEL: Record<RoomPhase, string> = {
  lobby: 'Lobby', 'role-reveal': 'Your secret', night: 'Night', dawn: 'Daybreak',
  discussion: 'Discussion', vote: 'Vote', verdict: 'Verdict', 'game-over': 'Results',
}
const ROLE_COPY: Record<Role, { name: string; description: string; objective: string }> = {
  mafia: { name: 'Mafia', description: 'Blend in by day. Nominate a target with your partners at night.', objective: 'Win when the Mafia controls the vote.' },
  sheriff: { name: 'Sheriff', description: 'Investigate one player each night to learn whether they are Mafia.', objective: 'Help the town vote out every Mafia member.' },
  doctor: { name: 'Doctor', description: 'Protect one living player (including yourself) each night, never the same player two nights in a row.', objective: 'Help the town vote out every Mafia member.' },
  villager: { name: 'Villager', description: 'Listen for contradictions and decide whom to vote out.', objective: 'Vote out every Mafia member.' },
}

function initialWelcomeCast() {
  const seed = Math.floor(Math.random() * 0x7fffffff) || 1
  return assignSeededAgentNames(ALL_PERSONAS.slice(0, 3), seed).map((persona) => ({
    name: persona.name.split(/\s+/)[0],
    seed: `welcome_${seed}_${persona.id}`,
  }))
}

function RoleIcon({ role, size = 24 }: { role: Role; size?: number }) {
  return role === 'mafia' ? <MoonStar size={size} /> : role === 'sheriff' ? <Shield size={size} /> : role === 'doctor' ? <Heart size={size} /> : <Sun size={size} />
}

function Brand({ small = false }: { small?: boolean }) {
  return <div className={`mafia-brand ${small ? 'is-small' : ''}`} aria-label="Mafia"><span className="brand-emblem"><MoonStar size={small ? 21 : 25} strokeWidth={1.6} /></span><span>mafia<span className="brand-period">.</span></span></div>
}

function Dialog({ open, onClose, title, children, className = '' }: { open: boolean; onClose: () => void; title: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (open) {
      if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal() }
      else dialog.setAttribute('open', '')
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') dialog.close()
      else dialog.removeAttribute('open')
    }
    return () => { if (open && previous?.isConnected) previous.focus() }
  }, [open])
  return <dialog ref={ref} className={`cinema-dialog ${className}`} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); onClose() }} onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div className="dialog-content"><div className="dialog-heading"><h2 id={titleId}>{title}</h2><button type="button" className="square-button" onClick={onClose} aria-label={`Close ${title}`} autoFocus><X size={20} /></button></div>{open && children}</div>
  </dialog>
}

function Rules({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <Dialog open={open} onClose={onClose} title="How to play" className="rules-dialog">
    <p className="dialog-intro">Everyone gets a secret role. Any player can bluff about their role or actions. The moderator records the actual votes and results.</p>
    <ol className="rules-cycle"><li><Moon size={23} /><strong>Night</strong><p>The Mafia, Sheriff and Doctor act in private.</p></li><li><MessageCircle size={23} /><strong>Discussion</strong><p>Compare what you know and make your case.</p></li><li><Fingerprint size={23} /><strong>Vote</strong><p>Vote to eliminate one player. A tie eliminates nobody.</p></li></ol>
    <div className="rules-roles">{(Object.keys(ROLE_COPY) as Role[]).map((role) => <article key={role} className={`role-detail role-${role}`}><RoleIcon role={role} size={22} /><div><h3>{ROLE_COPY[role].name}</h3><p>{ROLE_COPY[role].description}</p></div></article>)}</div>
    <p className="gentle-note"><Info size={16} /> The town wins by finding every Mafia member. The Mafia wins when it controls the vote.</p>
    <button type="button" className="button button-coral button-wide" onClick={onClose}>Back to the table</button>
  </Dialog>
}

function Welcome({ pending, error, inviteCode, onCreate, onJoin }: Pick<RoomExperienceProps, 'pending' | 'error' | 'inviteCode' | 'onCreate' | 'onJoin'>) {
  const [form, setForm] = useState<'create' | 'join' | 'practice'>(inviteCode ? 'join' : 'create')
  const [name, setName] = useState('')
  const [avatarId, setAvatarId] = useState(initialCreature)
  const [code, setCode] = useState(inviteCode ?? '')
  const [count, setCount] = useState<6 | 12>(6)
  const [voice, setVoice] = useState(true)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [welcomeCast] = useState(initialWelcomeCast)
  useEffect(() => { rememberCreature(avatarId) }, [avatarId])
  useEffect(() => { if (inviteCode) { setCode(inviteCode); setForm('join') } }, [inviteCode])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (pending || !name.trim() || (form === 'join' && !code.trim())) return
    const request = form === 'join'
      ? onJoin({ name: name.trim(), avatarId, code: code.trim().toUpperCase() })
      : onCreate({ name: name.trim(), avatarId, playerCount: count, mode: form === 'practice' ? 'practice' : 'online', voiceEnabled: form === 'create' && voice })
    void Promise.resolve(request).catch(() => undefined)
  }
  return <div className="welcome-shell">
    <a className="skip-link" href="#join-table">Skip to game setup</a>
    <header className="welcome-header"><Brand /><button className="quiet-button" type="button" onClick={() => setRulesOpen(true)}><CircleHelp size={17} /> How to play</button></header>
    <main className="welcome-main">
      <section className="welcome-story" aria-labelledby="welcome-title">
        <h1 id="welcome-title">Everyone has<br />an <em>alibi.</em></h1>
        <p className="welcome-lede">Someone at the table is Mafia. Play with friends or face the computer players on your own.</p>
        <ul className="welcome-cast" aria-label="Meet the computer players">
          {welcomeCast.map(({ name, seed }) => <li key={seed} className="cast-card"><CharacterPortrait seed={seed} /><span>{name}</span></li>)}
        </ul>
      </section>
      <section className="join-card" id="join-table" tabIndex={-1} aria-labelledby="setup-title">
        <h2 id="setup-title">Take a seat</h2>
        <div className="form-tabs" role="group" aria-label="Room action">
          {(['create', 'join', 'practice'] as const).map((mode) => <button key={mode} type="button" aria-pressed={form === mode} disabled={pending} onClick={() => setForm(mode)}>{mode === 'create' ? 'Host' : mode === 'join' ? 'Join' : 'Practice'}</button>)}
        </div>
        <form onSubmit={submit}>
          <label className="input-label" htmlFor="table-name">What should we call you?</label>
          <input id="table-name" className="cinema-input" value={name} onChange={(event) => setName(event.target.value)} maxLength={28} placeholder="Your name at the table" autoComplete="nickname" required />
          <CreatureCustomizer value={avatarId} onChange={setAvatarId} />
          {form === 'join' ? <div className="room-code-field"><label className="input-label" htmlFor="invite-code">Your room code</label><input id="invite-code" className="cinema-input code-input" value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} maxLength={12} autoComplete="off" autoCapitalize="characters" spellCheck={false} required /></div> : <>
            <fieldset className="table-size-field"><legend>Table size</legend><div className="table-size-options">{([6, 12] as const).map((size) => <button key={size} type="button" onClick={() => setCount(size)} aria-pressed={count === size} className={count === size ? 'is-selected' : ''}><strong>{size} seats</strong><small>{MATCH_MAFIA_COUNT[size]} Mafia</small>{count === size && <Check size={14} className="choice-check" />}</button>)}</div></fieldset>
            {form === 'create' && <label className="voice-choice"><span className="voice-choice-icon"><Headphones size={21} /></span><span><strong>Allow voice chat</strong><small>Requires a voice-enabled server.</small></span><input type="checkbox" checked={voice} onChange={(event) => setVoice(event.target.checked)} /><span className="switch-visual" aria-hidden="true" /></label>}
          </>}
          {error && <p className="form-error" role="alert"><Info size={16} />{error}</p>}
          <button className="button button-coral button-wide start-game-button" type="submit" disabled={pending || !name.trim() || (form === 'join' && !code.trim())}>{pending ? 'Opening the room…' : form === 'create' ? 'Create my room' : form === 'join' ? 'Take my seat' : 'Start solo practice'}</button>
          <p className="join-footnote">{form === 'practice' ? 'Computer players fill every other seat.' : 'Private rooms. No account needed.'}</p>
        </form>
      </section>
    </main>
    <Rules open={rulesOpen} onClose={() => setRulesOpen(false)} />
  </div>
}

function useClock(room: RoomView | null) {
  const [now, setNow] = useState(Date.now)
  const anchor = useMemo(() => ({ serverTime: room?.serverTime ?? Date.now(), receivedAt: Date.now() }), [room?.serverTime])
  useEffect(() => { const interval = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(interval) }, [])
  const serverNow = anchor.serverTime + Math.max(0, now - anchor.receivedAt)
  const seconds = room?.deadline ? Math.max(0, Math.ceil((room.deadline - serverNow) / 1000)) : null
  return { seconds, text: seconds === null ? null : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` }
}

function SeatCard({ seat, selfId, hostId, speaking = false, selected = false, selectable = false, onSelect, lobby = false, votes, investigation }: { seat: PublicSeat; selfId: string; hostId: string; speaking?: boolean; selected?: boolean; selectable?: boolean; onSelect?: (id: string) => void; lobby?: boolean; votes?: number; investigation?: 'mafia' | 'not-mafia' }) {
  const content = <>
    <div className="seat-art"><CharacterPortrait seed={seat.avatarId || seat.id} /><span className="seat-number-badge">{seat.isHuman ? 'Human' : 'Computer'}</span>{!seat.alive && <span className="eliminated-art"><Skull size={29} /></span>}{speaking && <span className="seat-speaking-label"><AudioLines size={12} /> Speaking</span>}{selected && <span className="seat-selected-check"><Check size={17} strokeWidth={3} /></span>}</div>
    <div className="seat-details"><div className="seat-name"><strong>{seat.name}</strong>{seat.id === hostId && <Crown size={13} aria-label="Host" />}{seat.id === selfId && <span className="you-label">YOU</span>}</div><div className="seat-status">
      {lobby ? <span className={seat.ready ? 'status-ready' : ''}>{seat.ready && <CheckCheck size={12} />}{seat.isHuman && !seat.connected ? 'Reconnecting' : seat.ready ? 'Ready' : 'Not ready'}</span>
        : seat.revealedRole ? <span className={`revealed-role role-${seat.revealedRole}`}><RoleIcon role={seat.revealedRole} size={11} />{ROLE_COPY[seat.revealedRole].name}</span>
          : !seat.alive ? <span>Eliminated</span>
            : investigation ? <span className={`investigation-tag is-${investigation}`}><Eye size={11} />{investigation === 'mafia' ? 'Mafia' : 'Not Mafia'}</span>
              : !seat.connected && seat.isHuman ? <span><WifiOff size={11} />{seat.controller === 'proxy' ? 'Computer filling in' : 'Reconnecting'}</span> : null}
      {typeof votes === 'number' && votes > 0 && <span className="seat-vote-count">{votes} {votes === 1 ? 'vote' : 'votes'}</span>}
    </div></div>
  </>
  const className = `cinema-seat ${speaking ? 'is-speaking' : ''} ${selected ? 'is-selected' : ''} ${!seat.alive ? 'is-eliminated' : ''} ${seat.id === selfId ? 'is-self' : ''} ${lobby ? 'is-lobby-seat' : ''}`
  return selectable ? <button type="button" className={`${className} is-selectable`} onClick={() => onSelect?.(seat.id)} aria-pressed={selected} aria-label={`Select ${seat.name}${seat.id === selfId ? ', yourself' : ''}`}>{content}</button> : <article className={className} aria-label={`${seat.name}${seat.id === selfId ? ', you' : ''}${speaking ? ', speaking' : ''}`}>{content}</article>
}

function RoomLobby({ snapshot, pending, connected, onCommand, localRoom }: { snapshot: RoomSnapshot; pending: boolean; connected: boolean; onCommand: UiCallback<RoomAction>; localRoom: boolean }) {
  const { room, self } = snapshot
  const [avatarDraft, setAvatarDraft] = useState<string | null>(null)
  const [avatarError, setAvatarError] = useState('')
  const [savingAvatar, setSavingAvatar] = useState(false)
  const saveAvatar = async () => {
    if (!avatarDraft || savingAvatar) return
    setSavingAvatar(true); setAvatarError('')
    try {
      await onCommand({ type: 'avatar', payload: { avatarId: avatarDraft } })
      rememberCreature(avatarDraft)
      setAvatarDraft(null)
    } catch { setAvatarError('Your creature could not be saved. Please try again.') }
    finally { setSavingAvatar(false) }
  }
  const humans = room.seats.filter((seat) => seat.isHuman)
  const me = room.seats.find((seat) => seat.id === self.seatId)
  const agentCount = room.playerCount - humans.length
  const readyCount = humans.filter((seat) => seat.ready).length
  const hasAudio = room.voice.enabled && room.voice.available && room.budget.mode === 'enhanced'
  return <main className="lobby-main" id="room-main" tabIndex={-1}>
    <div className="lobby-intro">
      <div><h1>{localRoom ? 'Local table' : 'Room lobby'}</h1><p>{room.playerCount}-seat table · {hasAudio ? localRoom ? 'Computer voices and text' : 'Voice and text' : 'Text only'}</p></div>
      {localRoom ? <p className="local-room-note">This room runs in your browser. Online invitations are unavailable.</p> : <div className="lobby-invite-card"><CopyInvite code={room.code} includeLink /><p>Share the code or link to invite friends.</p></div>}
    </div>
    <section className="lobby-ready-card" aria-labelledby="ready-title">
      <div><h2 id="ready-title">{readyCount} of {humans.length} ready</h2><p>{self.seatId === room.hostId ? 'Deal once everyone is ready.' : 'The host deals once everyone is ready.'}</p></div>
      <div className="ready-actions">
        <button type="button" className={`button ${me?.ready ? 'button-ready' : 'button-cream'}`} aria-pressed={me?.ready ?? false} disabled={pending || !connected || !self.capabilities.ready} onClick={() => void Promise.resolve(onCommand({ type: 'ready', payload: { ready: !me?.ready } })).catch(() => undefined)}><Check size={17} />I’m ready</button>
        {self.seatId === room.hostId && <button type="button" className="button button-coral" disabled={pending || !connected || !self.capabilities.start} onClick={() => void Promise.resolve(onCommand({ type: 'start' })).catch(() => undefined)}>Deal the cards</button>}
      </div>
    </section>
    <section className="lobby-roster" aria-labelledby="lobby-cast-title">
      <div className="section-heading"><div><h2 id="lobby-cast-title">At the table</h2></div><p>{humans.length} {humans.length === 1 ? 'human' : 'humans'} · {agentCount} computer {agentCount === 1 ? 'seat' : 'seats'}</p></div>
      <div className="lobby-customize"><button type="button" className="quiet-button" disabled={!connected || pending} onClick={() => { setAvatarDraft(me?.avatarId ?? initialCreature()); setAvatarError('') }}><Settings2 size={15} /> Customize my creature</button></div>
      <div className={`lobby-seat-grid seats-${room.playerCount}`}>{room.seats.map((seat) => <SeatCard key={seat.id} seat={seat} selfId={self.seatId} hostId={room.hostId} lobby />)}</div>
    </section>
    <Dialog open={avatarDraft !== null} onClose={() => { if (!savingAvatar) setAvatarDraft(null) }} title="Your creature, your character." className="creature-dialog">
      {avatarDraft !== null && <fieldset disabled={savingAvatar}><CreatureCustomizer value={avatarDraft} onChange={setAvatarDraft} expanded /></fieldset>}
      {avatarError && <p className="form-error" role="alert">{avatarError}</p>}
      <div className="dialog-actions"><button type="button" className="button button-subtle" disabled={savingAvatar} onClick={() => setAvatarDraft(null)}>Cancel</button><button type="button" className="button button-coral" disabled={savingAvatar || pending || !connected} onClick={() => void saveAvatar()}>{savingAvatar ? 'Saving…' : 'Save my creature'}<Check size={16} /></button></div>
    </Dialog>
  </main>
}

function RoundRibbon({ room, clock }: { room: RoomView; clock: ReturnType<typeof useClock> }) {
  const preNight = room.round === 0
  const steps: { phase: RoomPhase; label: string; icon: ReactNode }[] = preNight
    ? [
        { phase: 'role-reveal', label: 'Your secret', icon: <LockKeyhole size={15} /> },
        { phase: 'discussion', label: 'Opening talk', icon: <MessageCircle size={15} /> },
        { phase: 'night', label: 'Night 1', icon: <Moon size={15} /> },
      ]
    : [
        { phase: 'night', label: 'Night', icon: <Moon size={15} /> },
        { phase: 'dawn', label: 'Daybreak', icon: <Sun size={15} /> },
        { phase: 'discussion', label: 'Discussion', icon: <MessageCircle size={15} /> },
        { phase: 'vote', label: 'Vote', icon: <Fingerprint size={15} /> },
        { phase: 'verdict', label: 'Verdict', icon: <Shield size={15} /> },
      ]
  const current = steps.findIndex((step) => step.phase === room.phase)
  return <div className="round-ribbon"><div className="round-number"><span>{preNight ? 'OPENING' : 'ROUND'}</span><strong>{preNight ? '00' : String(room.round).padStart(2, '0')}</strong></div><ol aria-label="Round progress">{steps.map((step, index) => <li key={step.phase} className={step.phase === room.phase ? 'is-current' : current > index ? 'is-past' : ''} aria-current={step.phase === room.phase ? 'step' : undefined}>{current > index ? <Check size={15} /> : step.icon}<span>{step.label}</span></li>)}</ol><div className={`phase-timer ${clock.seconds !== null && clock.seconds <= 20 ? 'is-urgent' : ''}`} role="timer" aria-live="off" aria-label={clock.text ? `${clock.text} remaining` : 'Waiting for the next phase'}><span>{clock.text ? 'TIME LEFT' : room.phase === 'role-reveal' ? 'GET ACQUAINTED' : 'AT THE TABLE'}</span><strong>{clock.text ?? `${room.seats.filter((seat) => seat.alive).length} alive`}</strong></div></div>
}

function SpeakerSpotlight({ room, self }: { room: RoomView; self: SelfView }) {
  const activeHumans = room.seats.filter((seat) => seat.isHuman && seat.alive && room.humanSpeakingIds.includes(seat.id))
  const humanCaptions = room.seats.flatMap((seat) => {
    const caption = seat.isHuman && seat.alive ? room.humanCaptions?.find((item) => item.seatId === seat.id && item.text.trim()) : undefined
    return caption ? [{ seat, text: caption.text }] : []
  })
  const bot = room.seats.find((seat) => seat.id === room.floor.speakerId)
  const lastSpeech = room.transcript.filter((event) => event.kind === 'speech' && event.round === room.round).at(-1)
  const current = room.floor.status === 'speaking' && activeHumans.length === 0 && humanCaptions.length === 0
  if (room.phase === 'game-over') return null
  if (room.phase === 'night' && self.capabilities.mafiaChat) {
    const mafiaSpeakingIds = self.mafiaSpeakingIds ?? []
    const activeMafiaHumans = room.seats.filter((seat) => seat.isHuman && seat.alive && mafiaSpeakingIds.includes(seat.id))
    const mafiaCaptions = room.seats.flatMap((seat) => {
      const caption = seat.isHuman && seat.alive ? self.mafiaCaptions?.find((item) => item.seatId === seat.id && item.text.trim()) : undefined
      return caption ? [{ seat, text: caption.text }] : []
    })
    const mafiaFloor = self.mafiaFloor ?? { status: 'idle' as const }
    const mafiaBot = room.seats.find((seat) => seat.id === mafiaFloor.speakerId)
    const lastMafiaSpeech = self.mafiaMessages.filter((event) => event.round === room.round && event.phase === 'night').at(-1)
    const mafiaCurrent = mafiaFloor.status === 'speaking' && activeMafiaHumans.length === 0 && mafiaCaptions.length === 0
    const mafiaPendingAudio = (mafiaCurrent && !mafiaFloor.caption) || mafiaFloor.status === 'preparing'
    return <div className={`table-spotlight discussion-spotlight mafia-night-spotlight ${mafiaCurrent ? 'has-speaker' : ''} ${mafiaCaptions.length ? 'has-human-captions' : ''}`}>
      <div className="live-label mafia-live-label"><LockKeyhole size={11} />{activeMafiaHumans.length || mafiaCurrent ? 'Mafia speaking' : mafiaCaptions.length ? 'Mafia live captions' : mafiaFloor.status === 'preparing' ? 'Partner replying' : 'Private Mafia channel'}</div>
      <div className="spotlight-speakers">{activeMafiaHumans.length ? activeMafiaHumans.map((seat) => <span className="human-speaker-chip is-mafia-chip" key={seat.id}><AudioLines size={14} />{seat.name}</span>) : <h2>{mafiaCaptions.length ? 'Between partners' : mafiaCurrent || mafiaFloor.status === 'preparing' ? mafiaBot?.name ?? 'Your partner' : 'Mafia night channel'}</h2>}</div>
      {mafiaCaptions.length ? <section className="human-live-captions" aria-label="Live Mafia captions" aria-live="polite" aria-relevant="additions text" tabIndex={0}>
        {mafiaCaptions.map(({ seat, text }) => <article className="human-live-caption is-mafia-caption" key={seat.id} aria-label={`${seat.name}, live Mafia caption`}><div className="human-caption-byline"><strong>{seat.name}</strong><span>Private · Live caption</span></div><p>{text}</p></article>)}
      </section> : <div className="spotlight-quote">{mafiaFloor.caption && (mafiaCurrent || mafiaFloor.status === 'interrupted') ? <><p>“{mafiaFloor.caption}”</p><span className="caption-status">{mafiaFloor.status === 'interrupted' ? 'Interrupted' : 'Private · Live caption'}</span></> : mafiaPendingAudio ? null : lastMafiaSpeech ? <><p>“{lastMafiaSpeech.text}”</p><span className="caption-status">{lastMafiaSpeech.speaker} · Mafia only{lastMafiaSpeech.interrupted ? ' · Interrupted' : ''}</span></> : <p className="spotlight-idle">Only living Mafia can hear or read this channel.</p>}</div>}
    </div>
  }
  if (room.phase !== 'discussion') return <div className={`table-spotlight phase-spotlight spotlight-${room.phase}`}><div className="spotlight-symbol" aria-hidden="true">{room.phase === 'night' ? <Moon size={36} /> : room.phase === 'vote' ? <Fingerprint size={36} /> : room.phase === 'dawn' ? <Sun size={36} /> : room.phase === 'verdict' ? <Shield size={36} /> : <LockKeyhole size={34} />}</div><h2>{PHASE_LABEL[room.phase]}</h2></div>
  const publicPendingAudio = (current && !room.floor.caption) || room.floor.status === 'preparing'
  return <div className={`table-spotlight discussion-spotlight ${current ? 'has-speaker' : ''} ${humanCaptions.length ? 'has-human-captions' : ''}`}>
    <div className="live-label">{activeHumans.length || current ? 'Speaking' : humanCaptions.length ? 'Live captions' : room.floor.status === 'preparing' ? 'Preparing a reply' : room.round === 0 ? 'Before Night 1' : 'Discussion'}</div>
    <div className="spotlight-speakers">{activeHumans.length ? activeHumans.map((seat) => <span className="human-speaker-chip" key={seat.id}><AudioLines size={14} />{seat.name}</span>) : <h2>{humanCaptions.length ? 'The room, in words' : current || room.floor.status === 'preparing' ? bot?.name ?? 'The table' : 'The floor is open'}</h2>}</div>
    {humanCaptions.length ? <section className="human-live-captions" aria-label="Live human captions" aria-live="polite" aria-relevant="additions text" tabIndex={0}>
      {humanCaptions.map(({ seat, text }) => <article className="human-live-caption" key={seat.id} aria-label={`${seat.name}, live caption`}><div className="human-caption-byline"><strong>{seat.name}</strong><span>Live caption</span></div><p>{text}</p></article>)}
    </section> : <div className="spotlight-quote">{room.floor.caption && (current || room.floor.status === 'interrupted') ? <><p>“{room.floor.caption}”</p><span className="caption-status">{room.floor.status === 'interrupted' ? 'Interrupted' : 'Live caption'}</span></> : publicPendingAudio ? null : lastSpeech ? <><p>“{lastSpeech.text}”</p><span className="caption-status">{lastSpeech.speaker} · Last heard{lastSpeech.interrupted ? ' · Interrupted' : ''}</span></> : <p className="spotlight-idle">{room.round === 0 ? 'Say hello before the first night begins.' : 'No statements yet.'}</p>}</div>}
  </div>
}

function TownRecord({ events, showHeading = true }: { events: PublicEvent[]; showHeading?: boolean }) {
  const [filter, setFilter] = useState<'all' | 'events'>('all')
  const [unread, setUnread] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const lastSequence = useRef(-1)
  const visible = useMemo(() => filter === 'all' ? events : events.filter((event) => event.kind === 'system'), [events, filter])
  useEffect(() => {
    const el = scrollRef.current
    const added = visible.filter((event) => event.sequence > lastSequence.current).length
    lastSequence.current = visible.at(-1)?.sequence ?? -1
    if (el && follow.current) el.scrollTop = el.scrollHeight
    else if (added) setUnread((value) => value + added)
  }, [visible])
  const changeFilter = (next: typeof filter) => {
    if (next === filter) return
    follow.current = true
    setUnread(0)
    setFilter(next)
  }
  return <section className="town-record" aria-label="Town record">{showHeading && <div className="record-header"><div><BookOpen size={18} /><h2>Town record</h2></div><span className="record-count">{events.length}</span></div>}<div className="record-tabs" role="group" aria-label="Record filter"><button type="button" aria-pressed={filter === 'all'} className={filter === 'all' ? 'is-active' : ''} onClick={() => changeFilter('all')}>Everything</button><button type="button" aria-pressed={filter === 'events'} className={filter === 'events' ? 'is-active' : ''} onClick={() => changeFilter('events')}>Key events</button></div><div className="record-scroll" ref={scrollRef} tabIndex={0} aria-label="Record entries" onScroll={() => { const el = scrollRef.current; if (el) { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; if (follow.current) setUnread(0) } }}>
    {!visible.length && <div className="record-empty"><h3>{filter === 'events' ? 'No key events yet' : 'No entries yet'}</h3><p>Public statements and game events appear here.</p></div>}
    {visible.map((event, index) => <div key={event.id}>{(index === 0 || visible[index - 1].round !== event.round) && <div className="record-round"><span />{event.round ? `Round ${event.round}` : 'Setup'}<span /></div>}<article className={`record-entry is-${event.kind}`}><div className="record-byline"><strong>{event.speaker}</strong></div><p>{event.text}</p>{event.interrupted && <small className="caption-status">Interrupted</small>}</article></div>)}
    </div>{unread > 0 && <button type="button" className="new-messages" onClick={() => { const el = scrollRef.current; if (el) { el.scrollTop = el.scrollHeight; el.focus() } follow.current = true; setUnread(0) }}><ArrowDown size={13} />{unread} new {unread === 1 ? 'entry' : 'entries'}</button>}</section>
}

function TextComposer({ onSubmit, disabled, placeholder = 'Make your case to the table…', privateChannel = false }: { onSubmit: UiCallback<string>; disabled: boolean; placeholder?: string; privateChannel?: boolean }) {
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const inputId = useId()
  const submit = async (event: FormEvent) => { event.preventDefault(); if (!draft.trim() || disabled || sending) return; setSending(true); try { await onSubmit(draft.trim()); setDraft('') } catch { /* The shared controller presents the error; keep the draft. */ } finally { setSending(false) } }
  return <form className="statement-form" onSubmit={(event) => void submit(event)}>
    <label htmlFor={inputId}>{privateChannel ? 'Message your Mafia partners' : 'Your statement to the table'}</label>
    <div className={`text-composer ${privateChannel ? 'is-private' : ''}`}>
      <input id={inputId} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={600} placeholder={placeholder} autoComplete="off" disabled={disabled || sending} />
      <button type="submit" disabled={disabled || sending || !draft.trim()} aria-label={privateChannel ? 'Send private message' : 'Send statement'}>{sending ? <span className="tiny-spinner" /> : <Send size={17} />}</button>
    </div>
  </form>
}

type AudioControlProps = Pick<RoomExperienceProps, 'audio' | 'localRoom' | 'onConnectAudio' | 'onMicrophoneToggle' | 'onPlaybackChange' | 'onPushToTalk'>

function AudioControls({ audio, localRoom, micAllowed, privateChannel = false, onConnectAudio, onMicrophoneToggle, onPlaybackChange, onPushToTalk }: AudioControlProps & { micAllowed: boolean; privateChannel?: boolean }) {
  const press = () => { void Promise.resolve(onPushToTalk(true)).catch(() => undefined) }
  const release = useCallback(() => { void Promise.resolve(onPushToTalk(false)).catch(() => undefined) }, [onPushToTalk])
  const usesPushToTalk = !localRoom && audio.pushToTalk
  const onExpectedChannel = localRoom || (privateChannel ? audio.channel === 'mafia' : audio.channel !== 'mafia')
  useEffect(() => {
    if (!usesPushToTalk) return
    window.addEventListener('blur', release)
    return () => { window.removeEventListener('blur', release); release() }
  }, [usesPushToTalk, release])
  useEffect(() => {
    if (usesPushToTalk && (!audio.connected || !onExpectedChannel || audio.connecting || !micAllowed)) release()
  }, [usesPushToTalk, audio.connected, onExpectedChannel, audio.connecting, micAllowed, release])

  if (!audio.available) return null
  if (audio.connected && audio.connecting) return <span className="text-table-label" role="status"><Wifi size={16} /> {privateChannel ? 'Switching to Mafia audio…' : 'Reconnecting audio…'}</span>
  if (!audio.connected || !onExpectedChannel) return <button type="button" className="button button-subtle audio-join-button" disabled={audio.connecting} onClick={() => void Promise.resolve(onConnectAudio()).catch(() => undefined)}><Headphones size={17} />{audio.connecting ? (privateChannel ? 'Connecting Mafia audio…' : 'Connecting audio…') : localRoom ? (privateChannel ? 'Enable partner voices' : 'Enable computer voices') : privateChannel ? 'Join Mafia audio' : 'Join room audio'}</button>

  const micOn = audio.micEnabled && micAllowed
  const muteLabel = privateChannel
    ? (audio.playbackEnabled ? 'Mute Mafia audio' : 'Enable Mafia audio')
    : (audio.playbackEnabled ? 'Mute room audio' : 'Enable room audio')
  return <div className="audio-control-row">
    {!localRoom && (usesPushToTalk ? <button
      type="button" className={`microphone-button ${privateChannel ? 'is-private-mic' : ''} ${micOn ? 'is-on' : ''}`} disabled={!micAllowed}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        event.currentTarget.setPointerCapture?.(event.pointerId)
        press()
      }}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onBlur={release}
      onKeyDown={(event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return
        event.preventDefault()
        if (!event.repeat) press()
      }}
      onKeyUp={(event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return
        event.preventDefault()
        release()
      }}
    ><Mic size={19} />{micAllowed ? 'Hold to talk' : 'Mic paused'}</button> : <button
      type="button" className={`microphone-button ${privateChannel ? 'is-private-mic' : ''} ${micOn ? 'is-on' : ''}`} disabled={!micAllowed}
      onClick={() => void Promise.resolve(onMicrophoneToggle()).catch(() => undefined)}
      aria-label={!micAllowed ? 'Microphone paused for this phase' : privateChannel ? (micOn ? 'Mute Mafia microphone' : 'Unmute Mafia microphone') : micOn ? 'Mute microphone' : 'Unmute microphone'}
    >{micOn ? <Mic size={19} /> : <MicOff size={19} />}<span>{!micAllowed ? 'Mic paused' : privateChannel ? (micOn ? 'Mafia mic on' : 'Mafia mic off') : micOn ? 'Mic is on' : 'Mic is off'}</span></button>)}
    <button type="button" className={`square-button playback-button ${!audio.playbackEnabled ? 'needs-unlock' : ''}`} aria-label={muteLabel} title={muteLabel} onClick={() => void Promise.resolve(onPlaybackChange(!audio.playbackEnabled)).catch(() => undefined)}>{audio.playbackEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}</button>
  </div>
}

function ActionDock({ snapshot, selectedTarget, pending, connected, onCommand, onReveal, audioProps }: { snapshot: RoomSnapshot; selectedTarget: string; pending: boolean; connected: boolean; onCommand: UiCallback<RoomAction>; onReveal: () => void; audioProps: AudioControlProps }) {
  const { room, self } = snapshot
  const me = room.seats.find((seat) => seat.id === self.seatId)
  const target = self.legalTargetIds.includes(selectedTarget) ? room.seats.find((seat) => seat.id === selectedTarget) : undefined
  const blocked = pending || !connected || room.suspended
  const send = (command: RoomAction) => { void Promise.resolve(onCommand(command)).catch(() => undefined) }
  const preNightDiscussion = room.phase === 'discussion' && room.round === 0
  const hostCanStartNight = preNightDiscussion && self.seatId === room.hostId && Boolean(me?.alive)
  const livingCount = room.seats.filter((seat) => seat.alive).length
  const voteCallIds = room.voteCallIds ?? []
  const voteCallQuorum = room.voteCallQuorum ?? Math.floor(livingCount / 2) + 1
  const canCallVote = !preNightDiscussion && Boolean(me?.alive)
  const hasCalledVote = voteCallIds.includes(self.seatId)
  if (room.phase === 'discussion') return <section className="action-dock discussion-dock" aria-label="Your discussion controls">
    <div className="dock-topline"><h2>{me?.alive ? (preNightDiscussion ? 'Talk before Night 1' : 'Speak to the table') : 'Spectating'}</h2><AudioControls {...audioProps} micAllowed={self.capabilities.speak && connected && !room.suspended} /></div>
    {self.capabilities.speak
      ? <TextComposer disabled={blocked} placeholder={preNightDiscussion ? 'Say hello before Night 1…' : 'Make your case to the table…'} onSubmit={(text) => onCommand({ type: 'statement', payload: { text } })} />
      : <p className="dock-note">{me?.alive ? 'Your seat can’t speak right now.' : 'Eliminated players can follow the discussion.'}</p>}
    {hostCanStartNight && <div className="discussion-dock-footer"><button type="button" className="button button-subtle call-vote-button" disabled={blocked} onClick={() => send({ type: 'advance' })}>Begin Night 1</button></div>}
    {canCallVote && <div className="discussion-dock-footer">
      <p className="dock-note">
        {voteCallIds.length >= voteCallQuorum
          ? `${voteCallIds.length} of ${voteCallQuorum} ready — opening the vote…`
          : `${voteCallIds.length} of ${voteCallQuorum} ready to vote (majority needed)`}
      </p>
      <button type="button" className="button button-subtle call-vote-button" disabled={blocked || hasCalledVote} onClick={() => send({ type: 'advance' })}>
        {hasCalledVote ? 'Vote called' : 'Call the vote'}
      </button>
    </div>}
  </section>

  let title: string, detail: string, icon: ReactNode, control: ReactNode = null
  if (room.phase === 'role-reveal') {
    title = self.roleAcknowledged ? 'Role confirmed' : 'Check your role'
    detail = self.roleAcknowledged ? 'Waiting for the rest of the table.' : 'Only you can see this card.'
    icon = <LockKeyhole size={25} />
    control = <button type="button" className="button button-coral" onClick={onReveal}><Eye size={17} />{self.roleAcknowledged ? 'See my role' : 'Reveal my role'}</button>
  } else if (room.phase === 'night') {
    icon = <Moon size={25} />
    if (self.capabilities.night && !self.submitted) {
      const lastProtected = self.lastProtectedId ? room.seats.find((seat) => seat.id === self.lastProtectedId) : undefined
      title = self.role === 'mafia' ? 'Nominate a target' : self.role === 'sheriff' ? 'Choose whom to investigate' : 'Choose whom to protect'
      detail = target
        ? `Selected: ${target.id === self.seatId ? `${target.name} (yourself)` : target.name}`
        : self.role === 'doctor'
          ? lastProtected
            ? `Choose a living player to protect. You cannot protect ${lastProtected.id === self.seatId ? 'yourself' : lastProtected.name} two nights in a row.`
            : 'Choose any living player to protect, including yourself. Your choice is private.'
          : self.role === 'sheriff'
            ? 'Choose an eligible player to investigate. Their alignment is revealed to you at daybreak.'
            : 'Choose an eligible player. Your choice is private.'
      control = <button className="button button-coral" type="button" disabled={blocked || !target} onClick={() => target && send({ type: 'night', payload: { targetId: target.id } })}>{pending ? 'Sealing your choice…' : 'Confirm my choice'}</button>
    } else {
      const sealedTarget = self.nightTargetId ? room.seats.find((seat) => seat.id === self.nightTargetId) : undefined
      title = self.submitted ? 'Night action sealed' : 'Waiting for daybreak'
      detail = self.submitted
        ? sealedTarget && self.role === 'sheriff'
          ? `Investigating ${sealedTarget.name}. Your result will appear at daybreak.`
          : sealedTarget && self.role === 'doctor'
            ? `Protecting ${sealedTarget.id === self.seatId ? 'yourself' : sealedTarget.name} tonight.`
            : sealedTarget && self.role === 'mafia'
              ? `Nominated ${sealedTarget.name}. Your choice is private.`
              : 'Your choice is private.'
        : me?.alive ? 'You have no night action.' : 'You’re spectating.'
    }
  } else if (room.phase === 'vote') {
    title = self.submitted ? 'Vote sealed' : me?.alive ? 'Cast your vote' : 'Watching the vote'
    detail = self.submitted || !me?.alive ? 'Votes are revealed together.' : target ? `Selected: ${target.name}` : 'Select a player at the table.'
    icon = <Fingerprint size={25} />
    control = self.capabilities.vote && !self.submitted
      ? <button type="button" className="button button-coral" disabled={blocked || !target} onClick={() => target && send({ type: 'vote', payload: { targetId: target.id } })}>{pending ? 'Sending vote…' : target ? `Vote for ${target.name}` : 'Select a player'}</button>
      : <span className="sealed-status"><CheckCheck size={18} />{room.voteSubmissionCount} {room.voteSubmissionCount === 1 ? 'vote' : 'votes'} sealed</span>
  } else {
    const dawn = room.phase === 'dawn'
    const event = room.transcript.filter((item) => item.kind === 'system' && item.phase === room.phase).at(-1)
    title = dawn ? 'Overnight result' : 'Vote result'
    detail = event?.text ?? (dawn ? 'Resolving night actions…' : 'Counting votes…')
    icon = dawn ? <Sun size={25} /> : <Shield size={25} />
  }
  if (room.phase === 'night' && self.capabilities.mafiaChat) {
    const livingPartners = self.teammates.filter((partner) => room.seats.some((seat) => seat.id === partner.id && seat.alive))
    const tonightMessages = self.mafiaMessages.filter((event) => event.round === room.round && event.phase === 'night').slice(-4)
    const partnerSummary = livingPartners.length
      ? `Only you and ${livingPartners.map((partner) => partner.name).join(', ')} can hear or read this.`
      : 'Only living Mafia can hear or read this channel.'
    return <section className="action-dock mafia-night-dock" aria-label="Your game action">
      <div className="phase-action-row">
        <span className="dock-symbol" aria-hidden="true">{icon}</span>
        <div className="dock-copy"><h2>{title}</h2><p>{detail}</p></div>
        {control}
      </div>
      <div className="mafia-night-channel" aria-label="Private Mafia channel">
        <div className="mafia-channel-header">
          <div className="mafia-channel-title">
            <span className="mafia-channel-badge"><LockKeyhole size={12} /> Private · Mafia only</span>
            <p>{partnerSummary}</p>
          </div>
          <AudioControls
            {...audioProps}
            privateChannel
            micAllowed={self.capabilities.mafiaChat && connected && !room.suspended && (Boolean(audioProps.localRoom) || audioProps.audio.channel === 'mafia')}
          />
        </div>
        {tonightMessages.length > 0 && <div className="mafia-night-messages" aria-label="Mafia night messages">
          {tonightMessages.map((event) => <p key={event.id}><strong>{event.speaker}:</strong> {event.text}</p>)}
        </div>}
        <TextComposer privateChannel disabled={blocked} placeholder="Whisper to your Mafia partners…" onSubmit={(text) => onCommand({ type: 'mafia-chat', payload: { text } })} />
      </div>
    </section>
  }
  return <section className="action-dock phase-action-dock" aria-label="Your game action">
    <span className="dock-symbol" aria-hidden="true">{icon}</span>
    <div className="dock-copy"><h2>{title}</h2><p>{detail}</p></div>
    {control}
  </section>
}

function PrivateRole({ open, onClose, snapshot, onCommand, pending, error }: { open: boolean; onClose: () => void; snapshot: RoomSnapshot; onCommand: UiCallback<RoomAction>; pending: boolean; error: string }) {
  const { self, room } = snapshot
  const role = self.role
  return <Dialog open={open} onClose={onClose} title="For your eyes only" className={`private-dialog ${role ? `private-role-${role}` : ''}`}>
    {role ? <><div className="private-role-card"><span className="private-role-crest" aria-hidden="true"><RoleIcon role={role} size={43} /></span><h3>{ROLE_COPY[role].name}</h3><p>{ROLE_COPY[role].description}</p><div className="role-objective"><strong>{ROLE_COPY[role].objective}</strong></div></div>
    {self.teammates.length > 0 && <section className="private-section"><h3><Users size={16} /> Your partners in crime</h3><div className="partner-list">{self.teammates.map((partner) => <span key={partner.id}>{partner.name}</span>)}</div></section>}
    {self.privateNotice && <p className="private-information"><LockKeyhole size={15} />{self.privateNotice}</p>}
    {self.investigations.length > 0 && <section className="private-section"><h3><Eye size={16} /> Your investigation notes</h3>{self.investigations.map((result) => <div className="investigation-result" key={result.targetId}><span>{room.seats.find((seat) => seat.id === result.targetId)?.name ?? 'A player'}</span><strong>{result.result === 'mafia' ? 'Mafia' : 'Not Mafia'}</strong></div>)}</section>}
    {self.capabilities.mafiaChat && <section className="private-section"><h3><LockKeyhole size={16} /> A word between partners</h3><p className="private-chat-caption">Only your Mafia teammates can read this.</p><div className="mafia-message-list">{self.mafiaMessages.map((event) => <article key={event.id}><strong>{event.speaker}</strong><p>{event.text}</p></article>)}</div><TextComposer privateChannel disabled={pending} placeholder="Keep it between us…" onSubmit={(text) => onCommand({ type: 'mafia-chat', payload: { text } })} /></section>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {self.capabilities.acknowledge && !self.roleAcknowledged ? <button className="button button-coral button-wide" type="button" disabled={pending} onClick={() => { void Promise.resolve(onCommand({ type: 'acknowledge' })).then(onClose).catch(() => undefined) }}>I know my part <Check size={17} /></button> : <button type="button" className="button button-cream button-wide" onClick={onClose}>Keep my secret <LockKeyhole size={16} /></button>}</> : <p className="dialog-intro">Your role will be dealt when the game begins.</p>}
  </Dialog>
}

function AudioSettings({ open, onClose, audio, localRoom, waitingForMatch, onMicrophoneChange, onPushToTalkChange, onPlaybackChange, onConnectAudio }: Pick<RoomExperienceProps, 'audio' | 'localRoom' | 'onMicrophoneChange' | 'onPushToTalkChange' | 'onPlaybackChange' | 'onConnectAudio'> & { open: boolean; onClose: () => void; waitingForMatch: boolean }) {
  const canUseMicrophone = !localRoom && (audio.available || waitingForMatch)
  const devices = audio.microphones.filter((mic) => mic.deviceId)
  const label = localRoom ? 'Computer voices' : 'Room audio'
  return <Dialog open={open} onClose={onClose} title="Audio settings" className="audio-settings-dialog">
    <div className="settings-group">
      <div className="settings-status">
        <Headphones size={23} aria-hidden="true" />
        <div>
          <strong>{label}</strong>
          <p>{audio.connecting ? 'Connecting…' : audio.connected ? (audio.channel === 'mafia' ? 'Connected to private Mafia channel' : 'Connected') : waitingForMatch ? 'Joins automatically once the cards are dealt.' : audio.available ? 'Ready to connect.' : 'This table is text only.'}</p>
          {localRoom && (audio.available || waitingForMatch) && <p>Listen to computer players and reply in text.</p>}
        </div>
      </div>
      {audio.available && !audio.connected && <button className="button button-cream" type="button" disabled={audio.connecting} onClick={() => void Promise.resolve(onConnectAudio()).catch(() => undefined)}>{localRoom ? 'Enable computer voices' : 'Join room audio'}</button>}
      {audio.connected && <button type="button" className="button button-subtle" onClick={() => void Promise.resolve(onPlaybackChange(!audio.playbackEnabled)).catch(() => undefined)}>{audio.playbackEnabled ? 'Mute playback' : 'Enable playback'}</button>}
    </div>
    {canUseMicrophone && <div className="settings-group">
      {audio.connected && devices.length > 0 && <>
        <label className="input-label" htmlFor="microphone-device">Microphone</label>
        <select className="cinema-input dark-input" id="microphone-device" value={audio.selectedMicrophoneId} onChange={(event) => void Promise.resolve(onMicrophoneChange(event.target.value)).catch(() => undefined)}>
          <option value="">System default</option>
          {devices.map((mic, index) => <option key={mic.deviceId} value={mic.deviceId}>{mic.label || `Microphone ${index + 1}`}</option>)}
        </select>
      </>}
      <label className="settings-toggle"><span><strong>Push to talk</strong><span>Hold the talk button to use your microphone.</span></span><input type="checkbox" checked={audio.pushToTalk} onChange={(event) => void Promise.resolve(onPushToTalkChange(event.target.checked)).catch(() => undefined)} /></label>
      <p className="gentle-note"><LockKeyhole size={15} /> The microphone is available during discussion while you’re alive, and in the private Mafia channel at night if you’re Mafia.</p>
    </div>}
    {audio.error && <p className="form-error" role="alert"><Info size={16} />{audio.error}</p>}
  </Dialog>
}

function VoteLedger({ room }: { room: RoomView }) {
  if (!room.votes.length || !['verdict', 'game-over'].includes(room.phase)) return null
  return <details className="vote-ledger-panel"><summary><Fingerprint size={16} /><span>Follow the votes</span><small>{room.votes.length} cast</small><ChevronDown size={16} /></summary><div>{room.votes.map((vote) => <p key={vote.voterId}><strong>{room.seats.find((seat) => seat.id === vote.voterId)?.name ?? 'A player'}</strong><ArrowRight size={13} /><span>{room.seats.find((seat) => seat.id === vote.targetId)?.name ?? 'A player'}</span></p>)}</div></details>
}

function MatchResults({ snapshot, onCommand, pending }: { snapshot: RoomSnapshot; onCommand: UiCallback<RoomAction>; pending: boolean }) {
  const { room, self } = snapshot
  const won = self.role ? (self.role === 'mafia') === (room.winner === 'mafia') : false
  return <section className={`match-results ${room.winner === 'mafia' ? 'mafia-wins' : 'town-wins'}`}><h1>{room.winner === 'mafia' ? 'The Mafia wins' : 'The town wins'}</h1><p>{won ? 'Your side won.' : 'Your side lost.'} All roles are revealed below.</p>{self.capabilities.rematch ? <button className="button button-coral" type="button" disabled={pending} onClick={() => void Promise.resolve(onCommand({ type: 'rematch' })).catch(() => undefined)}><RotateCcw size={17} /> Set up rematch</button> : <span className="results-waiting">The host can set up a rematch.</span>}</section>
}

export function RoomExperience(props: RoomExperienceProps) {
  const { snapshot, connection, pending, error, audio, localRoom = false, onCommand, onLeave } = props
  const [selection, setSelection] = useState<{ phaseId: string; seatId: string }>()
  const [dismissedNoticeKey, setDismissedNoticeKey] = useState('')
  const [privateOpen, setPrivateOpen] = useState(false)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [recordOpen, setRecordOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const clock = useClock(snapshot?.room ?? null)
  useEffect(() => { setPrivateOpen(false); setRecordOpen(false); setLeaveOpen(false); setDismissedNoticeKey('') }, [snapshot?.room.gameId])
  useEffect(() => { if (snapshot?.room.code && document.scrollingElement) document.scrollingElement.scrollTop = 0 }, [snapshot?.room.code, snapshot?.room.phaseId])
  if (!snapshot && connection === 'reconnecting') return <main className="recovery-screen"><div className="recovery-card"><h1>Reconnecting to your room</h1><p role="status">{error || 'Looking for your saved seat…'}</p><button className="button button-cream" type="button" onClick={() => void Promise.resolve(onLeave()).catch(() => undefined)}>Return to setup</button></div></main>
  if (!snapshot) return <Welcome {...props} />
  const { room, self } = snapshot
  const selectedTarget = selection?.phaseId === room.phaseId ? selection.seatId : ''
  const connected = connection === 'connected'
  const lobby = room.phase === 'lobby'
  const hasOtherHumans = room.seats.some((seat) => seat.isHuman && seat.id !== self.seatId && (lobby || seat.controller !== 'proxy'))
  const canSelect = !pending && connected && !room.suspended && !self.submitted && ((room.phase === 'night' && self.capabilities.night) || (room.phase === 'vote' && self.capabilities.vote))
  const votes = room.votes.reduce<Record<string, number>>((counts, vote) => ({ ...counts, [vote.targetId]: (counts[vote.targetId] ?? 0) + 1 }), {})
  const investigationsBySeat = new Map(self.investigations.map((item) => [item.targetId, item.result]))
  const noticeKey = self.privateNotice ? `${room.gameId ?? ''}:${room.round}:${self.privateNotice}` : ''
  const showPrivateBanner = Boolean(self.privateNotice) && !['lobby', 'role-reveal', 'night', 'game-over'].includes(room.phase) && dismissedNoticeKey !== noticeKey
  const noticeTone = self.role === 'sheriff' && self.privateNotice
    ? /\bis Mafia\b/i.test(self.privateNotice) ? 'is-mafia' : 'is-clear'
    : 'is-neutral'
  return <div className={`room-experience phase-${room.phase} ${lobby ? 'is-lobby' : 'is-playing'}`}>
    <a className="skip-link" href="#room-main">Skip to the table</a>
    <header className="room-header"><Brand small /><span className="header-divider" />{localRoom ? <span className="local-room-label">Local play</span> : <CopyInvite code={room.code} />}<div className={`connection-pill connection-${connection}`} role="status">{connected ? <span className="status-dot" /> : <WifiOff size={13} />}<span>{connected ? 'CONNECTED' : connection === 'reconnecting' ? 'RECONNECTING' : connection === 'connecting' ? 'CONNECTING' : 'OFFLINE'}</span></div><nav className="room-header-actions" aria-label="Room controls"><button className="square-button" type="button" aria-label="How to play" onClick={() => setRulesOpen(true)}><CircleHelp size={18} /></button><button className="square-button" type="button" aria-label="Audio settings" onClick={() => setSettingsOpen(true)}><Settings2 size={18} /></button><button className="square-button leave-button" type="button" aria-label="Leave room" onClick={() => setLeaveOpen(true)}><DoorOpen size={18} /></button></nav></header>
    {!connected && <div className="room-alert" role="status"><WifiOff size={16} /><span>{connection === 'offline' ? 'Your room connection is offline. Reload to reconnect, or leave the room to return to setup.' : connection === 'reconnecting' ? 'Finding your way back to the table. Your seat is saved; actions will resume when you reconnect.' : 'Connecting to the room. You can read the table while we catch up.'}</span></div>}
    {room.suspended && <div className="room-alert" role="status"><Info size={16} /><span>The table is paused. Your place and the current game are saved.</span></div>}
    {error && !privateOpen && !leaveOpen && <div className="room-alert is-error" role="alert"><Info size={16} /><span>{error}</span></div>}
    {audio.error && !settingsOpen && <div className="room-alert audio-alert" role="status"><Headphones size={16} /><span>{audio.error}</span><button type="button" onClick={() => setSettingsOpen(true)}>Audio settings <ArrowRight size={13} /></button></div>}
    {lobby ? <RoomLobby snapshot={snapshot} pending={pending} connected={connected} onCommand={onCommand} localRoom={localRoom} /> : <>
      <div className="sr-only" role="status" aria-live="polite">{room.round === 0 ? 'Opening' : `Round ${room.round}`}. {room.phase === 'discussion' && room.round === 0 ? 'Opening talk' : PHASE_LABEL[room.phase]}.</div>
      {(room.budget.mode === 'text' || (room.voice.enabled && !room.voice.available)) && <div className="room-alert" role="status"><MessageCircle size={16} /><span>This table is continuing in text mode.</span></div>}
      <RoundRibbon room={room} clock={clock} />
      <main className="match-layout" id="room-main" tabIndex={-1}><div className="match-table-column">{room.phase === 'game-over' && <MatchResults snapshot={snapshot} onCommand={onCommand} pending={pending || !connected} />}
        <section className={`cinema-table player-count-${room.playerCount} ${room.phase === 'game-over' ? 'results-table' : ''}`} aria-label="Players at the Mafia table"><div className="felt-table" aria-hidden="true" /><div className="table-roster" role={canSelect ? 'group' : undefined} aria-label={canSelect ? 'Choose your target' : undefined}>{room.seats.map((seat, index) => <div className={`table-seat-position position-${index}`} key={seat.id}><SeatCard seat={seat} selfId={self.seatId} hostId={room.hostId} speaking={room.phase === 'night' ? Boolean(self.capabilities.mafiaChat && (self.mafiaSpeakingIds?.includes(seat.id) || (self.mafiaFloor?.status === 'speaking' && self.mafiaFloor.speakerId === seat.id && !(self.mafiaSpeakingIds?.length)))) : room.humanSpeakingIds.includes(seat.id) || (room.floor.status === 'speaking' && room.floor.speakerId === seat.id && room.humanSpeakingIds.length === 0)} selected={selectedTarget === seat.id && self.legalTargetIds.includes(seat.id)} selectable={canSelect && self.legalTargetIds.includes(seat.id)} onSelect={(seatId) => setSelection({ phaseId: room.phaseId, seatId })} votes={['verdict', 'game-over'].includes(room.phase) ? votes[seat.id] : undefined} investigation={investigationsBySeat.get(seat.id)} /></div>)}<SpeakerSpotlight room={room} self={self} /></div></section>
        {showPrivateBanner && <section className={`private-result-banner ${noticeTone}`} aria-label="Private night result" role="status"><span className="private-result-icon" aria-hidden="true">{self.role === 'sheriff' ? <Eye size={18} /> : <LockKeyhole size={18} />}</span><div className="private-result-copy"><span className="tiny-label">FOR YOUR EYES ONLY</span><p>{self.privateNotice}</p></div><div className="private-result-actions"><button type="button" className="quiet-button private-result-notes" onClick={() => setPrivateOpen(true)}>Notes</button><button type="button" className="square-button private-result-dismiss" aria-label="Hide private night result" onClick={() => setDismissedNoticeKey(noticeKey)}><X size={16} /></button></div></section>}
        {room.phase !== 'game-over' && <ActionDock snapshot={snapshot} selectedTarget={selectedTarget} pending={pending} connected={connected} onCommand={onCommand} onReveal={() => setPrivateOpen(true)} audioProps={props} />}
        <VoteLedger room={room} />
        <footer className="match-footer"><button type="button" className="private-role-button" onClick={() => setPrivateOpen(true)}><LockKeyhole size={14} /> Your secret <Eye size={14} />{self.investigations.length > 0 && <span className="private-notes-badge">{self.investigations.length} {self.investigations.length === 1 ? 'note' : 'notes'}</span>}{self.capabilities.mafiaChat && <span className="private-chat-available">Private chat</span>}</button><span>{room.seats.filter((seat) => seat.alive).length} alive <i /> {room.seats.length} stories</span><button type="button" className="record-open-button" onClick={() => setRecordOpen(true)}><BookOpen size={15} /> Town record<span>{room.transcript.length}</span></button></footer>
      </div><aside className="desktop-record"><TownRecord key={room.gameId} events={room.transcript} /></aside></main>
    </>}
    <PrivateRole open={privateOpen} onClose={() => setPrivateOpen(false)} snapshot={snapshot} onCommand={onCommand} pending={pending || !connected} error={error} />
    <AudioSettings {...props} waitingForMatch={lobby && room.voice.enabled && room.voice.available && room.budget.mode === 'enhanced'} open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    <Rules open={rulesOpen} onClose={() => setRulesOpen(false)} />
    <Dialog open={recordOpen} onClose={() => setRecordOpen(false)} title="Town record" className="record-dialog"><TownRecord key={room.gameId} events={room.transcript} showHeading={false} /></Dialog>
    <Dialog open={leaveOpen} onClose={() => setLeaveOpen(false)} title="Leave this room?" className="leave-dialog"><p className="dialog-intro">{localRoom ? 'You’ll return to game setup.' : !hasOtherHumans ? 'No other human players are at the table, so leaving will close this room.' : lobby ? 'You can use the invite to join again.' : 'The game will continue for the other players.'}</p>{error && <p className="form-error" role="alert">{error}</p>}<div className="dialog-actions"><button type="button" className="button button-subtle" onClick={() => setLeaveOpen(false)}>Stay in room</button><button type="button" className="button button-coral" disabled={pending} onClick={() => void Promise.resolve(onLeave()).catch(() => undefined)}>Leave room</button></div></Dialog>
  </div>
}

