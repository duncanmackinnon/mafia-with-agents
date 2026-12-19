// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RoomSnapshot } from '../shared/rooms'
import { RoomExperience, type RoomExperienceProps } from './RoomExperience'
import { decodeCreature, encodeCreature } from '../shared/creatures'
import { initialCreature, rememberCreature } from './CreatureCustomizer'

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })

function fixture(phase: RoomSnapshot['room']['phase'] = 'discussion'): RoomSnapshot {
  return {
    room: {
      id: 'room-test', code: 'ALIBI7', gameId: 'game-test', revision: 3, phaseId: `phase-${phase}`, phase,
      round: 1, playerCount: 6, hostId: 'alice', deadline: Date.now() + 90_000, serverTime: Date.now(),
      seats: [
        { id: 'alice', name: 'Alice', avatarId: 'mara', color: '#aabbcc', isHuman: true, alive: true, connected: true, ready: true, controller: 'human' },
        { id: 'bob', name: 'Bob', avatarId: 'theo', color: '#bbccaa', isHuman: true, alive: true, connected: true, ready: true, controller: 'human' },
        { id: 'agent', name: 'Mara', avatarId: 'june', color: '#ccaabb', isHuman: false, alive: true, connected: true, ready: true, controller: 'agent' },
      ], transcript: [], floor: { status: 'idle' }, humanSpeakingIds: [], votes: [], voteSubmissionCount: 0,
      suspended: false, voice: { enabled: true, available: true }, budget: { capUsd: 5, spentUsd: 0, reservedUsd: 0, mode: 'enhanced' },
    },
    self: {
      seatId: 'alice', role: 'sheriff', teammates: [], investigations: [], legalTargetIds: ['bob', 'agent'],
      submitted: false, roleAcknowledged: true, mafiaMessages: [],
      capabilities: { ready: true, start: false, acknowledge: false, speak: phase === 'discussion', vote: phase === 'vote', night: phase === 'night', mafiaChat: false, rematch: false },
    },
  }
}

function props(snapshot: RoomSnapshot | null = fixture()): RoomExperienceProps {
  return {
    snapshot, connection: 'connected', pending: false, error: '',
    audio: { available: true, connected: true, connecting: false, micEnabled: false, playbackEnabled: true, pushToTalk: false, error: '', microphones: [], selectedMicrophoneId: '' },
    onCreate: vi.fn(), onJoin: vi.fn(), onCommand: vi.fn(), onLeave: vi.fn(), onConnectAudio: vi.fn(),
    onMicrophoneToggle: vi.fn(), onPlaybackChange: vi.fn(), onPushToTalkChange: vi.fn(), onPushToTalk: vi.fn(), onMicrophoneChange: vi.fn(),
  }
}

describe('Mafia room experience', () => {
  it('remembers an unchanged legacy avatar as the same creature on the next welcome screen', () => {
    rememberCreature('mara')
    expect(initialCreature()).toBe(encodeCreature(decodeCreature('mara')))
    expect(localStorage.getItem('mafia-creature-v1')).toMatch(/^cr1-/)
  })
  it('customizes a creature, remembers it, and sends its appearance when creating a room', () => {
    localStorage.setItem('mafia-creature-v1', 'cr1-000000')
    const input = props(null)
    render(<RoomExperience {...input} />)
    fireEvent.click(screen.getByRole('button', { name: /Customize your creature/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Axolotl' }))
    fireEvent.click(screen.getByRole('button', { name: 'Lagoon color' }))
    fireEvent.click(screen.getByRole('button', { name: 'Starry' }))
    fireEvent.click(screen.getByRole('button', { name: 'Headphones' }))
    fireEvent.change(screen.getByLabelText('What should we call you?'), { target: { value: 'Jo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create my room' }))
    const avatarId = encodeCreature({ species: 4, color: 3, eyes: 3, accessory: 1, variant: 0 })
    expect(input.onCreate).toHaveBeenCalledWith(expect.objectContaining({ avatarId }))
    expect(localStorage.getItem('mafia-creature-v1')).toBe(avatarId)
    cleanup()
    render(<RoomExperience {...props(null)} />)
    expect(screen.getByText('Lagoon Axolotl')).toBeTruthy()
  })

  it('randomizes cosmetic features without requiring a name or room', () => {
    localStorage.setItem('mafia-creature-v1', 'cr1-000000')
    vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => { (array as Uint32Array).fill(17); return array })
    render(<RoomExperience {...props(null)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Randomize creature' }))
    const result = localStorage.getItem('mafia-creature-v1')!
    expect(result).not.toBe('cr1-000000')
    expect(decodeCreature(result).species).toBe(5)
  })

  it('keeps lobby changes private until Save and preserves the editor on rejection', async () => {
    const state = fixture('lobby')
    const input = props(state)
    input.onCommand = vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(undefined)
    render(<RoomExperience {...input} />)
    fireEvent.click(screen.getByRole('button', { name: 'Customize my creature' }))
    fireEvent.click(screen.getByRole('button', { name: 'Rabbit' }))
    expect(input.onCommand).not.toHaveBeenCalled()
    expect(localStorage.getItem('mafia-creature-v1')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save my creature' }))
    await screen.findByText('Your creature could not be saved. Please try again.')
    expect(screen.getByRole('dialog', { name: 'Your creature, your character.' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save my creature' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Your creature, your character.' })).toBeNull())
    const expected = encodeCreature({ ...decodeCreature('mara'), species: 5 })
    expect(input.onCommand).toHaveBeenCalledWith({ type: 'avatar', payload: { avatarId: expected } })
    expect(localStorage.getItem('mafia-creature-v1')).toBe(expected)
  })

  it('cancels lobby avatar changes and hides customization once the match starts', () => {
    const input = props(fixture('lobby'))
    const { rerender } = render(<RoomExperience {...input} />)
    fireEvent.click(screen.getByRole('button', { name: 'Customize my creature' }))
    fireEvent.click(screen.getByRole('button', { name: 'Rabbit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(input.onCommand).not.toHaveBeenCalled()
    expect(localStorage.getItem('mafia-creature-v1')).toBeNull()
    rerender(<RoomExperience {...input} snapshot={fixture('discussion')} />)
    expect(screen.queryByRole('button', { name: 'Customize my creature' })).toBeNull()
  })

  it('starts the next phase clock at its actual duration between timer ticks', () => {
    const first = fixture('discussion')
    first.room.serverTime = 100_000
    first.room.deadline = 190_000
    const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
    const input = props(first)
    const { rerender } = render(<RoomExperience {...input} />)
    expect(screen.getByRole('timer').getAttribute('aria-label')).toBe('1:30 remaining')
    now.mockReturnValue(100_450)
    const next = fixture('vote')
    next.room.serverTime = 100_450
    next.room.deadline = 130_450
    rerender(<RoomExperience {...input} snapshot={next} />)
    expect(screen.getByRole('timer').getAttribute('aria-label')).toBe('0:30 remaining')
  })

  it('saves voice preference before a room exists and creates the requested table', () => {
    const input = props(null)
    input.audio.available = false
    render(<RoomExperience {...input} />)
    expect(screen.getByRole('button', { name: /6 seats 2 Mafia/ })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('What should we call you?'), { target: { value: 'Duncan' } })
    fireEvent.click(screen.getByRole('button', { name: /12 seats/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Create my room' }))
    expect(input.onCreate).toHaveBeenCalledWith({ name: 'Duncan', avatarId: expect.stringMatching(/^cr1-/), playerCount: 12, mode: 'online', voiceEnabled: true })
  })

  it('prefills an invitation and joins with a named seat', () => {
    const input = props(null)
    render(<RoomExperience {...input} inviteCode="ALIBI7" />)
    fireEvent.change(screen.getByLabelText('What should we call you?'), { target: { value: 'Jo' } })
    expect((screen.getByLabelText('Your room code') as HTMLInputElement).value).toBe('ALIBI7')
    fireEvent.click(screen.getByRole('button', { name: 'Take my seat' }))
    expect(input.onJoin).toHaveBeenCalledWith({ name: 'Jo', avatarId: expect.stringMatching(/^cr1-/), code: 'ALIBI7' })
  })

  it('lets an invited player switch to a twelve-seat solo practice without a room code or voice', () => {
    const input = props(null)
    render(<RoomExperience {...input} inviteCode="ALIBI7" />)
    fireEvent.click(screen.getByRole('button', { name: 'Practice' }))
    expect(screen.queryByLabelText('Your room code')).toBeNull()
    fireEvent.change(screen.getByLabelText('What should we call you?'), { target: { value: 'Jo' } })
    fireEvent.click(screen.getByRole('button', { name: /12 seats/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Start solo practice' }))
    expect(input.onCreate).toHaveBeenCalledWith(expect.objectContaining({ name: 'Jo', playerCount: 12, mode: 'practice', voiceEnabled: false }))
  })

  it('offers playback but no microphone controls when the browser runs the room', () => {
    render(<RoomExperience {...props()} localRoom />)
    expect(screen.getByRole('button', { name: 'Mute room audio' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Unmute microphone' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Audio settings' }))
    const settings = screen.getByRole('dialog', { name: 'Audio settings' })
    expect(within(settings).getByText('Computer voices')).toBeTruthy()
    expect(within(settings).queryByRole('checkbox', { name: /Push to talk/ })).toBeNull()
  })

  it('identifies only the viewer as you and reveals their role only in the private dialog', () => {
    render(<RoomExperience {...props()} />)
    expect(screen.getAllByText('YOU')).toHaveLength(1)
    expect(screen.queryByText('Sheriff')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Your secret/ }))
    const dialog = screen.getByRole('dialog', { name: 'For your eyes only' })
    expect(within(dialog).getByText('Sheriff')).toBeTruthy()
    expect(within(screen.getByRole('article', { name: 'Bob' })).queryByText('Sheriff')).toBeNull()
  })

  it('preserves the role card when role acknowledgement is rejected', async () => {
    const state = fixture('role-reveal')
    state.self.capabilities.acknowledge = true
    state.self.roleAcknowledged = false
    const input = props(state)
    input.onCommand = vi.fn().mockRejectedValue(new Error('Offline'))
    render(<RoomExperience {...input} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reveal my role' }))
    fireEvent.click(screen.getByRole('button', { name: 'I know my part' }))
    await waitFor(() => expect(input.onCommand).toHaveBeenCalledWith({ type: 'acknowledge' }))
    expect(screen.getByRole('dialog', { name: 'For your eyes only' })).toBeTruthy()
    expect(screen.getByText('Sheriff')).toBeTruthy()
  })

  it('shows overlapping human speakers while the interrupted bot loses its speaking highlight', () => {
    const state = fixture()
    state.room.humanSpeakingIds = ['alice', 'bob']
    state.room.floor = { speakerId: 'agent', status: 'speaking', caption: 'An unfinished thought' }
    render(<RoomExperience {...props(state)} />)
    expect(screen.getByRole('article', { name: 'Alice, you, speaking' })).toBeTruthy()
    expect(screen.getByRole('article', { name: 'Bob, speaking' })).toBeTruthy()
    expect(screen.getByRole('article', { name: 'Mara' })).toBeTruthy()
    expect(screen.queryByText('An unfinished thought')).toBeNull()
  })

  it('keeps simultaneous human live captions identified and separate from the town record', () => {
    const state = fixture()
    state.room.humanSpeakingIds = ['alice', 'bob']
    state.room.humanCaptions = [{ seatId: 'bob', text: 'I saw a different pattern.' }, { seatId: 'alice', text: 'Wait, listen to this part.' }]
    render(<RoomExperience {...props(state)} />)
    const captions = screen.getByRole('region', { name: 'Live human captions' })
    const alice = within(captions).getByRole('article', { name: 'Alice, live caption' })
    const bob = within(captions).getByRole('article', { name: 'Bob, live caption' })
    expect(within(alice).getByText('Wait, listen to this part.')).toBeTruthy()
    expect(within(bob).getByText('I saw a different pattern.')).toBeTruthy()
    expect(within(captions).getAllByText('Live caption')).toHaveLength(2)
    expect(within(screen.getByRole('region', { name: 'Town record' })).queryByText('Wait, listen to this part.')).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Town record' })).queryByText('I saw a different pattern.')).toBeNull()
  })

  it('hides stale human live captions after discussion ends', () => {
    const state = fixture('night')
    state.room.humanSpeakingIds = ['alice', 'bob']
    state.room.humanCaptions = [{ seatId: 'alice', text: 'A late fragment from the day.' }]
    render(<RoomExperience {...props(state)} />)
    expect(screen.queryByRole('region', { name: 'Live human captions' })).toBeNull()
    expect(screen.queryByText('A late fragment from the day.')).toBeNull()
  })

  it('selects locally and submits a vote only after explicit confirmation', () => {
    const input = props(fixture('vote'))
    render(<RoomExperience {...input} />)
    fireEvent.click(screen.getByRole('button', { name: 'Select Bob' }))
    expect(input.onCommand).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Vote for Bob' }))
    expect(input.onCommand).toHaveBeenCalledWith({ type: 'vote', payload: { targetId: 'bob' } })
    expect(screen.queryByText('Vote sealed')).toBeNull()
  })

  it('does not expose submission counts during private night actions', () => {
    const state = fixture('night')
    state.room.voteSubmissionCount = 3
    state.self.submitted = true
    render(<RoomExperience {...props(state)} />)
    expect(screen.getByText('Night action sealed')).toBeTruthy()
    expect(screen.queryByText(/3 votes sealed/i)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Select Bob' })).toBeNull()
  })

  it('unlocks local playback without sending a game command or starting another audio session', () => {
    const input = props()
    input.audio.playbackEnabled = false
    render(<RoomExperience {...input} />)
    fireEvent.click(screen.getByRole('button', { name: 'Enable room audio' }))
    expect(input.onPlaybackChange).toHaveBeenCalledWith(true)
    expect(input.onConnectAudio).not.toHaveBeenCalled()
    expect(input.onCommand).not.toHaveBeenCalled()
  })

  it('distinguishes audio recovery from a still-connected game room', () => {
    const input = props()
    input.audio.connecting = true
    render(<RoomExperience {...input} />)
    expect(screen.getByText('Reconnecting audio…')).toBeTruthy()
    expect(screen.getByText('CONNECTED')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Unmute microphone' })).toBeNull()
  })

  it('releases a held push-to-talk intent when audio reconnect hides its control', () => {
    const input = props()
    input.audio.pushToTalk = true
    const { rerender } = render(<RoomExperience {...input} />)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Hold to talk' }), { key: ' ' })
    expect(input.onPushToTalk).toHaveBeenLastCalledWith(true)
    rerender(<RoomExperience {...input} audio={{ ...input.audio, connecting: true }} />)
    expect(input.onPushToTalk).toHaveBeenLastCalledWith(false)
    expect(screen.queryByRole('button', { name: 'Hold to talk' })).toBeNull()
  })

  it('keeps earlier statements accessible instead of truncating the evidence trail', () => {
    const state = fixture()
    state.room.transcript = Array.from({ length: 25 }, (_, index) => ({
      id: `entry-${index}`, sequence: index, round: 1, phase: 'discussion', speaker: 'Bob', speakerId: 'bob',
      text: `Statement number ${index + 1}.`, kind: 'speech', createdAt: Date.now() + index,
    }))
    render(<RoomExperience {...props(state)} />)
    expect(screen.getByText('Statement number 1.')).toBeTruthy()
    expect(screen.getByText('Statement number 24.')).toBeTruthy()
  })

  it('preserves a statement when the server rejects it', async () => {
    const input = props()
    input.onCommand = vi.fn().mockRejectedValue(new Error('Connection lost'))
    render(<RoomExperience {...input} />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Your statement to the table' }), { target: { value: 'Bob changed his story.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send statement' }))
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Your statement to the table' }) as HTMLInputElement).disabled).toBe(false))
    expect((screen.getByRole('textbox', { name: 'Your statement to the table' }) as HTMLInputElement).value).toBe('Bob changed his story.')
  })

  it('retains the table but disables target actions while reconnecting', () => {
    const input = props(fixture('vote'))
    render(<RoomExperience {...input} connection="reconnecting" />)
    expect(screen.getByRole('article', { name: 'Bob' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Select Bob' })).toBeNull()
    expect((screen.getByRole('button', { name: 'Select a player' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/Your seat is saved/)).toBeTruthy()
  })

  it('displays Sheriff investigation results in a private banner and directly on the investigated seat card', () => {
    const night = fixture('night')
    night.self.submitted = true
    night.self.nightTargetId = 'bob'
    const { rerender } = render(<RoomExperience {...props(night)} />)
    expect(screen.getByText('Investigating Bob. Your result will appear at daybreak.')).toBeTruthy()

    const dawn = fixture('dawn')
    dawn.self.privateNotice = 'Investigation result: Bob is Mafia.'
    dawn.self.investigations = [{ targetId: 'bob', result: 'mafia' }]
    rerender(<RoomExperience {...props(dawn)} />)
    expect(screen.getByRole('status', { name: 'Private night result' }).textContent).toContain('Investigation result: Bob is Mafia.')
    expect(within(screen.getByRole('article', { name: 'Bob' })).getByText('Mafia')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Your secret/ }).textContent).toContain('1 note')
    expect(screen.queryByText('Sheriff')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Hide private night result' }))
    expect(screen.queryByRole('status', { name: 'Private night result' })).toBeNull()
    expect(within(screen.getByRole('article', { name: 'Bob' })).getByText('Mafia')).toBeTruthy()
  })

  it('lets a Doctor select themselves at night and reminds them of consecutive-night restrictions', () => {
    const night1 = fixture('night')
    night1.self.role = 'doctor'
    night1.self.legalTargetIds = ['alice', 'bob', 'agent']
    const input = props(night1)
    const { rerender } = render(<RoomExperience {...input} />)
    fireEvent.click(screen.getByRole('button', { name: 'Select Alice, yourself' }))
    expect(screen.getByText('Selected: Alice (yourself)')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm my choice' }))
    expect(input.onCommand).toHaveBeenCalledWith({ type: 'night', payload: { targetId: 'alice' } })

    const night2 = fixture('night')
    night2.room.phaseId = 'phase-night-2'
    night2.room.round = 2
    night2.self.role = 'doctor'
    night2.self.lastProtectedId = 'alice'
    night2.self.legalTargetIds = ['bob', 'agent']
    rerender(<RoomExperience {...props(night2)} />)
    expect(screen.queryByRole('button', { name: 'Select Alice, yourself' })).toBeNull()
    expect(screen.getByText(/cannot protect yourself two nights in a row/i)).toBeTruthy()
  })

  it('tells the last human that leaving closes the room, and other humans that the game continues', () => {
    const multi = fixture('discussion')
    const { rerender } = render(<RoomExperience {...props(multi)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }))
    expect(within(screen.getByRole('dialog', { name: 'Leave this room?' })).getByText('The game will continue for the other players.')).toBeTruthy()

    const solo = fixture('discussion')
    solo.room.seats[1].controller = 'proxy'
    rerender(<RoomExperience {...props(solo)} />)
    expect(within(screen.getByRole('dialog', { name: 'Leave this room?' })).getByText(/leaving will close this room/i)).toBeTruthy()
  })

  it('presents opening talk before Night 1 with a majority ready count and Begin Night 1 control for every living player', () => {
    const opening = fixture('discussion')
    opening.room.round = 0
    opening.room.voteCallIds = ['agent-1']
    opening.room.voteCallQuorum = 4
    const hostInput = props(opening)
    const { rerender } = render(<RoomExperience {...hostInput} />)
    expect(screen.getByText('OPENING')).toBeTruthy()
    expect(screen.getByText('Opening talk')).toBeTruthy()
    expect(screen.getByText('Before Night 1')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Talk before Night 1' })).toBeTruthy()
    expect(screen.getByText(/1 of 4 ready for Night 1/i)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Call the vote' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Begin Night 1' }))
    expect(hostInput.onCommand).toHaveBeenCalledWith({ type: 'advance' })

    const guestOpening = structuredClone(opening)
    guestOpening.self.seatId = 'bob'
    guestOpening.room.voteCallIds = ['agent-1', 'bob']
    rerender(<RoomExperience {...props(guestOpening)} />)
    expect(screen.getByText(/2 of 4 ready for Night 1/i)).toBeTruthy()
    const readyBtn = screen.getByRole('button', { name: 'Ready for Night 1' })
    expect((readyBtn as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows private Mafia night audio controls, live captions, and speaker badges only to living Mafia during night', () => {
    const mafiaNight = fixture('night')
    mafiaNight.self.role = 'mafia'
    mafiaNight.self.teammates = [{ id: 'bob', name: 'Bob' }]
    mafiaNight.self.capabilities.mafiaChat = true
    mafiaNight.self.mafiaSpeakingIds = ['bob']
    mafiaNight.self.mafiaCaptions = [{ seatId: 'bob', text: 'Let us target Mara tonight.' }]
    mafiaNight.self.mafiaMessages = [{
      id: 'm-1', sequence: 1, round: 1, phase: 'night', speakerId: 'bob', speaker: 'Bob',
      text: 'Quiet night.', kind: 'speech', createdAt: Date.now(),
    }]
    const mafiaProps = props(mafiaNight)
    mafiaProps.audio.channel = 'mafia'
    mafiaProps.audio.micEnabled = true

    const { rerender } = render(<RoomExperience {...mafiaProps} />)
    expect(screen.getByText('Private · Mafia only')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mute Mafia microphone' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Live Mafia captions' }).textContent).toContain('Let us target Mara tonight.')
    expect(screen.getByText('Quiet night.')).toBeTruthy()

    const townNight = fixture('night')
    townNight.self.role = 'villager'
    townNight.self.capabilities.mafiaChat = false
    rerender(<RoomExperience {...props(townNight)} />)
    expect(screen.queryByText('Private · Mafia only')).toBeNull()
    expect(screen.queryByRole('button', { name: /Mafia microphone/i })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Live Mafia captions' })).toBeNull()
  })

  it('does not flash the previous quote in the spotlight while new audio has started without captions yet', () => {
    const mafiaNight = fixture('night')
    mafiaNight.self.role = 'mafia'
    mafiaNight.self.teammates = [{ id: 'agent', name: 'Mara' }]
    mafiaNight.self.capabilities.mafiaChat = true
    mafiaNight.self.mafiaMessages = [{
      id: 'm-1', sequence: 1, round: 1, phase: 'night', speakerId: 'alice', speaker: 'Alice',
      text: 'Previous mafia line.', kind: 'speech', createdAt: Date.now(),
    }]
    mafiaNight.self.mafiaFloor = { status: 'speaking', speakerId: 'agent', utteranceId: 'u-1' }

    const { container, rerender } = render(<RoomExperience {...props(mafiaNight)} />)
    const spotlight = container.querySelector('.table-spotlight')!
    expect(within(spotlight as HTMLElement).queryByText(/Previous mafia line/)).toBeNull()

    // Once Day 1 begins, Opening Talk (round 0) speech does not appear as Day 1's spotlight quote.
    const day1 = fixture('discussion')
    day1.room.round = 1
    day1.room.transcript = [{
      id: 'p-0', sequence: 1, round: 0, phase: 'discussion', speakerId: 'agent', speaker: 'Mara',
      text: 'Opening talk line.', kind: 'speech', createdAt: Date.now(),
    }]
    rerender(<RoomExperience {...props(day1)} />)
    const daySpotlight = container.querySelector('.table-spotlight')!
    expect(within(daySpotlight as HTMLElement).queryByText(/Opening talk line/)).toBeNull()
  })

  it('shows majority Call the vote quorum progress to every living human during Day discussion and disables after calling', () => {
    const day1 = fixture('discussion')
    day1.room.round = 1
    day1.self.seatId = 'bob' // non-host living human
    day1.room.voteCallIds = ['agent-1', 'agent-2']
    day1.room.voteCallQuorum = 4
    const input = props(day1)
    const { rerender } = render(<RoomExperience {...input} />)
    expect(screen.getByText(/2 of 4 ready to vote/i)).toBeTruthy()
    const btn = screen.getByRole('button', { name: 'Call the vote' })
    expect((btn as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(btn)
    expect(input.onCommand).toHaveBeenCalledWith({ type: 'advance' })

    const afterCall = structuredClone(day1)
    afterCall.room.voteCallIds = ['agent-1', 'agent-2', 'bob']
    rerender(<RoomExperience {...props(afterCall)} />)
    expect(screen.getByText(/3 of 4 ready to vote/i)).toBeTruthy()
    const calledBtn = screen.getByRole('button', { name: 'Vote called' })
    expect((calledBtn as HTMLButtonElement).disabled).toBe(true)
  })
})
