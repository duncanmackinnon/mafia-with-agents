import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowRight, AudioLines, BookOpen, Check, CheckCheck, ChevronDown,
  CircleHelp, Crown, DoorOpen, Eye, Fingerprint, Headphones, Heart, Info, LockKeyhole,
  MessageCircle, Mic, MicOff, Moon, MoonStar, Plus, Radio, RotateCcw, Send, Settings2,
  Shield, Skull, Sparkles, Sun, Users, Volume2, VolumeX, Wifi, WifiOff, X,
} from 'lucide-react'
import type {
  AudioUiState, ConnectionState, CreateRoomInput, JoinRoomInput, PublicEvent, PublicSeat,
  RoomAction, RoomPhase, RoomSnapshot, RoomView, SelfView,
} from '../shared/rooms'
import type { Role } from '../domain/types'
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
  lobby: 'The gathering', 'role-reveal': 'Your secret', night: 'Night falls', dawn: 'Daybreak',
  discussion: 'Make your case', vote: 'The town votes', verdict: 'The verdict', 'game-over': 'The final reveal',
}
const ROLE_COPY: Record<Role, { name: string; title: string; description: string; objective: string }> = {
  mafia: { name: 'Mafia', title: 'An excellent liar.', description: 'Blend in by day. Work with your partners by night to choose a target.', objective: 'Win when the Mafia controls the vote.' },
  sheriff: { name: 'Sheriff', title: 'A nose for trouble.', description: 'Investigate one person each night. Your findings are yours to share—or keep close.', objective: 'Help the town find every Mafia member.' },
  doctor: { name: 'Doctor', title: 'Someone’s lucky charm.', description: 'Protect one person each night. A well-timed choice can save them from the Mafia.', objective: 'Keep the town alive and uncover the Mafia.' },
  villager: { name: 'Villager', title: 'Trust your instincts.', description: 'Listen closely, catch contradictions, and make your vote count. Your voice is your power.', objective: 'Vote out every Mafia member.' },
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
  return <Dialog open={open} onClose={onClose} title="A little trust. A lot of trouble." className="rules-dialog">
    <p className="dialog-intro">Somewhere in this town, the Mafia is hiding in plain sight. Humans and agents can draw any role.</p>
    <div className="rules-cycle"><div><Moon size={23} /><strong>By night</strong><p>Hidden roles make their private choices.</p></div><span>→</span><div><MessageCircle size={23} /><strong>By day</strong><p>Talk, listen, accuse. Everyone has a story.</p></div><span>→</span><div><Fingerprint size={23} /><strong>Then vote</strong><p>The town chooses someone to eliminate.</p></div></div>
    <div className="rules-roles">{(Object.keys(ROLE_COPY) as Role[]).map((role) => <article key={role} className={`role-detail role-${role}`}><RoleIcon role={role} size={22} /><div><h3>{ROLE_COPY[role].name}</h3><p>{ROLE_COPY[role].description}</p></div></article>)}</div>
    <p className="gentle-note"><Info size={16} /> The town wins by finding every Mafia member. The Mafia wins when it controls the vote.</p>
    <button type="button" className="button button-coral button-wide" onClick={onClose}>I like my odds <ArrowRight size={17} /></button>
  </Dialog>
}

function Welcome({ audio, pending, error, inviteCode, onCreate, onJoin }: Pick<RoomExperienceProps, 'audio' | 'pending' | 'error' | 'inviteCode' | 'onCreate' | 'onJoin'>) {
  const [form, setForm] = useState<'create' | 'join'>(inviteCode ? 'join' : 'create')
  const [name, setName] = useState('')
  const [avatarId, setAvatarId] = useState(initialCreature)
  const [code, setCode] = useState(inviteCode ?? '')
  const [count, setCount] = useState<6 | 12>(6)
  const [voice, setVoice] = useState(true)
  const [rulesOpen, setRulesOpen] = useState(false)
  useEffect(() => { rememberCreature(avatarId) }, [avatarId])
  useEffect(() => { if (inviteCode) { setCode(inviteCode); setForm('join') } }, [inviteCode])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (pending || !name.trim()) return
    const request = form === 'join' ? onJoin({ name: name.trim(), avatarId, code: code.trim().toUpperCase() }) : onCreate({ name: name.trim(), avatarId, playerCount: count, mode: 'online', voiceEnabled: voice })
    void Promise.resolve(request).catch(() => undefined)
  }
  return <div className="welcome-shell">
    <a className="skip-link" href="#join-table">Skip to game setup</a>
    <header className="welcome-header"><Brand /><span className="brand-caption">A social deduction game</span><button className="quiet-button" type="button" onClick={() => setRulesOpen(true)}><CircleHelp size={17} /> How to play</button></header>
    <main className="welcome-main">
      <section className="welcome-story" aria-labelledby="welcome-title">
        <span className="edition-label"><span /> GOOD COMPANY. QUESTIONABLE MOTIVES.</span>
        <h1 id="welcome-title">Keep your friends<br />close.<br /><em>Your alibis closer.</em></h1>
        <p className="welcome-lede">A room full of friends. A cast of cunning agents.<br className="desktop-break" /> And absolutely no one you should trust.</p>
        <div className="welcome-cast" aria-label="Meet your suspicious company">
          <div className="cast-speech speech-one">“A little too quiet, aren’t you?”</div>
          <div className="cast-card cast-one"><CharacterPortrait seed="mara" /><span>Mara <small>THE SHARP ONE</small></span><i><AudioLines size={15} /></i></div>
          <div className="cast-card cast-two"><CharacterPortrait seed="theo" /><span>Theo <small>TAKING MENTAL NOTES</small></span></div>
          <div className="cast-card cast-three"><CharacterPortrait seed="rook" /><span>Rook <small>DEFINITELY HAS A PLAN</small></span></div>
          <div className="cast-speech speech-two">Trust is a dangerous little thing.</div>
          <span className="cast-orbit orbit-one" aria-hidden="true" /><span className="cast-orbit orbit-two" aria-hidden="true" />
        </div>
        <div className="welcome-features"><span><Users size={17} /> Friends + AI rivals</span><span><AudioLines size={17} /> Real voices. Real suspicion.</span><span><LockKeyhole size={17} /> Your room. Your secrets.</span></div>
      </section>
      <section className="join-card" id="join-table" aria-label="Start or join a Mafia game">
        <div className="join-card-top"><span className="tiny-label">YOUR CHAIR IS WAITING</span><span className="little-star" aria-hidden="true">✦</span></div>
        <h2>Let the games<br /><em>begin.</em></h2>
        <div className="form-tabs" role="group" aria-label="Room action"><button type="button" aria-pressed={form === 'create'} className={form === 'create' ? 'is-active' : ''} onClick={() => setForm('create')}><Plus size={16} /> Create a room</button><button type="button" aria-pressed={form === 'join'} className={form === 'join' ? 'is-active' : ''} onClick={() => setForm('join')}><DoorOpen size={16} /> Join a room</button></div>
        <form onSubmit={submit}>
          <label className="input-label" htmlFor="table-name">What should we call you?</label>
          <input id="table-name" className="cinema-input" value={name} onChange={(event) => setName(event.target.value)} maxLength={28} placeholder="Your name at the table" autoComplete="nickname" required />
          <CreatureCustomizer value={avatarId} onChange={setAvatarId} />
          {form === 'create' ? <>
            <fieldset className="table-size-field"><legend>How big is tonight’s table?</legend><div className="table-size-options">{([6, 12] as const).map((size) => <button key={size} type="button" onClick={() => setCount(size)} aria-pressed={count === size} className={count === size ? 'is-selected' : ''}><Users size={20} /><strong>{size} seats</strong><small>{size === 6 ? 'An intimate little mystery' : 'A whole lot of suspects'}</small>{count === size && <Check size={14} className="choice-check" />}</button>)}</div></fieldset>
            <label className="voice-choice"><span className="voice-choice-icon"><Headphones size={21} /></span><span><strong>Let the room talk</strong><small>Live voice when available. Text is always included.</small></span><input type="checkbox" checked={voice} onChange={(event) => setVoice(event.target.checked)} /><span className="switch-visual" aria-hidden="true" /></label>
          </> : <div className="room-code-field"><label className="input-label" htmlFor="invite-code">Your room code</label><input id="invite-code" className="cinema-input code-input" value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} maxLength={12} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="e.g. MAFIA7" required /><p>Your host has the code. The alibi is up to you.</p></div>}
          {error && <p className="form-error" role="alert"><Info size={16} />{error}</p>}
          <button className="button button-coral button-wide start-game-button" type="submit" disabled={pending || !name.trim() || (form === 'join' && !code.trim())}>{pending ? 'Pulling up your chair…' : form === 'create' ? 'Create my room' : 'Take my seat'}<ArrowRight size={18} /></button>
          <p className="join-footnote"><LockKeyhole size={12} /> Private room · No account needed · Agents fill the empty seats</p>
        </form>
        <div className="practice-link"><span>Just you tonight?</span><button type="button" disabled={pending || !name.trim()} onClick={() => { void Promise.resolve(onCreate({ name: name.trim(), avatarId, playerCount: count, mode: 'practice', voiceEnabled: false })).catch(() => undefined) }}>Play a solo practice <ArrowRight size={13} /></button></div>
      </section>
    </main>
    <footer className="welcome-footer"><span>EVERYONE HAS A STORY.</span><p>Some are just better at making theirs up.</p><span>EST. AFTER DARK <Moon size={12} /></span></footer>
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

function SeatCard({ seat, selfId, hostId, speaking = false, selected = false, selectable = false, onSelect, lobby = false, votes }: { seat: PublicSeat; selfId: string; hostId: string; speaking?: boolean; selected?: boolean; selectable?: boolean; onSelect?: (id: string) => void; lobby?: boolean; votes?: number }) {
  const content = <>
    <div className="seat-art"><CharacterPortrait seed={seat.avatarId || seat.id} human={seat.isHuman} /><span className="seat-number-badge">{seat.isHuman ? <Users size={12} /> : <Sparkles size={12} />}{seat.isHuman ? 'HUMAN' : 'AGENT'}</span>{!seat.alive && <span className="eliminated-art"><Skull size={29} /></span>}{speaking && <span className="seat-speaking-label"><AudioLines size={12} /> Speaking</span>}{selected && <span className="seat-selected-check"><Check size={17} strokeWidth={3} /></span>}</div>
    <div className="seat-details"><div className="seat-name"><strong>{seat.name}</strong>{seat.id === hostId && <Crown size={13} aria-label="Host" />}{seat.id === selfId && <span className="you-label">YOU</span>}</div><div className="seat-status">
      {lobby ? seat.isHuman ? <span className={seat.ready ? 'status-ready' : ''}>{seat.ready ? <CheckCheck size={12} /> : <span className="status-dot" />}{seat.ready ? 'Ready to play' : seat.connected ? 'Getting comfortable' : 'Reconnecting'}</span> : <span><Sparkles size={11} /> Ready for trouble</span>
        : seat.revealedRole ? <span className={`revealed-role role-${seat.revealedRole}`}><RoleIcon role={seat.revealedRole} size={11} />{ROLE_COPY[seat.revealedRole].name}</span>
          : !seat.alive ? <span>Eliminated</span> : !seat.connected && seat.isHuman ? <span><WifiOff size={11} />{seat.controller === 'proxy' ? 'Agent holding their seat' : 'Reconnecting'}</span> : <span>{seat.id === selfId ? 'Your seat at the table' : seat.isHuman ? 'A familiar face' : 'A mind of their own'}</span>}
      {typeof votes === 'number' && votes > 0 && <span className="seat-vote-count">{votes} {votes === 1 ? 'vote' : 'votes'}</span>}
    </div></div>
  </>
  const className = `cinema-seat ${speaking ? 'is-speaking' : ''} ${selected ? 'is-selected' : ''} ${!seat.alive ? 'is-eliminated' : ''} ${seat.id === selfId ? 'is-self' : ''} ${lobby ? 'is-lobby-seat' : ''}`
  return selectable ? <button type="button" className={`${className} is-selectable`} onClick={() => onSelect?.(seat.id)} aria-pressed={selected} aria-label={`Select ${seat.name}${seat.id === selfId ? ', yourself' : ''}`}>{content}</button> : <article className={className} aria-label={`${seat.name}${seat.id === selfId ? ', you' : ''}${speaking ? ', speaking' : ''}`}>{content}</article>
}

function RoomLobby({ snapshot, pending, connected, onCommand, audio, onConnectAudio }: { snapshot: RoomSnapshot; pending: boolean; connected: boolean; onCommand: UiCallback<RoomAction>; audio: AudioUiState; onConnectAudio: () => void | Promise<void> }) {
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
  return <main className="lobby-main" id="room-main">
    <div className="lobby-intro"><div><span className="edition-label"><span /> THE NIGHT IS YOUNG</span><h1>Your kind of<br /><em>suspicious company.</em></h1><p>Invite your friends. The agents will bring their own alibis.</p></div><div className="lobby-invite-card"><span><LockKeyhole size={14} /> YOUR PRIVATE TABLE</span><CopyInvite code={room.code} includeLink /><p>Send the invite. Save the accusations for later.</p></div></div>
    <section className="lobby-roster" aria-labelledby="lobby-cast-title"><div className="section-heading"><div><h2 id="lobby-cast-title">Tonight’s cast</h2><span className="count-pill">{room.playerCount} SEATS</span></div><p><Users size={14} /> {humans.length} {humans.length === 1 ? 'human' : 'humans'} <span>+</span> <Sparkles size={14} /> {agentCount} agents</p></div><div className="lobby-customize"><button type="button" className="quiet-button" disabled={!connected || pending} onClick={() => { setAvatarDraft(me?.avatarId ?? initialCreature()); setAvatarError('') }}><Settings2 size={15} /> Customize my creature</button></div><div className={`lobby-seat-grid seats-${room.playerCount}`}>{room.seats.map((seat) => <SeatCard key={seat.id} seat={seat} selfId={self.seatId} hostId={room.hostId} lobby />)}{Array.from({ length: Math.max(0, room.playerCount - room.seats.length) }, (_, i) => <div className="empty-seat" key={`empty-${i}`}><span><Plus size={25} /></span><strong>A seat for a friend</strong><small>An agent will fill in at the start</small></div>)}</div></section>
    <section className="lobby-bottom"><div className="lobby-audio-card"><span className="lobby-audio-symbol"><Headphones size={27} /></span><div><h3>{room.voice.enabled && room.voice.available && room.budget.mode === 'enhanced' ? audio.connected ? 'You’re in the conversation.' : 'Good alibis deserve a voice.' : 'A quiet kind of chaos.'}</h3><p>{room.voice.enabled && room.voice.available && room.budget.mode === 'enhanced' ? 'Live voices open when the match starts. Text is always included.' : 'This table is playing with text. Every word still counts.'}</p></div>{room.gameId && room.voice.enabled && audio.available && !audio.connected && <button type="button" className="button button-subtle" disabled={audio.connecting} onClick={() => void Promise.resolve(onConnectAudio()).catch(() => undefined)}>{audio.connecting ? 'Connecting…' : 'Join room audio'} <Headphones size={15} /></button>}{audio.connected && <span className="audio-ready-label"><Check size={15} /> Audio connected</span>}</div>
      <div className="lobby-ready-card"><div><span className="tiny-label">ALL GOOD ON YOUR SIDE?</span><h3>{readyCount} of {humans.length} humans ready</h3><p>{self.seatId === room.hostId ? self.capabilities.start ? 'Your cast is ready. Shall we deal?' : 'Everyone needs to get comfortable first.' : 'The host will start once everyone is ready.'}</p></div><div className="ready-actions"><button type="button" className={`button ${me?.ready ? 'button-ready' : 'button-cream'}`} disabled={pending || !connected || !self.capabilities.ready} onClick={() => void Promise.resolve(onCommand({ type: 'ready', payload: { ready: !me?.ready } })).catch(() => undefined)}><Check size={17} />{me?.ready ? 'I’m ready ✓' : 'I’m ready'}</button>{self.seatId === room.hostId && <button type="button" className="button button-coral" disabled={pending || !connected || !self.capabilities.start} onClick={() => void Promise.resolve(onCommand({ type: 'start' })).catch(() => undefined)}>Deal the cards <ArrowRight size={17} /></button>}</div></div>
    </section>
    <Dialog open={avatarDraft !== null} onClose={() => { if (!savingAvatar) setAvatarDraft(null) }} title="Your creature, your character." className="creature-dialog">
      {avatarDraft !== null && <fieldset disabled={savingAvatar}><CreatureCustomizer value={avatarDraft} onChange={setAvatarDraft} expanded /></fieldset>}
      {avatarError && <p className="form-error" role="alert">{avatarError}</p>}
      <div className="dialog-actions"><button type="button" className="button button-subtle" disabled={savingAvatar} onClick={() => setAvatarDraft(null)}>Cancel</button><button type="button" className="button button-coral" disabled={savingAvatar || pending || !connected} onClick={() => void saveAvatar()}>{savingAvatar ? 'Saving…' : 'Save my creature'}<Check size={16} /></button></div>
    </Dialog>
    <p className="lobby-fine-print"><Shield size={14} /> Roles are drawn in secret. Your friends can be allies—or the reason you lose.</p>
  </main>
}

function RoundRibbon({ room, clock }: { room: RoomView; clock: ReturnType<typeof useClock> }) {
  const steps: { phase: RoomPhase; label: string; icon: ReactNode }[] = [{ phase: 'night', label: 'Night', icon: <Moon size={15} /> }, { phase: 'dawn', label: 'Daybreak', icon: <Sun size={15} /> }, { phase: 'discussion', label: 'Discussion', icon: <MessageCircle size={15} /> }, { phase: 'vote', label: 'Vote', icon: <Fingerprint size={15} /> }, { phase: 'verdict', label: 'Verdict', icon: <Shield size={15} /> }]
  const current = steps.findIndex((step) => step.phase === room.phase)
  return <div className="round-ribbon"><div className="round-number"><span>ROUND</span><strong>{String(Math.max(1, room.round)).padStart(2, '0')}</strong></div><ol aria-label="Round progress">{steps.map((step, index) => <li key={step.phase} className={step.phase === room.phase ? 'is-current' : current > index ? 'is-past' : ''} aria-current={step.phase === room.phase ? 'step' : undefined}>{current > index ? <Check size={15} /> : step.icon}<span>{step.label}</span></li>)}</ol><div className={`phase-timer ${clock.seconds !== null && clock.seconds <= 20 ? 'is-urgent' : ''}`} role="timer" aria-live="off" aria-label={clock.text ? `${clock.text} remaining` : 'Waiting for the next phase'}><span>{clock.text ? 'TIME LEFT' : room.phase === 'role-reveal' ? 'GET ACQUAINTED' : 'AT THE TABLE'}</span><strong>{clock.text ?? `${room.seats.filter((seat) => seat.alive).length} alive`}</strong></div></div>
}

function SpeakerSpotlight({ room }: { room: RoomView }) {
  const activeHumans = room.seats.filter((seat) => seat.isHuman && seat.alive && room.humanSpeakingIds.includes(seat.id))
  const humanCaptions = room.seats.flatMap((seat) => {
    const caption = seat.isHuman && seat.alive ? room.humanCaptions?.find((item) => item.seatId === seat.id && item.text.trim()) : undefined
    return caption ? [{ seat, text: caption.text }] : []
  })
  const bot = room.seats.find((seat) => seat.id === room.floor.speakerId)
  const lastSpeech = room.transcript.filter((event) => event.kind === 'speech').at(-1)
  const current = room.floor.status === 'speaking' && activeHumans.length === 0 && humanCaptions.length === 0
  if (room.phase !== 'discussion') return <div className={`table-spotlight phase-spotlight spotlight-${room.phase}`}><div className="spotlight-symbol">{room.phase === 'night' ? <Moon size={36} strokeWidth={1.3} /> : room.phase === 'vote' ? <Fingerprint size={36} strokeWidth={1.3} /> : room.phase === 'game-over' ? <Sparkles size={36} strokeWidth={1.3} /> : room.phase === 'dawn' ? <Sun size={36} strokeWidth={1.3} /> : <LockKeyhole size={34} strokeWidth={1.3} />}</div><span className="tiny-label">{room.phase === 'role-reveal' ? 'FOR YOUR EYES ONLY' : `DAY ${Math.max(1, room.round)}`}</span><h2>{PHASE_LABEL[room.phase]}<span>.</span></h2><p>{room.phase === 'night' ? 'The town closes its eyes.' : room.phase === 'vote' ? 'Instinct is good. Evidence is better.' : room.phase === 'role-reveal' ? 'Everyone has a part to play.' : room.phase === 'game-over' ? 'The secrets are out.' : room.phase === 'dawn' ? 'Every empty chair tells a story.' : 'The table has made its choice.'}</p><span className="table-signature">mafia.</span></div>
  return <div className={`table-spotlight discussion-spotlight ${current ? 'has-speaker' : ''} ${humanCaptions.length ? 'has-human-captions' : ''}`}>
    <div className="live-label"><span className={activeHumans.length || current ? 'is-live' : ''} />{activeHumans.length ? 'THE ROOM IS TALKING' : humanCaptions.length ? 'LIVE CAPTIONS' : current ? 'AT THE MICROPHONE' : room.floor.status === 'preparing' ? 'A THOUGHT IS FORMING' : 'THE FLOOR IS OPEN'}</div>
    <div className="spotlight-speakers">{activeHumans.length ? activeHumans.map((seat) => <span className="human-speaker-chip" key={seat.id}><AudioLines size={14} />{seat.name}</span>) : <h2>{humanCaptions.length ? 'The room, in words' : current ? bot?.name ?? 'The table' : room.floor.status === 'preparing' ? bot?.name ?? 'Someone' : 'Make your case'}{!current && room.floor.status !== 'preparing' && <span>.</span>}</h2>}</div>
    {humanCaptions.length ? <section className="human-live-captions" aria-label="Live human captions" aria-live="polite" aria-relevant="additions text" tabIndex={0}>
      {humanCaptions.map(({ seat, text }) => <article className="human-live-caption" key={seat.id} aria-label={`${seat.name}, live caption`}><div className="human-caption-byline"><strong>{seat.name}</strong><span>Live caption</span></div><p>{text}</p></article>)}
    </section> : <div className="spotlight-quote">{activeHumans.length ? <p className="spotlight-idle">Listening to the room. Live voices can overlap.</p> : room.floor.caption && (current || room.floor.status === 'interrupted') ? <><p>“{room.floor.caption}”</p><span className="caption-status">{room.floor.status === 'interrupted' ? 'Interrupted' : 'Live caption'}</span></> : room.floor.status === 'preparing' ? <p className="spotlight-idle">Considering what the room just said…</p> : lastSpeech ? <><p>“{lastSpeech.text}”</p><span className="caption-status">{lastSpeech.speaker} · Last heard{lastSpeech.interrupted ? ' · Interrupted' : ''}</span></> : <p className="spotlight-idle">An accusation. An alibi.<br />A very convincing lie. We’re listening.</p>}</div>}
    <div className={`voice-wave ${activeHumans.length || current ? 'is-active' : ''}`} aria-hidden="true">{Array.from({ length: 13 }, (_, index) => <i key={index} style={{ height: `${[5, 9, 14, 21, 11, 27, 18, 30, 13, 22, 15, 8, 4][index]}px` }} />)}</div>
  </div>
}

function TownRecord({ events, onClose }: { events: PublicEvent[]; onClose?: () => void }) {
  const [filter, setFilter] = useState<'all' | 'events'>('all')
  const [unread, setUnread] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const latestId = events.at(-1)?.id
  useEffect(() => {
    const el = scrollRef.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
    else if (latestId) setUnread((value) => value + 1)
  }, [latestId])
  const visible = filter === 'all' ? events : events.filter((event) => event.kind === 'system')
  return <section className="town-record" aria-label="Town record"><div className="record-header"><div><BookOpen size={18} /><h2>Town record</h2></div>{onClose ? <button type="button" className="square-button" onClick={onClose} aria-label="Close town record"><X size={18} /></button> : <span className="record-count">{events.length}</span>}</div><div className="record-tabs" role="group" aria-label="Record filter"><button type="button" aria-pressed={filter === 'all'} className={filter === 'all' ? 'is-active' : ''} onClick={() => setFilter('all')}>Everything</button><button type="button" aria-pressed={filter === 'events'} className={filter === 'events' ? 'is-active' : ''} onClick={() => setFilter('events')}>Key events</button></div><div className="record-scroll" ref={scrollRef} onScroll={() => { const el = scrollRef.current; if (el) { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; if (follow.current) setUnread(0) } }}>
    {!visible.length && <div className="record-empty"><MessageCircle size={30} strokeWidth={1.2} /><h3>A clean slate.<br />For now.</h3><p>Every statement and twist of fate will find its way here.</p></div>}
    {visible.map((event, index) => <div key={event.id}>{(index === 0 || visible[index - 1].round !== event.round) && <div className="record-round"><span />{event.round ? `DAY ${event.round}` : 'THE BEGINNING'}<span /></div>}<article className={`record-entry is-${event.kind}`}><div className="record-byline"><span className="record-speaker-dot" /><strong>{event.speaker}</strong>{event.kind === 'system' && <span className="event-label">EVENT</span>}</div><p>{event.text}</p>{event.interrupted && <small className="caption-status">Interrupted</small>}</article></div>)}
    </div>{unread > 0 && <button type="button" className="new-messages" onClick={() => { const el = scrollRef.current; if (el) el.scrollTop = el.scrollHeight; follow.current = true; setUnread(0) }}><ArrowDown size={13} />{unread} new {unread === 1 ? 'entry' : 'entries'}</button>}<div className="record-footer"><LockKeyhole size={12} /> Your private information stays out of this record.</div></section>
}

function TextComposer({ onSubmit, disabled, placeholder = 'Make your case to the table…', privateChannel = false }: { onSubmit: UiCallback<string>; disabled: boolean; placeholder?: string; privateChannel?: boolean }) {
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const submit = async (event: FormEvent) => { event.preventDefault(); if (!draft.trim() || disabled || sending) return; setSending(true); try { await onSubmit(draft.trim()); setDraft('') } catch { /* The shared controller presents the error; keep the draft. */ } finally { setSending(false) } }
  return <form className={`text-composer ${privateChannel ? 'is-private' : ''}`} onSubmit={(event) => void submit(event)}><label className="sr-only" htmlFor={privateChannel ? 'mafia-message' : 'public-message'}>{privateChannel ? 'Message your Mafia partners' : 'Your statement to the table'}</label><input id={privateChannel ? 'mafia-message' : 'public-message'} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={600} placeholder={placeholder} autoComplete="off" disabled={disabled || sending} /><button type="submit" disabled={disabled || sending || !draft.trim()} aria-label={privateChannel ? 'Send private message' : 'Send statement'}>{sending ? <span className="tiny-spinner" /> : <Send size={17} />}</button></form>
}

function AudioControls({ audio, micAllowed, onConnectAudio, onMicrophoneToggle, onPlaybackChange, onPushToTalk }: Pick<RoomExperienceProps, 'audio' | 'onConnectAudio' | 'onMicrophoneToggle' | 'onPlaybackChange' | 'onPushToTalk'> & { micAllowed: boolean }) {
  const release = () => { if (audio.pushToTalk) void Promise.resolve(onPushToTalk(false)).catch(() => undefined) }
  useEffect(() => { if (!audio.pushToTalk) return; window.addEventListener('blur', release); return () => { window.removeEventListener('blur', release); release() } }, [audio.pushToTalk])
  useEffect(() => { if (audio.pushToTalk && (!audio.connected || audio.connecting || !micAllowed)) release() }, [audio.pushToTalk, audio.connected, audio.connecting, micAllowed])
  if (!audio.available) return <span className="text-table-label"><MessageCircle size={15} /> Text table</span>
  if (audio.connected && audio.connecting) return <span className="text-table-label" role="status"><Wifi size={16} /> Reconnecting audio…</span>
  if (!audio.connected) return <button type="button" className="button button-subtle audio-join-button" disabled={audio.connecting} onClick={() => void Promise.resolve(onConnectAudio()).catch(() => undefined)}><Headphones size={17} />{audio.connecting ? 'Connecting audio…' : 'Join room audio'}</button>
  return <div className="audio-control-row">{audio.pushToTalk ? <button type="button" className={`microphone-button ${audio.micEnabled ? 'is-on' : ''}`} disabled={!micAllowed} onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); void Promise.resolve(onPushToTalk(true)).catch(() => undefined) }} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onKeyDown={(event) => { if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) { event.preventDefault(); void Promise.resolve(onPushToTalk(true)).catch(() => undefined) } }} onKeyUp={(event) => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); release() } }} onBlur={release}><Mic size={19} />{micAllowed ? 'Hold to talk' : 'Mic paused'}</button> : <button type="button" className={`microphone-button ${audio.micEnabled && micAllowed ? 'is-on' : ''}`} disabled={!micAllowed} onClick={() => void Promise.resolve(onMicrophoneToggle()).catch(() => undefined)} aria-label={!micAllowed ? 'Microphone paused for this phase' : audio.micEnabled ? 'Mute microphone' : 'Unmute microphone'} aria-pressed={audio.micEnabled && micAllowed}>{audio.micEnabled && micAllowed ? <Mic size={19} /> : <MicOff size={19} />}<span>{!micAllowed ? 'Mic paused' : audio.micEnabled ? 'Mic is on' : 'Mic is off'}</span></button>}<button type="button" className={`square-button playback-button ${!audio.playbackEnabled ? 'needs-unlock' : ''}`} aria-label={audio.playbackEnabled ? 'Mute room audio' : 'Enable room audio'} onClick={() => void Promise.resolve(onPlaybackChange(!audio.playbackEnabled)).catch(() => undefined)}>{audio.playbackEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}</button>{!audio.playbackEnabled && <span className="audio-unlock-hint">Enable room audio</span>}</div>
}

function ActionDock({ snapshot, selectedTarget, pending, connected, onCommand, onReveal, audioProps }: { snapshot: RoomSnapshot; selectedTarget: string; pending: boolean; connected: boolean; onCommand: UiCallback<RoomAction>; onReveal: () => void; audioProps: Pick<RoomExperienceProps, 'audio' | 'onConnectAudio' | 'onMicrophoneToggle' | 'onPlaybackChange' | 'onPushToTalk'> }) {
  const { room, self } = snapshot
  const me = room.seats.find((seat) => seat.id === self.seatId)
  const target = room.seats.find((seat) => seat.id === selectedTarget)
  const blocked = pending || !connected || room.suspended
  const send = (command: RoomAction) => { void Promise.resolve(onCommand(command)).catch(() => undefined) }
  const soloHostCanCallVote = self.seatId === room.hostId && Boolean(me?.alive) && room.seats.filter((seat) => seat.isHuman && seat.alive).length <= 1
  if (room.phase === 'discussion') return <section className="action-dock discussion-dock" aria-label="Your discussion controls"><div className="dock-topline"><div><span className="tiny-label">{me?.alive ? 'SOMETHING TO GET OFF YOUR CHEST?' : 'YOU’RE WATCHING THE STORY UNFOLD'}</span><h2>{me?.alive ? 'The room is listening.' : 'A spectator with excellent hindsight.'}</h2></div><AudioControls {...audioProps} micAllowed={self.capabilities.speak && connected && !room.suspended} /></div>{self.capabilities.speak ? <TextComposer disabled={blocked} onSubmit={(text) => onCommand({ type: 'statement', payload: { text } })} /> : <p className="dock-note">{me?.alive ? 'The conversation will resume when the table is ready.' : 'Eliminated players can follow the conversation, but cannot speak or vote.'}</p>}<div className="discussion-dock-footer"><p className="dock-note">{room.voice.enabled && room.voice.available && room.budget.mode === 'enhanced' && me?.alive ? audioProps.audio.connected ? 'Voices play as characters speak; add your statement in text anytime.' : 'Join room audio to hear characters, or add your statement in text.' : 'Every statement becomes part of the town record.'}</p>{soloHostCanCallVote && <button type="button" className="button button-subtle call-vote-button" disabled={blocked} onClick={() => send({ type: 'advance' })}>Call the vote <ArrowRight size={14} /></button>}</div></section>
  let title = '', detail = '', icon: ReactNode = <MoonStar size={25} />, control: ReactNode = null
  if (room.phase === 'role-reveal') { title = self.roleAcknowledged ? 'Your secret is safe with you.' : 'A secret with your name on it.'; detail = self.roleAcknowledged ? 'Waiting for the rest of the table to meet their roles.' : 'Take a look at your role. The others have secrets of their own.'; icon = <LockKeyhole size={25} />; control = <button type="button" className="button button-coral" onClick={onReveal}><Eye size={17} />{self.roleAcknowledged ? 'See my role' : 'Reveal my role'}</button> }
  else if (room.phase === 'night') { const role = self.role; title = !me?.alive ? 'The town dreams on.' : self.submitted ? 'Your choice is sealed.' : role === 'mafia' ? 'Who won’t see the sunrise?' : role === 'sheriff' ? 'Follow your hunch.' : role === 'doctor' ? 'Someone could use a lucky break.' : 'Keep your cards close.'; detail = !me?.alive ? 'Watch the story unfold. The night ends for everyone together.' : self.submitted ? 'Your action is confirmed. Now we wait for daybreak.' : self.capabilities.night ? target ? `Your choice: ${target.name}. Confirm when you’re ready.` : 'Choose an eligible person at the table. This choice is private.' : 'You have no night action. Listen for the morning news.'; if (self.capabilities.night && !self.submitted) control = <button className="button button-coral" type="button" disabled={blocked || !target} onClick={() => target && send({ type: 'night', payload: { targetId: target.id } })}>{pending ? 'Sealing your choice…' : 'Confirm my choice'} <ArrowRight size={17} /></button>; else control = <span className="sealed-status">{self.submitted ? <CheckCheck size={18} /> : <Moon size={18} />}{self.submitted ? 'CONFIRMED · ONLY YOU' : 'THE NIGHT IS UNFOLDING'}</span> }
  else if (room.phase === 'vote') { title = !me?.alive ? 'The living have a decision to make.' : self.submitted ? 'Your vote is in.' : 'Put a name to that suspicion.'; detail = self.submitted ? 'All votes are revealed together. No peeking.' : target ? `Ready to vote for ${target.name}?` : 'Choose a living player, then commit your vote.'; icon = <Fingerprint size={26} />; control = self.capabilities.vote && !self.submitted ? <button type="button" className="button button-coral" disabled={blocked || !target} onClick={() => target && send({ type: 'vote', payload: { targetId: target.id } })}>{pending ? 'Sending vote…' : target ? `Vote for ${target.name}` : 'Choose a suspect'} <ArrowRight size={17} /></button> : <span className="sealed-status"><CheckCheck size={18} />{room.voteSubmissionCount} VOTES SEALED</span> }
  else if (room.phase === 'dawn') { const event = room.transcript.filter((item) => item.kind === 'system' && item.phase === 'dawn').at(-1); title = 'Morning has a story to tell.'; detail = event?.text ?? 'The town is learning what happened overnight.'; icon = <Sun size={25} />; control = <span className="sealed-status">DISCUSSION OPENS SHORTLY</span> }
  else { const event = room.transcript.filter((item) => item.kind === 'system' && item.phase === 'verdict').at(-1); title = 'The table has spoken.'; detail = event?.text ?? 'The votes are counted. Every choice leaves a trace.'; icon = <Shield size={25} />; control = <span className="sealed-status">THE STORY CONTINUES</span> }
  return <section className="action-dock phase-action-dock" aria-label="Your game action"><span className="dock-symbol">{icon}</span><div className="dock-copy"><span className="tiny-label">{PHASE_LABEL[room.phase].toUpperCase()}</span><h2>{title}</h2><p>{detail}</p></div>{control}</section>
}

function PrivateRole({ open, onClose, snapshot, onCommand, pending }: { open: boolean; onClose: () => void; snapshot: RoomSnapshot; onCommand: UiCallback<RoomAction>; pending: boolean }) {
  const { self, room } = snapshot
  const role = self.role
  return <Dialog open={open} onClose={onClose} title="For your eyes only" className={`private-dialog ${role ? `private-role-${role}` : ''}`}>
    {role ? <><div className="private-role-card"><span className="private-eyebrow"><LockKeyhole size={12} /> YOUR SECRET IDENTITY</span><span className="private-role-crest"><RoleIcon role={role} size={43} /></span><span className="private-role-name">{ROLE_COPY[role].name}</span><h3>{ROLE_COPY[role].title}</h3><p>{ROLE_COPY[role].description}</p><div className="role-objective"><span>YOUR AIM</span><strong>{ROLE_COPY[role].objective}</strong></div><span className="role-card-corner" aria-hidden="true">✦</span></div>
    {self.teammates.length > 0 && <section className="private-section"><h3><Users size={16} /> Your partners in crime</h3><div className="partner-list">{self.teammates.map((partner) => <span key={partner.id}>{partner.name}</span>)}</div></section>}
    {self.privateNotice && <p className="private-information"><LockKeyhole size={15} />{self.privateNotice}</p>}
    {self.investigations.length > 0 && <section className="private-section"><h3><Eye size={16} /> Your investigation notes</h3>{self.investigations.map((result) => <div className="investigation-result" key={result.targetId}><span>{room.seats.find((seat) => seat.id === result.targetId)?.name ?? 'A player'}</span><strong>{result.result === 'mafia' ? 'Mafia' : 'Not Mafia'}</strong></div>)}</section>}
    {self.capabilities.mafiaChat && <section className="private-section"><h3><LockKeyhole size={16} /> A word between partners</h3><p className="private-chat-caption">Only your Mafia teammates can read this.</p><div className="mafia-message-list">{self.mafiaMessages.map((event) => <article key={event.id}><strong>{event.speaker}</strong><p>{event.text}</p></article>)}</div><TextComposer privateChannel disabled={pending} placeholder="Keep it between us…" onSubmit={(text) => onCommand({ type: 'mafia-chat', payload: { text } })} /></section>}
    {self.capabilities.acknowledge && !self.roleAcknowledged ? <button className="button button-coral button-wide" type="button" disabled={pending} onClick={() => { void Promise.resolve(onCommand({ type: 'acknowledge' })).then(onClose).catch(() => undefined) }}>I know my part <Check size={17} /></button> : <button type="button" className="button button-cream button-wide" onClick={onClose}>Keep my secret <LockKeyhole size={16} /></button>}</> : <p className="dialog-intro">Your role will be dealt when the game begins.</p>}
  </Dialog>
}

function AudioSettings({ open, onClose, audio, waitingForMatch = false, onMicrophoneChange, onPushToTalkChange, onPlaybackChange, onConnectAudio }: Pick<RoomExperienceProps, 'audio' | 'onMicrophoneChange' | 'onPushToTalkChange' | 'onPlaybackChange' | 'onConnectAudio'> & { open: boolean; onClose: () => void; waitingForMatch?: boolean }) {
  return <Dialog open={open} onClose={onClose} title="Make yourself comfortable" className="audio-settings-dialog"><p className="dialog-intro">Your sound, your way. These settings only affect your seat.</p><div className="settings-group"><span className="input-label">Room audio</span><div className="settings-status"><Headphones size={23} /><div><strong>{audio.connecting ? 'Connecting…' : audio.connected ? 'Connected to the room' : waitingForMatch ? 'Voice opens with the match' : 'You’re listening through text'}</strong><p>{waitingForMatch ? 'Choose how you want to speak. You can join audio after the cards are dealt.' : audio.available ? 'Live voices and the town record work together.' : 'Voice is unavailable for this table. Text play is ready.'}</p></div></div>{audio.available && !audio.connected && <button className="button button-cream" type="button" disabled={audio.connecting} onClick={() => void Promise.resolve(onConnectAudio()).catch(() => undefined)}>Join room audio <Headphones size={16} /></button>}{audio.connected && <button type="button" className="button button-subtle" onClick={() => void Promise.resolve(onPlaybackChange(!audio.playbackEnabled)).catch(() => undefined)}>{audio.playbackEnabled ? <VolumeX size={16} /> : <Volume2 size={16} />}{audio.playbackEnabled ? 'Mute room audio on this device' : 'Enable audio on this device'}</button>}</div><div className="settings-group"><label className="input-label" htmlFor="microphone-device">Your microphone</label><select className="cinema-input dark-input" id="microphone-device" value={audio.selectedMicrophoneId} onChange={(event) => void Promise.resolve(onMicrophoneChange(event.target.value)).catch(() => undefined)}><option value="">System default</option>{audio.microphones.filter((mic) => mic.deviceId).map((mic, index) => <option key={mic.deviceId} value={mic.deviceId}>{mic.label || `Microphone ${index + 1}`}</option>)}</select><label className="settings-toggle"><div><strong>Push to talk</strong><span>Hold the talk button instead of leaving your mic open.</span></div><input type="checkbox" checked={audio.pushToTalk} onChange={(event) => void Promise.resolve(onPushToTalkChange(event.target.checked)).catch(() => undefined)} /></label></div>{audio.error && <p className="form-error" role="alert"><Info size={16} />{audio.error}</p>}<p className="gentle-note"><LockKeyhole size={15} /> Microphones pause during private night actions and after elimination.</p></Dialog>
}

function VoteLedger({ room }: { room: RoomView }) {
  if (!room.votes.length || !['verdict', 'game-over'].includes(room.phase)) return null
  return <details className="vote-ledger-panel"><summary><Fingerprint size={16} /><span>Follow the votes</span><small>{room.votes.length} cast</small><ChevronDown size={16} /></summary><div>{room.votes.map((vote) => <p key={vote.voterId}><strong>{room.seats.find((seat) => seat.id === vote.voterId)?.name ?? 'A player'}</strong><ArrowRight size={13} /><span>{room.seats.find((seat) => seat.id === vote.targetId)?.name ?? 'A player'}</span></p>)}</div></details>
}

function MatchResults({ snapshot, onCommand, pending }: { snapshot: RoomSnapshot; onCommand: UiCallback<RoomAction>; pending: boolean }) {
  const { room, self } = snapshot
  const won = self.role ? (self.role === 'mafia') === (room.winner === 'mafia') : false
  return <section className={`match-results ${room.winner === 'mafia' ? 'mafia-wins' : 'town-wins'}`}><div className="result-sparkles" aria-hidden="true">✦ <span>✧</span> ✦</div><span className="edition-label">{won ? 'YOU PLAYED YOUR PART BEAUTIFULLY' : 'EVERY ALIBI HAS ITS LIMITS'}</span><h1>{room.winner === 'mafia' ? <>The Mafia<br /><em>owns the night.</em></> : <>The town<br /><em>lives to gossip.</em></>}</h1><p>{room.winner === 'mafia' ? 'Some secrets were just too well kept.' : 'Turns out the truth has a way of getting out.'} Every role is now revealed.</p>{self.capabilities.rematch ? <button className="button button-coral" type="button" disabled={pending} onClick={() => void Promise.resolve(onCommand({ type: 'rematch' })).catch(() => undefined)}><RotateCcw size={17} /> One more round?</button> : <span className="results-waiting">Your host can gather the table for a rematch.</span>}</section>
}

export function RoomExperience(props: RoomExperienceProps) {
  const { snapshot, connection, pending, error, audio, onCommand, onLeave } = props
  const [selectedTarget, setSelectedTarget] = useState('')
  const [privateOpen, setPrivateOpen] = useState(false)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [recordOpen, setRecordOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const clock = useClock(snapshot?.room ?? null)
  useEffect(() => { setSelectedTarget('') }, [snapshot?.room.phaseId])
  useEffect(() => { setPrivateOpen(false); setRecordOpen(false); setLeaveOpen(false) }, [snapshot?.room.gameId])
  useEffect(() => { if (snapshot?.room.code && typeof window.scrollTo === 'function') window.scrollTo({ top: 0, behavior: 'auto' }) }, [snapshot?.room.code, snapshot?.room.phaseId])
  if (!snapshot) return <Welcome {...props} />
  const { room, self } = snapshot
  const connected = connection === 'connected'
  const lobby = room.phase === 'lobby'
  const canSelect = !pending && connected && !room.suspended && !self.submitted && ((room.phase === 'night' && self.capabilities.night) || (room.phase === 'vote' && self.capabilities.vote))
  const votes = room.votes.reduce<Record<string, number>>((counts, vote) => ({ ...counts, [vote.targetId]: (counts[vote.targetId] ?? 0) + 1 }), {})
  return <div className={`room-experience phase-${room.phase} ${lobby ? 'is-lobby' : 'is-playing'}`}>
    <a className="skip-link" href="#room-main">Skip to the table</a>
    <header className="room-header"><Brand small /><span className="header-divider" /><CopyInvite code={room.code} /><div className={`connection-pill connection-${connection}`} role="status">{connected ? <span className="status-dot" /> : <WifiOff size={13} />}<span>{connected ? 'AT THE TABLE' : connection === 'reconnecting' ? 'RECONNECTING' : connection === 'connecting' ? 'CONNECTING' : 'OFFLINE'}</span></div><nav className="room-header-actions" aria-label="Room controls"><button className="square-button" type="button" aria-label="How to play" onClick={() => setRulesOpen(true)}><CircleHelp size={18} /></button><button className="square-button" type="button" aria-label="Audio settings" onClick={() => setSettingsOpen(true)}><Settings2 size={18} /></button><button className="square-button leave-button" type="button" aria-label="Leave room" onClick={() => setLeaveOpen(true)}><DoorOpen size={18} /></button></nav></header>
    {!connected && <div className="room-alert" role="status"><WifiOff size={16} /><span>{connection === 'offline' ? 'Your room connection is offline. Reload to reconnect, or leave the room to return to setup.' : connection === 'reconnecting' ? 'Finding your way back to the table. Your seat is saved; actions will resume when you reconnect.' : 'Connecting to the room. You can read the table while we catch up.'}</span></div>}
    {room.suspended && <div className="room-alert" role="status"><Info size={16} /><span>The table is paused. Your place and the current game are saved.</span></div>}
    {error && <div className="room-alert is-error" role="alert"><Info size={16} /><span>{error}</span></div>}
    {audio.error && !settingsOpen && <div className="room-alert audio-alert" role="status"><Headphones size={16} /><span>{audio.error}</span><button type="button" onClick={() => setSettingsOpen(true)}>Audio settings <ArrowRight size={13} /></button></div>}
    {lobby ? <RoomLobby snapshot={snapshot} pending={pending} connected={connected} onCommand={onCommand} audio={audio} onConnectAudio={props.onConnectAudio} /> : <>
      <div className="sr-only" role="status" aria-live="polite">Round {Math.max(1, room.round)}. {PHASE_LABEL[room.phase]}.</div>
      {room.voice.enabled && (!room.voice.available || room.budget.mode === 'text') && <div className="room-alert" role="status"><MessageCircle size={16} /><span>This table is continuing with text. Your conversation and game choices stay in place.</span></div>}
      <RoundRibbon room={room} clock={clock} />
      <main className="match-layout" id="room-main"><div className="match-table-column">{room.phase === 'game-over' && <MatchResults snapshot={snapshot} onCommand={onCommand} pending={pending} />}
        <section className={`cinema-table player-count-${room.playerCount} ${room.phase === 'game-over' ? 'results-table' : ''}`} aria-label="Players at the Mafia table"><div className="felt-table" aria-hidden="true"><span>TRUST IS A DANGEROUS LITTLE THING</span></div><div className="table-roster" role={canSelect ? 'group' : undefined} aria-label={canSelect ? 'Choose your target' : undefined}>{room.seats.map((seat, index) => <div className={`table-seat-position position-${index}`} key={seat.id}><SeatCard seat={seat} selfId={self.seatId} hostId={room.hostId} speaking={room.humanSpeakingIds.includes(seat.id) || (room.floor.status === 'speaking' && room.floor.speakerId === seat.id && room.humanSpeakingIds.length === 0)} selected={selectedTarget === seat.id} selectable={canSelect && self.legalTargetIds.includes(seat.id)} onSelect={setSelectedTarget} votes={['verdict', 'game-over'].includes(room.phase) ? votes[seat.id] : undefined} /></div>)}<SpeakerSpotlight room={room} /></div></section>
        {room.phase !== 'game-over' && <ActionDock snapshot={snapshot} selectedTarget={selectedTarget} pending={pending} connected={connected} onCommand={onCommand} onReveal={() => setPrivateOpen(true)} audioProps={props} />}
        <VoteLedger room={room} />
        <footer className="match-footer"><button type="button" className="private-role-button" onClick={() => setPrivateOpen(true)}><LockKeyhole size={14} /> Your secret <Eye size={14} />{self.capabilities.mafiaChat && <span className="private-chat-available">Private chat</span>}</button><span>{room.seats.filter((seat) => seat.alive).length} alive <i /> {room.seats.length} stories</span><button type="button" className="record-open-button" onClick={() => setRecordOpen(true)}><BookOpen size={15} /> Town record<span>{room.transcript.length}</span></button></footer>
      </div><aside className="desktop-record"><TownRecord events={room.transcript} /></aside></main>
    </>}
    <PrivateRole open={privateOpen} onClose={() => setPrivateOpen(false)} snapshot={snapshot} onCommand={onCommand} pending={pending || !connected} />
    <AudioSettings {...props} waitingForMatch={lobby && room.voice.enabled && room.voice.available && room.budget.mode === 'enhanced'} open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    <Rules open={rulesOpen} onClose={() => setRulesOpen(false)} />
    <Dialog open={recordOpen} onClose={() => setRecordOpen(false)} title="The story so far" className="record-dialog"><TownRecord events={room.transcript} /></Dialog>
    <Dialog open={leaveOpen} onClose={() => setLeaveOpen(false)} title="Calling it a night?" className="leave-dialog"><p className="dialog-intro">{lobby ? 'You’ll leave this private room. You can use the invite to join again.' : 'The game will continue for the rest of the table.'}</p><div className="dialog-actions"><button type="button" className="button button-subtle" onClick={() => setLeaveOpen(false)}>Stay a little longer</button><button type="button" className="button button-coral" disabled={pending} onClick={() => void Promise.resolve(onLeave()).catch(() => undefined)}>Leave room <DoorOpen size={16} /></button></div></Dialog>
  </div>
}

