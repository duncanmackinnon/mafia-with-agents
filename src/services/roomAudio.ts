import { useCallback, useEffect, useRef, useState } from 'react'
import type { Room as LiveRoom, RemoteTrack } from 'livekit-client'
import type { AudioUiState, RoomSnapshot } from '../shared/rooms'
import { isLocalRoomMode, isServerTtsKnownAvailable, probeLocalTtsAvailability } from './localRoomCoordinator'
import { roomRequest } from './roomClient'

const initialAudio: AudioUiState = { available: false, connected: false, connecting: false, micEnabled: false, playbackEnabled: false, pushToTalk: false, error: '', microphones: [], selectedMicrophoneId: '' }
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
  const autoJoinedGame = useRef('')
  const connectingPromise = useRef<Promise<void> | null>(null)
  const roomConnectedRef = useRef(roomConnected)
  const micQueue = useRef(Promise.resolve())
  roomConnectedRef.current = roomConnected
  current.current = snapshot; audioRef.current = audio
  const patch = useCallback((value: Partial<AudioUiState>) => setAudio((previous) => ({ ...previous, ...value })), [])
  const synchronizeMicrophone = useCallback(() => {
    const room = session.current
    const version = generation.current
    micQueue.current = micQueue.current.catch(() => undefined).then(async () => {
      if (!room || session.current !== room || version !== generation.current) return
      const enabled = Boolean(desiredMicrophone.current && roomConnectedRef.current && current.current?.self.capabilities.speak && room.localParticipant.permissions?.canPublish)
      try {
        await room.localParticipant.setMicrophoneEnabled(enabled)
        if (session.current === room && version === generation.current) patch({ micEnabled: enabled, error: '' })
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
  const disconnect = useCallback(async () => {
    generation.current++
    connectingPromise.current = null
    desiredMicrophone.current = false
    playbackWanted.current = false
    lastSpokenUtteranceId.current = undefined
    stopLocalSpeech()
    const room = session.current; session.current = null
    for (const element of elements.current) element.remove()
    elements.current.clear()
    patch({ connected: false, connecting: false, micEnabled: false, playbackEnabled: false })
    await room?.disconnect().catch(() => undefined)
  }, [patch, stopLocalSpeech])
  useEffect(() => {
    const available = Boolean(
      snapshot?.room.gameId
      && snapshot.room.phase !== 'game-over'
      && snapshot.room.voice.enabled
      && snapshot.room.voice.available
      && snapshot.room.budget.mode === 'enhanced',
    )
    patch({ available }); if (!available) void disconnect()
  }, [snapshot?.room.gameId, snapshot?.room.phase, snapshot?.room.voice.enabled, snapshot?.room.voice.available, snapshot?.room.budget.mode, disconnect, patch])
  useEffect(() => { void disconnect(); return () => { void disconnect() } }, [snapshot?.room.id, snapshot?.room.gameId, disconnect])
  useEffect(() => {
    if ((!roomConnected || !snapshot?.self.capabilities.speak) && audioRef.current.pushToTalk) desiredMicrophone.current = false
    void synchronizeMicrophone()
  }, [snapshot?.self.capabilities.speak, roomConnected, synchronizeMicrophone])
  useEffect(() => {
    if (!isLocalRoomMode() || !audio.connected || !audio.playbackEnabled) return
    const floor = snapshot?.room.floor
    if (!floor || snapshot?.room.phase !== 'discussion' || floor.status !== 'speaking' || !floor.caption?.trim()) {
      if (floor?.status === 'idle') stopLocalSpeech()
      return
    }
    const id = floor.utteranceId || `${snapshot.room.phaseId}:${floor.speakerId}:${floor.caption}`
    if (lastSpokenUtteranceId.current === id) return
    lastSpokenUtteranceId.current = id
    stopLocalSpeech()

    const text = floor.caption.trim()
    const seatId = floor.speakerId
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
  }, [audio.connected, audio.playbackEnabled, snapshot?.room.floor.status, snapshot?.room.floor.utteranceId, snapshot?.room.floor.caption, snapshot?.room.floor.speakerId, snapshot?.room.phase, snapshot?.room.phaseId, stopLocalSpeech])

  const connect = useCallback(async () => {
    if (connectingPromise.current) return connectingPromise.current
    const state = current.current
    if (!state || !audioRef.current.available || audioRef.current.connecting) return
    if (isLocalRoomMode()) {
      if (audioRef.current.connected && playbackWanted.current) return
      const version = ++generation.current
      await probeLocalTtsAvailability()
      if (version !== generation.current) return
      playbackWanted.current = true
      desiredMicrophone.current = false
      patch({ connected: true, connecting: false, playbackEnabled: true, micEnabled: false, error: '' })
      return
    }
    if (session.current) {
      const room = session.current; const version = generation.current
      if (playbackWanted.current && room.canPlaybackAudio) return
      try { await room.startAudio(); if (version !== generation.current || session.current !== room) return; playbackWanted.current = true; for (const element of elements.current) element.muted = false; patch({ playbackEnabled: true, error: '' }) }
      catch { if (version === generation.current) patch({ error: 'Audio could not be unlocked. Try joining audio again.' }) }
      return
    }
    const version = ++generation.current
    patch({ connecting: true, error: '' })
    const run = (async () => {
      try {
        const { Room, RoomEvent, Track } = await import('livekit-client')
        if (version !== generation.current) return
        const room = new Room({ adaptiveStream: true, dynacast: true, audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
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
            generation.current++; session.current = null
            for (const element of elements.current) element.remove()
            elements.current.clear()
            patch({ connected: false, connecting: false, micEnabled: false })
          }
        })
        room.on(RoomEvent.ParticipantPermissionsChanged, () => { if (isCurrent()) void synchronizeMicrophone() })
        room.on(RoomEvent.Reconnecting, () => { if (isCurrent()) { if (audioRef.current.pushToTalk) desiredMicrophone.current = false; void synchronizeMicrophone(); patch({ connecting: true }) } })
        room.on(RoomEvent.Reconnected, () => { if (isCurrent()) { patch({ connecting: false, connected: true }); void synchronizeMicrophone() } })
        playbackWanted.current = true
        try {
          await room.startAudio()
        } catch {
          /* Auto-joining outside a user gesture may defer playback unlock until the next tap or keypress. */
        }
        if (!isCurrent()) { await room.disconnect(); return }
        patch({ playbackEnabled: room.canPlaybackAudio })
        const authorization = await roomRequest<{ url: string; token: string }>(`/api/rooms/${encodeURIComponent(state.room.code)}/voice-token`, {})
        if (version !== generation.current) { await room.disconnect(); return }
        await room.connect(authorization.url, authorization.token)
        if (version !== generation.current) { await room.disconnect(); return }
        patch({ connected: true, connecting: false, playbackEnabled: room.canPlaybackAudio })
        desiredMicrophone.current = !audioRef.current.pushToTalk
        await synchronizeMicrophone()
        try {
          const devices = await navigator.mediaDevices.enumerateDevices()
          if (version === generation.current) patch({ microphones: devices.filter((item) => item.kind === 'audioinput').map((item, index) => ({ deviceId: item.deviceId, label: item.label || `Microphone ${index + 1}` })) })
        } catch { /* A browser that hides its device list may still listen and type. */ }
      } catch (cause) {
        if (version !== generation.current) return
        await disconnect(); patch({ error: cause instanceof Error ? cause.message : 'Could not connect room audio.', connecting: false })
      }
    })().finally(() => {
      if (connectingPromise.current === run) connectingPromise.current = null
    })
    connectingPromise.current = run
    return run
  }, [disconnect, patch, synchronizeMicrophone])
  const gameKey = snapshot?.room.id && snapshot?.room.gameId ? `${snapshot.room.id}:${snapshot.room.gameId}` : ''
  useEffect(() => {
    if (!gameKey) {
      autoJoinedGame.current = ''
      return
    }
    if (!audio.available || !roomConnected || snapshot?.room.phase === 'game-over') return
    if (autoJoinedGame.current === gameKey) return
    autoJoinedGame.current = gameKey
    void connect()
  }, [gameKey, audio.available, roomConnected, snapshot?.room.phase, connect])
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
    if (!session.current || (enabled && !current.current?.self.capabilities.speak)) return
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
