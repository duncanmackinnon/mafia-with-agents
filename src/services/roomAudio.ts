import { useCallback, useEffect, useRef, useState } from 'react'
import type { Room as LiveRoom, RemoteTrack } from 'livekit-client'
import type { AudioUiState, RoomSnapshot, VoiceChannel } from '../shared/rooms'
import { isLocalRoomMode, isServerTtsKnownAvailable, probeLocalTtsAvailability } from './localRoomCoordinator'
import { roomRequest } from './roomClient'

const initialAudio: AudioUiState = { available: false, connected: false, connecting: false, channel: 'public', micEnabled: false, playbackEnabled: false, pushToTalk: false, error: '', microphones: [], selectedMicrophoneId: '' }

function desiredChannelFor(snapshot: RoomSnapshot | null): VoiceChannel {
  return snapshot?.room.phase === 'night' && snapshot.self.capabilities.mafiaChat ? 'mafia' : 'public'
}

function canSpeakInChannel(snapshot: RoomSnapshot | null, channel: VoiceChannel): boolean {
  if (!snapshot) return false
  return channel === 'mafia' ? Boolean(snapshot.self.capabilities.mafiaChat) : Boolean(snapshot.self.capabilities.speak)
}

function channelSessionKey(snapshot: RoomSnapshot | null): string {
  if (!snapshot?.room.id || !snapshot.room.gameId) return ''
  const channel = desiredChannelFor(snapshot)
  return channel === 'mafia'
    ? `${snapshot.room.id}:${snapshot.room.gameId}:mafia:${snapshot.room.phaseId}`
    : `${snapshot.room.id}:${snapshot.room.gameId}:public`
}

export function useRoomAudio(snapshot: RoomSnapshot | null, roomConnected = true) {
  const [audio, setAudio] = useState<AudioUiState>(initialAudio)
  const session = useRef<LiveRoom | null>(null)
  const current = useRef(snapshot)
  const audioRef = useRef(audio)
  const elements = useRef(new Set<HTMLMediaElement>())
  const localAudioEl = useRef<HTMLAudioElement | null>(null)
  const localAudioUrl = useRef<string | null>(null)
  const lastSpokenUtteranceId = useRef<string | undefined>(undefined)
  const localSpeechAbort = useRef<AbortController | null>(null)
  const generation = useRef(0)
  const desiredMicrophone = useRef(false)
  const playbackWanted = useRef(false)
  const activeChannel = useRef<VoiceChannel>('public')
  const connectedChannelKey = useRef('')
  const attemptedChannelKey = useRef('')
  const hadSessionForGame = useRef(false)
  const userDisconnected = useRef(false)
  const connectingPromise = useRef<Promise<void> | null>(null)
  const roomConnectedRef = useRef(roomConnected)
  const micQueue = useRef(Promise.resolve())
  roomConnectedRef.current = roomConnected
  current.current = snapshot; audioRef.current = audio
  const patch = useCallback((value: Partial<AudioUiState>) => setAudio((previous) => ({ ...previous, ...value })), [])
  const synchronizeMicrophone = useCallback(() => {
    const room = session.current
    const version = generation.current
    const channel = activeChannel.current
    micQueue.current = micQueue.current.catch(() => undefined).then(async () => {
      if (!room || session.current !== room || version !== generation.current) return
      const enabled = Boolean(
        desiredMicrophone.current
        && roomConnectedRef.current
        && canSpeakInChannel(current.current, channel)
        && room.localParticipant.permissions?.canPublish,
      )
      try {
        await room.localParticipant.setMicrophoneEnabled(enabled)
        if (session.current === room && version === generation.current) {
          setAudio((previous) => ({ ...previous, micEnabled: enabled, error: previous.error.startsWith('Microphone') ? '' : previous.error }))
        }
      } catch { if (session.current === room) patch({ micEnabled: false, error: 'Microphone access is blocked. You can still listen and type.' }) }
    })
    return micQueue.current
  }, [patch])
  const stopLocalSpeech = useCallback(() => {
    localSpeechAbort.current?.abort()
    localSpeechAbort.current = null
    if (localAudioEl.current) {
      localAudioEl.current.pause()
      localAudioEl.current.removeAttribute('src')
      localAudioEl.current = null
    }
    if (localAudioUrl.current) {
      URL.revokeObjectURL(localAudioUrl.current)
      localAudioUrl.current = null
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel() } catch { /* Ignore speechSynthesis unavailability. */ }
    }
  }, [])
  const detachSession = useCallback(async (options: { resetPreferences?: boolean } = {}) => {
    generation.current++
    connectingPromise.current = null
    connectedChannelKey.current = ''
    lastSpokenUtteranceId.current = undefined
    if (options.resetPreferences) {
      desiredMicrophone.current = false
      playbackWanted.current = false
    } else if (audioRef.current.pushToTalk) {
      desiredMicrophone.current = false
    }
    stopLocalSpeech()
    const room = session.current; session.current = null
    for (const element of elements.current) element.remove()
    elements.current.clear()
    patch({
      connected: false, connecting: false, micEnabled: false,
      ...(options.resetPreferences ? { playbackEnabled: false, channel: 'public' } : {}),
    })
    await room?.disconnect().catch(() => undefined)
  }, [patch, stopLocalSpeech])
  const disconnect = useCallback(async () => {
    userDisconnected.current = true
    await detachSession({ resetPreferences: true })
  }, [detachSession])
  useEffect(() => {
    const available = Boolean(
      snapshot?.room.gameId
      && snapshot.room.phase !== 'game-over'
      && snapshot.room.voice.enabled
      && snapshot.room.voice.available
      && snapshot.room.budget.mode === 'enhanced',
    )
    patch({ available }); if (!available) void detachSession({ resetPreferences: true })
  }, [snapshot?.room.gameId, snapshot?.room.phase, snapshot?.room.voice.enabled, snapshot?.room.voice.available, snapshot?.room.budget.mode, detachSession, patch])
  useEffect(() => {
    userDisconnected.current = false
    hadSessionForGame.current = false
    attemptedChannelKey.current = ''
    void detachSession({ resetPreferences: true })
    return () => { void detachSession({ resetPreferences: true }) }
  }, [snapshot?.room.id, snapshot?.room.gameId, detachSession])
  useEffect(() => {
    if ((!roomConnected || !canSpeakInChannel(snapshot, activeChannel.current)) && audioRef.current.pushToTalk) desiredMicrophone.current = false
    void synchronizeMicrophone()
  }, [snapshot?.self.capabilities.speak, snapshot?.self.capabilities.mafiaChat, roomConnected, synchronizeMicrophone])
  const isMafiaNightLocal = snapshot?.room.phase === 'night' && Boolean(snapshot.self.capabilities.mafiaChat)
  const localFloor = isMafiaNightLocal
    ? snapshot?.self.mafiaFloor
    : snapshot?.room.phase === 'discussion'
      ? snapshot.room.floor
      : undefined
  useEffect(() => {
    if (!isLocalRoomMode() || !audio.connected || !audio.playbackEnabled) return
    if (!localFloor || localFloor.status !== 'speaking' || !localFloor.caption?.trim()) {
      if (localFloor?.status === 'idle' || !localFloor) stopLocalSpeech()
      return
    }
    const id = localFloor.utteranceId || `${snapshot?.room.phaseId}:${localFloor.speakerId}:${localFloor.caption}`
    if (lastSpokenUtteranceId.current === id) return
    lastSpokenUtteranceId.current = id
    stopLocalSpeech()

    const text = localFloor.caption.trim()
    const seatId = localFloor.speakerId
    const speakBrowser = () => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window) || !playbackWanted.current) return
      try {
        const utterance = new SpeechSynthesisUtterance(text)
        const voices = window.speechSynthesis.getVoices()
        if (voices.length && seatId) {
          const hash = Math.abs([...seatId].reduce((s, ch) => (s * 31 + ch.charCodeAt(0)) | 0, 0))
          utterance.voice = voices[hash % voices.length]
          utterance.pitch = 0.92 + (hash % 5) * 0.05
        }
        utterance.rate = 1.03
        window.speechSynthesis.speak(utterance)
      } catch { /* Text transcript remains visible in Town record. */ }
    }

    const run = async () => {
      await probeLocalTtsAvailability()
      if (!playbackWanted.current || lastSpokenUtteranceId.current !== id) return
      if (isServerTtsKnownAvailable()) {
        const controller = new AbortController()
        localSpeechAbort.current = controller
        try {
          const res = await fetch('/api/tts', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, seatId }),
            signal: controller.signal,
          })
          if (!res.ok) throw new Error('TTS unavailable')
          const blob = await res.blob()
          if (!playbackWanted.current || lastSpokenUtteranceId.current !== id) return
          const url = URL.createObjectURL(blob)
          localAudioUrl.current = url
          const player = new Audio(url)
          localAudioEl.current = player
          player.onended = () => { if (localAudioEl.current === player) stopLocalSpeech() }
          await player.play()
          return
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return
        }
      }
      speakBrowser()
    }
    void run()
  }, [audio.connected, audio.playbackEnabled, localFloor?.status, localFloor?.utteranceId, localFloor?.caption, localFloor?.speakerId, snapshot?.room.phaseId, stopLocalSpeech])

  const connectWithOptions = useCallback(async (options: { preservePreferences?: boolean } = {}) => {
    const state = current.current
    if (!state || !audioRef.current.available) return
    const channel = desiredChannelFor(state)
    const targetKey = channelSessionKey(state)
    const attemptKey = targetKey && state.room.phaseId ? `${targetKey}@${state.room.phaseId}` : targetKey
    if (connectingPromise.current) {
      if (activeChannel.current === channel && attemptedChannelKey.current === attemptKey) return connectingPromise.current
      await detachSession({ resetPreferences: false })
    }
    userDisconnected.current = false
    attemptedChannelKey.current = attemptKey
    if (isLocalRoomMode()) {
      activeChannel.current = channel
      connectedChannelKey.current = targetKey
      hadSessionForGame.current = true
      if (audioRef.current.connected && playbackWanted.current) {
        patch({ channel })
        return
      }
      const version = ++generation.current
      await probeLocalTtsAvailability()
      if (version !== generation.current) return
      if (!options.preservePreferences) playbackWanted.current = true
      desiredMicrophone.current = false
      patch({ connected: true, connecting: false, channel, playbackEnabled: playbackWanted.current, micEnabled: false, error: '' })
      return
    }
    if (session.current && connectedChannelKey.current === targetKey) {
      const room = session.current; const version = generation.current
      if (playbackWanted.current && room.canPlaybackAudio) return
      try { await room.startAudio(); if (version !== generation.current || session.current !== room) return; playbackWanted.current = true; for (const element of elements.current) element.muted = false; patch({ playbackEnabled: true, error: '' }) }
      catch { if (version === generation.current) patch({ error: 'Audio could not be unlocked. Try joining audio again.' }) }
      return
    }
    if (session.current) await detachSession({ resetPreferences: false })
    const version = ++generation.current
    activeChannel.current = channel
    patch({ connecting: true, channel, error: '' })
    const run = (async () => {
      try {
        const { Room, RoomEvent, Track } = await import('livekit-client')
        if (version !== generation.current) return
        const room = new Room({
          adaptiveStream: true,
          dynacast: true,
          audioCaptureDefaults: {
            ...(audioRef.current.selectedMicrophoneId ? { deviceId: audioRef.current.selectedMicrophoneId } : {}),
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        })
        session.current = room
        const isCurrent = () => version === generation.current && session.current === room
        const attach = (track: RemoteTrack) => {
          if (!isCurrent() || track.kind !== Track.Kind.Audio) return
          const element = track.attach(); element.dataset.mafiaAudio = 'true'
          element.muted = !playbackWanted.current
          element.style.display = 'none'; document.body.appendChild(element); elements.current.add(element)
        }
        room.on(RoomEvent.TrackSubscribed, attach)
        room.on(RoomEvent.TrackUnsubscribed, (track) => { for (const element of track.detach()) { elements.current.delete(element); element.remove() } })
        room.on(RoomEvent.AudioPlaybackStatusChanged, () => { if (isCurrent()) patch({ playbackEnabled: playbackWanted.current && room.canPlaybackAudio }) })
        room.on(RoomEvent.Disconnected, () => {
          if (session.current === room) {
            generation.current++; session.current = null; connectedChannelKey.current = ''; activeChannel.current = 'public'
            for (const element of elements.current) element.remove()
            elements.current.clear()
            patch({ connected: false, connecting: false, micEnabled: false, channel: 'public' })
          }
        })
        room.on(RoomEvent.ParticipantPermissionsChanged, () => { if (isCurrent()) void synchronizeMicrophone() })
        room.on(RoomEvent.Reconnecting, () => { if (isCurrent()) { if (audioRef.current.pushToTalk) desiredMicrophone.current = false; void synchronizeMicrophone(); patch({ connecting: true }) } })
        room.on(RoomEvent.Reconnected, () => { if (isCurrent()) { patch({ connecting: false, connected: true }); void synchronizeMicrophone() } })
        if (!options.preservePreferences) playbackWanted.current = true
        if (playbackWanted.current) {
          try {
            await room.startAudio()
          } catch {
            /* Auto-joining outside a user gesture may defer playback unlock until the next tap or keypress. */
          }
        }
        if (!isCurrent()) { await room.disconnect(); return }
        patch({ playbackEnabled: playbackWanted.current && room.canPlaybackAudio })
        const authorization = await roomRequest<{ url: string; token: string; channel?: VoiceChannel }>(
          `/api/rooms/${encodeURIComponent(state.room.code)}/voice-token`,
          channel === 'mafia' ? { channel: 'mafia' } : {},
        )
        if (version !== generation.current) { await room.disconnect(); return }
        const grantedChannel: VoiceChannel = authorization.channel === 'mafia' ? 'mafia' : 'public'
        const channelRejected = channel === 'mafia' && grantedChannel !== 'mafia'
        activeChannel.current = grantedChannel
        await room.connect(authorization.url, authorization.token)
        if (version !== generation.current) { await room.disconnect(); return }
        connectedChannelKey.current = grantedChannel === 'mafia'
          ? `${state.room.id}:${state.room.gameId}:mafia:${state.room.phaseId}`
          : `${state.room.id}:${state.room.gameId}:public`
        hadSessionForGame.current = true
        patch({
          connected: true,
          connecting: false,
          channel: grantedChannel,
          playbackEnabled: playbackWanted.current && room.canPlaybackAudio,
          error: channelRejected ? 'Private Mafia night audio is not enabled on the room server yet.' : '',
        })
        if (!options.preservePreferences) desiredMicrophone.current = !audioRef.current.pushToTalk
        else if (audioRef.current.pushToTalk) desiredMicrophone.current = false
        await synchronizeMicrophone()
        try {
          const devices = await navigator.mediaDevices.enumerateDevices()
          if (version === generation.current) patch({ microphones: devices.filter((item) => item.kind === 'audioinput').map((item, index) => ({ deviceId: item.deviceId, label: item.label || `Microphone ${index + 1}` })) })
        } catch { /* A browser that hides its device list may still listen and type. */ }
      } catch (cause) {
        if (version !== generation.current) return
        await detachSession({ resetPreferences: false })
        patch({ error: cause instanceof Error ? cause.message : 'Could not connect room audio.', connecting: false })
      }
    })().finally(() => {
      if (connectingPromise.current === run) connectingPromise.current = null
    })
    connectingPromise.current = run
    return run
  }, [detachSession, patch, synchronizeMicrophone])
  const connect = useCallback(() => connectWithOptions(), [connectWithOptions])
  const desiredChannel = desiredChannelFor(snapshot)
  useEffect(() => {
    if (desiredChannel === 'public' && audioRef.current.error.startsWith('Private Mafia night audio')) {
      patch({ error: '' })
    }
  }, [desiredChannel, patch])
  const targetSessionKey = channelSessionKey(snapshot)
  const targetAttemptKey = targetSessionKey && snapshot?.room.phaseId ? `${targetSessionKey}@${snapshot.room.phaseId}` : targetSessionKey
  useEffect(() => {
    if (!targetSessionKey) {
      attemptedChannelKey.current = ''
      hadSessionForGame.current = false
      return
    }
    if (!audio.available || !roomConnected || snapshot?.room.phase === 'game-over' || userDisconnected.current) return
    if (connectedChannelKey.current === targetSessionKey || attemptedChannelKey.current === targetAttemptKey) return
    void connectWithOptions({ preservePreferences: hadSessionForGame.current })
  }, [targetSessionKey, targetAttemptKey, audio.available, roomConnected, snapshot?.room.phase, connectWithOptions])
  useEffect(() => {
    if (!audio.connected || audio.playbackEnabled || !playbackWanted.current || isLocalRoomMode()) return
    const unlock = () => {
      const room = session.current
      const version = generation.current
      if (!room || !playbackWanted.current || room.canPlaybackAudio) return
      void room.startAudio().then(() => {
        if (session.current !== room || version !== generation.current || !playbackWanted.current) return
        for (const element of elements.current) element.muted = false
        patch({ playbackEnabled: room.canPlaybackAudio })
      }).catch(() => undefined)
    }
    window.addEventListener('pointerdown', unlock, { passive: true })
    window.addEventListener('keydown', unlock, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
  }, [audio.connected, audio.playbackEnabled, patch])
  const setMicrophone = useCallback(async (enabled: boolean) => {
    if (isLocalRoomMode()) {
      if (enabled) patch({ micEnabled: false, error: 'Live ElevenLabs voice playback is active for characters; type your response in the discussion box.' })
      else patch({ micEnabled: false, error: '' })
      return
    }
    if (!session.current || (enabled && !canSpeakInChannel(current.current, activeChannel.current))) return
    desiredMicrophone.current = enabled
    await synchronizeMicrophone()
  }, [patch, synchronizeMicrophone])
  const toggleMicrophone = useCallback(() => setMicrophone(!audioRef.current.micEnabled), [setMicrophone])
  const setPlayback = useCallback(async (enabled: boolean) => {
    if (isLocalRoomMode()) {
      playbackWanted.current = enabled
      if (!enabled) stopLocalSpeech()
      patch({ playbackEnabled: enabled, error: '' })
      return
    }
    const room = session.current; const version = generation.current
    try {
      if (enabled) await room?.startAudio()
      if (version !== generation.current || session.current !== room) return
      playbackWanted.current = enabled
      for (const element of elements.current) element.muted = !enabled
      patch({ playbackEnabled: enabled, error: '' })
    } catch { if (version === generation.current) patch({ error: 'Audio could not be unlocked. Try joining audio again.' }) }
  }, [patch, stopLocalSpeech])
  const setPushToTalk = useCallback(async (enabled: boolean) => { patch({ pushToTalk: enabled }); await setMicrophone(false) }, [patch, setMicrophone])
  const changeMicrophone = useCallback(async (deviceId: string) => {
    try { await session.current?.switchActiveDevice('audioinput', deviceId); patch({ selectedMicrophoneId: deviceId, error: '' }) }
    catch { patch({ error: 'That microphone is not available.' }) }
  }, [patch])
  return { audio, connect, disconnect, toggleMicrophone, setPlayback, setPushToTalk, setMicrophone, changeMicrophone }
}
