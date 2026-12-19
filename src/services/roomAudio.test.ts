// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RoomSnapshot } from '../shared/rooms'
import { useRoomAudio } from './roomAudio'

const livekit = vi.hoisted(() => {
  const events = {
    TrackSubscribed: 'trackSubscribed', TrackUnsubscribed: 'trackUnsubscribed',
    AudioPlaybackStatusChanged: 'audioPlaybackStatusChanged', Disconnected: 'disconnected',
    Reconnecting: 'reconnecting', Reconnected: 'reconnected', ActiveSpeakersChanged: 'activeSpeakersChanged',
    ParticipantPermissionsChanged: 'participantPermissionsChanged',
  }
  class Room {
    static instances: Room[] = []
    static configure: ((room: Room) => void) | undefined
    handlers = new Map<string, Set<(...args: unknown[]) => void>>()
    canPlaybackAudio = false
    microphoneEnabled = false
    localParticipant = {
      permissions: { canPublish: true },
      setMicrophoneEnabled: vi.fn(async (enabled: boolean) => { this.microphoneEnabled = enabled }),
    }
    connect = vi.fn(async (_url: string, _token: string) => undefined)
    disconnect = vi.fn(async () => { this.microphoneEnabled = false; this.emit(events.Disconnected) })
    startAudio = vi.fn(async () => { this.canPlaybackAudio = true })
    switchActiveDevice = vi.fn(async (_kind: string, _deviceId: string) => undefined)
    constructor(readonly options: unknown) { Room.instances.push(this); Room.configure?.(this) }
    on(name: string, listener: (...args: unknown[]) => void) {
      const handlers = this.handlers.get(name) ?? new Set()
      handlers.add(listener); this.handlers.set(name, handlers); return this
    }
    off(name: string, listener: (...args: unknown[]) => void) { this.handlers.get(name)?.delete(listener); return this }
    removeAllListeners() { this.handlers.clear(); return this }
    emit(name: string, ...args: unknown[]) { for (const listener of this.handlers.get(name) ?? []) listener(...args) }
  }
  return { Room, events }
})
const request = vi.hoisted(() => vi.fn())
vi.mock('livekit-client', () => ({ Room: livekit.Room, RoomEvent: livekit.events, Track: { Kind: { Audio: 'audio' } } }))
vi.mock('./roomClient', () => ({ roomRequest: request }))

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise })
  return { promise, resolve, reject }
}

function fixture(): RoomSnapshot {
  return {
    room: {
      id: 'room-a', code: 'TABLE7', gameId: 'game-a', revision: 1, phaseId: 'day-a', phase: 'discussion', round: 1,
      playerCount: 6, hostId: 'me', deadline: null, serverTime: 1,
      seats: [
        { id: 'me', name: 'Alice', avatarId: 'mara', color: '#abc', isHuman: true, alive: true, connected: true, ready: true, controller: 'human' },
        { id: 'other', name: 'Bob', avatarId: 'theo', color: '#bca', isHuman: true, alive: true, connected: true, ready: true, controller: 'human' },
        { id: 'bot', name: 'Mara', avatarId: 'mara', color: '#cab', isHuman: false, alive: true, connected: true, ready: true, controller: 'agent' },
      ],
      transcript: [], floor: { status: 'idle' }, humanSpeakingIds: [], votes: [], voteSubmissionCount: 0,
      suspended: false, voice: { enabled: true, available: true }, budget: { capUsd: 3, spentUsd: 0, reservedUsd: 0, mode: 'enhanced' },
    },
    self: {
      seatId: 'me', role: 'villager', teammates: [], investigations: [], legalTargetIds: [], submitted: false,
      roleAcknowledged: true, mafiaMessages: [], capabilities: { ready: false, start: false, acknowledge: false, speak: true, vote: false, night: false, mafiaChat: false, rematch: false },
    },
  }
}

function audioTrack() {
  const element = document.createElement('audio')
  return { kind: 'audio', element, attach: vi.fn(() => element), detach: vi.fn(() => [element]) }
}

const enumerateDevices = vi.fn()
beforeEach(() => {
  livekit.Room.instances = []; livekit.Room.configure = undefined
  request.mockReset().mockImplementation(async (_path: string, body?: { channel?: string }) => ({
    url: 'wss://voice.example.test',
    token: 'short-lived-token',
    channel: body?.channel === 'mafia' ? 'mafia' : 'public',
  }))
  enumerateDevices.mockReset().mockResolvedValue([{ kind: 'audioinput', deviceId: 'mic-1', label: 'Headset microphone' }])
  vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices } })
})
afterEach(async () => {
  cleanup()
  await Promise.resolve()
  document.querySelectorAll('[data-mafia-audio]').forEach((element) => element.remove())
  vi.unstubAllGlobals()
})

async function connected() {
  const snapshot = fixture()
  const hook = renderHook(({ state, roomConnected }) => useRoomAudio(state, roomConnected), { initialProps: { state: snapshot, roomConnected: true } })
  await waitFor(() => expect(hook.result.current.audio.available).toBe(true))
  await act(async () => { await hook.result.current.connect() })
  expect(hook.result.current.audio.connected).toBe(true)
  return { ...hook, snapshot, room: livekit.Room.instances.at(-1)! }
}

describe('shared room audio lifecycle', () => {
  it('leaves the microphone off when a push-to-talk release races a slow enable', async () => {
    const { result, room } = await connected()
    await act(async () => { await result.current.setPushToTalk(true) })
    const capture = deferred()
    room.localParticipant.setMicrophoneEnabled.mockClear().mockImplementationOnce(async (enabled) => {
      await capture.promise; room.microphoneEnabled = enabled
    })
    let press!: Promise<void>
    let release!: Promise<void>
    act(() => { press = result.current.setMicrophone(true) })
    await waitFor(() => expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true))
    act(() => { release = result.current.setMicrophone(false) })
    await act(async () => { capture.resolve(); await Promise.all([press, release]) })
    expect(room.microphoneEnabled).toBe(false)
    expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenLastCalledWith(false)
    expect(result.current.audio.micEnabled).toBe(false)
  })

  it('keeps listening available after microphone permission is denied', async () => {
    livekit.Room.configure = (room) => { room.localParticipant.setMicrophoneEnabled.mockRejectedValue(new DOMException('Permission denied', 'NotAllowedError')) }
    const { result, room } = await connected()
    expect(result.current.audio.playbackEnabled).toBe(true)
    expect(result.current.audio.micEnabled).toBe(false)
    expect(result.current.audio.error).toContain('still listen and type')
    expect(room.disconnect).not.toHaveBeenCalled()
  })

  it('keeps an established listening session when device enumeration is unavailable', async () => {
    enumerateDevices.mockRejectedValue(new Error('Device information is unavailable'))
    const { result, room } = await connected()
    expect(result.current.audio.connected).toBe(true)
    expect(result.current.audio.playbackEnabled).toBe(true)
    expect(result.current.audio.microphones).toEqual([])
    expect(room.disconnect).not.toHaveBeenCalled()
  })

  it('honors the server publishing permission and locks capture when the phase changes', async () => {
    livekit.Room.configure = (room) => { room.localParticipant.permissions.canPublish = false }
    const { result, room, rerender, snapshot } = await connected()
    expect(room.microphoneEnabled).toBe(false)
    await act(async () => { await result.current.setMicrophone(true) })
    expect(room.microphoneEnabled).toBe(false)
    await act(async () => {
      room.localParticipant.permissions.canPublish = true
      room.emit(livekit.events.ParticipantPermissionsChanged)
    })
    await waitFor(() => expect(room.microphoneEnabled).toBe(true))
    const night = structuredClone(snapshot)
    night.room.phase = 'night'; night.room.phaseId = 'night-a'; night.self.capabilities.speak = false
    rerender({ state: night, roomConnected: true })
    await waitFor(() => expect(room.microphoneEnabled).toBe(false))
    await act(async () => { await result.current.setMicrophone(true) })
    expect(result.current.audio.micEnabled).toBe(false)
  })

  it('stops transmitting during room transport loss while retaining the listening connection', async () => {
    const { result, room, rerender, snapshot } = await connected()
    expect(room.microphoneEnabled).toBe(true)
    rerender({ state: snapshot, roomConnected: false })
    await waitFor(() => expect(room.microphoneEnabled).toBe(false))
    expect(result.current.audio.micEnabled).toBe(false)
    expect(result.current.audio.connected).toBe(true)
  })

  it('requires a fresh push-to-talk press after a connection pause', async () => {
    const { result, room, rerender, snapshot } = await connected()
    await act(async () => { await result.current.setPushToTalk(true); await result.current.setMicrophone(true) })
    expect(room.microphoneEnabled).toBe(true)
    rerender({ state: snapshot, roomConnected: false })
    await waitFor(() => expect(room.microphoneEnabled).toBe(false))
    rerender({ state: snapshot, roomConnected: true })
    await act(async () => { await Promise.resolve() })
    expect(room.microphoneEnabled).toBe(false)
    expect(result.current.audio.micEnabled).toBe(false)
  })

  it('does not resurrect audio when authorization finishes after leaving', async () => {
    const authorization = deferred<{ url: string; token: string }>()
    request.mockReturnValueOnce(authorization.promise)
    const { result } = renderHook(() => useRoomAudio(fixture(), true))
    await waitFor(() => expect(result.current.audio.available).toBe(true))
    let joining!: Promise<void>
    act(() => { joining = result.current.connect() })
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    const room = livekit.Room.instances[0]
    await act(async () => { await result.current.disconnect() })
    await act(async () => { authorization.resolve({ url: 'wss://voice.example.test', token: 'expired-room-token' }); await joining })
    expect(room.connect).not.toHaveBeenCalled()
    expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled()
    expect(result.current.audio.connected).toBe(false)
    expect(document.querySelectorAll('[data-mafia-audio]')).toHaveLength(0)
  })

  it('preserves a new listening session while an old disconnect is still finishing', async () => {
    const { result, room: oldRoom } = await connected()
    const oldTrack = audioTrack()
    act(() => oldRoom.emit(livekit.events.TrackSubscribed, oldTrack, {}, { identity: 'other' }))
    const disconnect = deferred()
    oldRoom.disconnect.mockImplementationOnce(() => disconnect.promise)
    let leaving!: Promise<void>
    act(() => { leaving = result.current.disconnect() })
    await act(async () => { await result.current.connect() })
    const nextRoom = livekit.Room.instances.at(-1)!
    expect(nextRoom).not.toBe(oldRoom)
    const nextTrack = audioTrack()
    act(() => nextRoom.emit(livekit.events.TrackSubscribed, nextTrack, {}, { identity: 'other' }))
    await act(async () => { disconnect.resolve(); await leaving })
    expect(nextTrack.element.isConnected).toBe(true)
    expect(oldTrack.element.isConnected).toBe(false)
    expect(result.current.audio.connected).toBe(true)
  })

  it('ignores media and reconnect callbacks from a replaced room session', async () => {
    const { result, room: oldRoom } = await connected()
    await act(async () => { await result.current.disconnect(); await result.current.connect() })
    const staleTrack = audioTrack()
    act(() => {
      oldRoom.emit(livekit.events.TrackSubscribed, staleTrack, {}, { identity: 'other' })
      oldRoom.emit(livekit.events.Reconnecting)
    })
    expect(staleTrack.element.isConnected).toBe(false)
    expect(result.current.audio.connected).toBe(true)
    expect(result.current.audio.connecting).toBe(false)
  })

  it('keeps newly subscribed voices muted after the listener mutes playback', async () => {
    const { result, room } = await connected()
    await act(async () => { await result.current.setPlayback(false) })
    const other = audioTrack()
    const bot = audioTrack()
    act(() => {
      room.emit(livekit.events.TrackSubscribed, other, {}, { identity: 'other' })
      room.emit(livekit.events.TrackSubscribed, bot, {}, { identity: 'ai-game-a' })
    })
    expect(other.element.muted).toBe(true)
    expect(bot.element.muted).toBe(true)
    expect(result.current.audio.playbackEnabled).toBe(false)
  })

  it('does not treat browser playback permission as a request to undo the listener mute', async () => {
    const { result, room } = await connected()
    await act(async () => { await result.current.setPlayback(false) })
    act(() => room.emit(livekit.events.AudioPlaybackStatusChanged))
    expect(result.current.audio.playbackEnabled).toBe(false)
    const track = audioTrack()
    act(() => room.emit(livekit.events.TrackSubscribed, track, {}, { identity: 'other' }))
    expect(track.element.muted).toBe(true)
  })

  it('ignores an old playback unlock that completes after the room session was replaced', async () => {
    const { result, room: oldRoom } = await connected()
    await act(async () => { await result.current.setPlayback(false) })
    const unlock = deferred()
    oldRoom.startAudio.mockImplementationOnce(() => unlock.promise)
    let unlocking!: Promise<void>
    act(() => { unlocking = result.current.setPlayback(true) })
    await act(async () => { await result.current.disconnect(); await result.current.connect() })
    await act(async () => { await result.current.setPlayback(false) })
    const nextTrack = audioTrack()
    act(() => livekit.Room.instances.at(-1)!.emit(livekit.events.TrackSubscribed, nextTrack, {}, { identity: 'other' }))
    await act(async () => { unlock.resolve(); await unlocking })
    expect(nextTrack.element.muted).toBe(true)
    expect(result.current.audio.playbackEnabled).toBe(false)
  })

  it('keeps the bot audible through human speech and late speaker updates', async () => {
    const { room, rerender, snapshot, result } = await connected()
    const bot = audioTrack(), human = audioTrack()
    const next = structuredClone(snapshot)
    next.room.floor = { status: 'speaking', speakerId: 'bot', utteranceId: 'reply' }
    rerender({ state: next, roomConnected: true })
    act(() => {
      room.emit(livekit.events.TrackSubscribed, bot, {}, { identity: 'ai-game-a' })
      room.emit(livekit.events.TrackSubscribed, human, {}, { identity: 'other' })
      room.emit(livekit.events.ActiveSpeakersChanged, [{ identity: 'other' }])
    })
    rerender({ state: { ...next, room: { ...next.room, humanSpeakingIds: ['other'] } }, roomConnected: true })
    expect(bot.element.muted).toBe(false)
    expect(human.element.muted).toBe(false)
    await act(async () => { await result.current.setPlayback(false) })
    act(() => room.emit(livekit.events.ActiveSpeakersChanged, []))
    rerender({ state: next, roomConnected: true })
    expect(bot.element.muted).toBe(true)
    expect(human.element.muted).toBe(true)
    await act(async () => { await result.current.setPlayback(true) })
    expect(bot.element.muted).toBe(false)
    expect(human.element.muted).toBe(false)
  })

  it('joins room audio automatically once the game starts and stays idle in lobby', async () => {
    const lobby = fixture()
    lobby.room.gameId = null
    lobby.room.phase = 'lobby'
    lobby.room.phaseId = 'room-a:lobby'
    lobby.self.capabilities.speak = false
    const { result, rerender } = renderHook(({ state, roomConnected }) => useRoomAudio(state, roomConnected), {
      initialProps: { state: lobby, roomConnected: true },
    })
    await act(async () => { await Promise.resolve() })
    expect(result.current.audio.available).toBe(false)
    expect(result.current.audio.connected).toBe(false)
    expect(request).not.toHaveBeenCalled()

    const started = fixture()
    started.room.phase = 'role-reveal'
    started.room.phaseId = 'game-a:1'
    started.room.round = 0
    started.self.capabilities.speak = false
    rerender({ state: started, roomConnected: true })
    await waitFor(() => expect(result.current.audio.connected).toBe(true))
    expect(request).toHaveBeenCalledTimes(1)
    expect(result.current.audio.playbackEnabled).toBe(true)
    expect(result.current.audio.micEnabled).toBe(false)
  })

  it('stays connected when browser autoplay blocks auto-join and unlocks on the next interaction without overriding manual mute', async () => {
    let blocked = true
    livekit.Room.configure = (room) => {
      room.startAudio.mockImplementation(async () => {
        if (blocked) throw new DOMException('Autoplay blocked', 'NotAllowedError')
        room.canPlaybackAudio = true
      })
    }
    const { result } = renderHook(() => useRoomAudio(fixture(), true))
    await waitFor(() => expect(result.current.audio.connected).toBe(true))
    expect(result.current.audio.playbackEnabled).toBe(false)
    expect(result.current.audio.error).toBe('')

    blocked = false
    act(() => { window.dispatchEvent(new Event('pointerdown')) })
    await waitFor(() => expect(result.current.audio.playbackEnabled).toBe(true))

    const room = livekit.Room.instances.at(-1)!
    await act(async () => { await result.current.setPlayback(false) })
    expect(result.current.audio.playbackEnabled).toBe(false)
    const callsBeforeClick = room.startAudio.mock.calls.length
    act(() => { window.dispatchEvent(new Event('pointerdown')) })
    await act(async () => { await Promise.resolve() })
    expect(room.startAudio.mock.calls.length).toBe(callsBeforeClick)
    expect(result.current.audio.playbackEnabled).toBe(false)
  })

  it('does not auto-reconnect after manual disconnect, but auto-joins again when a rematch starts a new game', async () => {
    const { result, rerender, snapshot } = await connected()
    await act(async () => { await result.current.disconnect() })
    await act(async () => { await Promise.resolve() })
    expect(result.current.audio.connected).toBe(false)
    expect(request).toHaveBeenCalledTimes(1)

    const rematch = structuredClone(snapshot)
    rematch.room.gameId = 'game-b'
    rematch.room.phase = 'role-reveal'
    rematch.room.phaseId = 'game-b:1'
    rematch.room.round = 0
    rematch.self.capabilities.speak = false
    rerender({ state: rematch, roomConnected: true })
    await waitFor(() => expect(result.current.audio.connected).toBe(true))
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('switches living Mafia automatically into the private Mafia night channel and back to public at dawn while keeping Town on public', async () => {
    const mafiaDay = fixture()
    mafiaDay.self.role = 'mafia'
    mafiaDay.self.teammates = [{ id: 'bot', name: 'Mara' }]
    const { result, rerender } = renderHook(({ state, roomConnected }) => useRoomAudio(state, roomConnected), {
      initialProps: { state: mafiaDay, roomConnected: true },
    })
    await waitFor(() => expect(result.current.audio.connected).toBe(true))
    expect(result.current.audio.channel).toBe('public')
    expect(request).toHaveBeenLastCalledWith('/api/rooms/TABLE7/voice-token', {})
    const publicRoom1 = livekit.Room.instances.at(-1)!

    // Entering night as living Mafia switches to channel: 'mafia' and enables the mic.
    const mafiaNight = structuredClone(mafiaDay)
    mafiaNight.room.phase = 'night'
    mafiaNight.room.phaseId = 'night-1'
    mafiaNight.self.capabilities.speak = false
    mafiaNight.self.capabilities.mafiaChat = true
    rerender({ state: mafiaNight, roomConnected: true })
    await waitFor(() => expect(result.current.audio.channel).toBe('mafia'))
    await waitFor(() => expect(result.current.audio.connected).toBe(true))
    expect(request).toHaveBeenLastCalledWith('/api/rooms/TABLE7/voice-token', { channel: 'mafia' })
    expect(publicRoom1.disconnect).toHaveBeenCalled()
    const mafiaRoom = livekit.Room.instances.at(-1)!
    expect(mafiaRoom).not.toBe(publicRoom1)
    await waitFor(() => expect(mafiaRoom.microphoneEnabled).toBe(true))

    // Leaving night at dawn disconnects Mafia room and returns to public channel with mic off.
    const mafiaDawn = structuredClone(mafiaDay)
    mafiaDawn.room.phase = 'dawn'
    mafiaDawn.room.phaseId = 'dawn-1'
    mafiaDawn.self.capabilities.speak = false
    mafiaDawn.self.capabilities.mafiaChat = false
    livekit.Room.configure = (room) => { room.localParticipant.permissions.canPublish = false }
    rerender({ state: mafiaDawn, roomConnected: true })
    await waitFor(() => expect(result.current.audio.channel).toBe('public'))
    await waitFor(() => expect(result.current.audio.connected).toBe(true))
    expect(request).toHaveBeenLastCalledWith('/api/rooms/TABLE7/voice-token', {})
    expect(mafiaRoom.disconnect).toHaveBeenCalled()
    const publicRoom2 = livekit.Room.instances.at(-1)!
    expect(publicRoom2.microphoneEnabled).toBe(false)

    // Entering Day 1 discussion re-enables the microphone once LiveKit grants publish permission, and agent audio stays unmuted.
    const day1 = structuredClone(mafiaDay)
    day1.room.phase = 'discussion'
    day1.room.phaseId = 'day-1'
    day1.self.capabilities.speak = true
    day1.self.capabilities.mafiaChat = false
    rerender({ state: day1, roomConnected: true })
    await act(async () => {
      publicRoom2.localParticipant.permissions.canPublish = true
      publicRoom2.emit(livekit.events.ParticipantPermissionsChanged)
    })
    await waitFor(() => expect(publicRoom2.microphoneEnabled).toBe(true))
    expect(result.current.audio.micEnabled).toBe(true)
    const botTrack = audioTrack()
    act(() => publicRoom2.emit(livekit.events.TrackSubscribed, botTrack, {}, { identity: 'ai-game-a' }))
    expect(botTrack.element.muted).toBe(false)
  })

  it('auto-recovers public audio on Day 1 discussion if the Dawn reconnect transiently failed', async () => {
    const mafiaDay = fixture()
    mafiaDay.self.role = 'mafia'
    mafiaDay.self.teammates = [{ id: 'bot', name: 'Mara' }]
    const { result, rerender } = renderHook(({ state, roomConnected }) => useRoomAudio(state, roomConnected), {
      initialProps: { state: mafiaDay, roomConnected: true },
    })
    await waitFor(() => expect(result.current.audio.connected).toBe(true))

    const mafiaNight = structuredClone(mafiaDay)
    mafiaNight.room.phase = 'night'
    mafiaNight.room.phaseId = 'night-1'
    mafiaNight.self.capabilities.speak = false
    mafiaNight.self.capabilities.mafiaChat = true
    rerender({ state: mafiaNight, roomConnected: true })
    await waitFor(() => expect(result.current.audio.channel).toBe('mafia'))
    await waitFor(() => expect(result.current.audio.connected).toBe(true))

    // Transient 503 during Dawn drops the session, then Day 1 discussion retries automatically.
    request.mockRejectedValueOnce(new Error('Voice briefly unavailable'))
    const dawn = structuredClone(mafiaDay)
    dawn.room.phase = 'dawn'
    dawn.room.phaseId = 'dawn-1'
    dawn.self.capabilities.speak = false
    dawn.self.capabilities.mafiaChat = false
    rerender({ state: dawn, roomConnected: true })
    await waitFor(() => expect(result.current.audio.error).toContain('Voice briefly unavailable'))
    expect(result.current.audio.connected).toBe(false)

    const day1 = structuredClone(mafiaDay)
    day1.room.phase = 'discussion'
    day1.room.phaseId = 'day-1'
    day1.self.capabilities.speak = true
    day1.self.capabilities.mafiaChat = false
    rerender({ state: day1, roomConnected: true })
    await waitFor(() => expect(result.current.audio.connected).toBe(true))
    expect(result.current.audio.channel).toBe('public')
    await waitFor(() => expect(result.current.audio.micEnabled).toBe(true))
  })

  it('reports public channel truthfully when a legacy room server omits channel:mafia and keeps Day 1 working', async () => {
    request.mockReset().mockResolvedValue({ url: 'wss://voice.example.test', token: 'legacy-public-token' })
    const mafiaDay = fixture()
    mafiaDay.self.role = 'mafia'
    mafiaDay.self.teammates = [{ id: 'bot', name: 'Mara' }]
    const { result, rerender } = renderHook(({ state, roomConnected }) => useRoomAudio(state, roomConnected), {
      initialProps: { state: mafiaDay, roomConnected: true },
    })
    await waitFor(() => expect(result.current.audio.connected).toBe(true))

    const mafiaNight = structuredClone(mafiaDay)
    mafiaNight.room.phase = 'night'
    mafiaNight.room.phaseId = 'night-1'
    mafiaNight.self.capabilities.speak = false
    mafiaNight.self.capabilities.mafiaChat = true
    rerender({ state: mafiaNight, roomConnected: true })
    await waitFor(() => expect(result.current.audio.error).toContain('Private Mafia night audio'))
    expect(result.current.audio.channel).toBe('public')

    const day1 = structuredClone(mafiaDay)
    day1.room.phase = 'discussion'
    day1.room.phaseId = 'day-1'
    day1.self.capabilities.speak = true
    day1.self.capabilities.mafiaChat = false
    rerender({ state: day1, roomConnected: true })
    await waitFor(() => expect(result.current.audio.error).toBe(''))
    await waitFor(() => expect(result.current.audio.micEnabled).toBe(true))
  })
})
