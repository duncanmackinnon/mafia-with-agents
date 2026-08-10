import { useCallback, useEffect, useRef, useState } from 'react'

interface RecognitionEventLike {
  resultIndex?: number
  results: ArrayLike<{
    0: { transcript: string }
    isFinal: boolean
  }>
}

interface RecognitionErrorLike {
  error?: string
  message?: string
}

interface RecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  onstart: (() => void) | null
  onresult: ((event: RecognitionEventLike) => void) | null
  onend: (() => void) | null
  onerror: ((event: RecognitionErrorLike) => void) | null
  start: () => void
  stop: () => void
  abort?: () => void
}

type RecognitionConstructor = new () => RecognitionLike

export type SpeechInputStatus =
  | 'idle'
  | 'requesting-permission'
  | 'listening'
  | 'transcribing'
  | 'error'

export type SpeechInputMode = 'browser' | 'remote'

export interface SpeechInputOptions {
  /** Batch transcription fallback for browsers without Web Speech recognition. */
  transcribe?: (audio: Blob) => Promise<string>
  /** Record a clip for the injected transcription service even when Web Speech exists. */
  preferRemote?: boolean
  language?: string
  maxRecordingMs?: number
  /** Keeps recordings within the Vercel Function request-body limit. */
  maxRecordingBytes?: number
  /** How long browser dictation may wait for permission/start before surfacing help. */
  browserStartTimeoutMs?: number
}

function errorCode(error: unknown) {
  if (typeof error === 'string') return error.toLowerCase()
  if (!error || typeof error !== 'object') return ''
  const candidate = error as { error?: unknown; name?: unknown; code?: unknown }
  const value = candidate.error ?? candidate.name ?? candidate.code
  return typeof value === 'string' ? value.toLowerCase() : ''
}

/** Kept pure and exported so permission/device failures can be tested without a microphone. */
export function describeSpeechInputError(error: unknown) {
  const code = errorCode(error)

  if (['notallowederror', 'securityerror', 'not-allowed', 'service-not-allowed', 'permission-denied'].includes(code)) {
    return 'Microphone permission was blocked. Allow microphone access in the address-bar site settings, then try again. Embedded previews may block microphones entirely; open the game directly in Chrome or Edge.'
  }
  if (['notfounderror', 'devicesnotfounderror', 'audio-capture'].includes(code)) {
    return 'No working microphone was found. Connect or enable a microphone, then try again.'
  }
  if (['notreadableerror', 'trackstarterror'].includes(code)) {
    return 'The microphone is busy or unavailable. Close other apps using it, then try again.'
  }
  if (['overconstrainederror', 'constraintnotsatisfiederror'].includes(code)) {
    return 'The selected microphone cannot use the requested audio settings. Choose another input device and try again.'
  }
  if (code === 'no-speech') {
    return 'No speech was detected. Try again and speak a little closer to the microphone.'
  }
  if (code === 'network') {
    return 'The browser speech service could not be reached. Try again, type your message, or use ElevenLabs transcription.'
  }
  if (code === 'aborted') {
    return 'Listening was interrupted. Try the microphone again.'
  }
  if (code === 'start-timeout') {
    return 'The browser did not start the microphone. Use the microphone icon in the address bar to choose Allow, then try again.'
  }
  if (code === 'unsupported' || code === 'typeerror') {
    return 'Microphone access is unavailable here. Open the game on localhost or HTTPS in a current Chrome, Edge, or Safari browser.'
  }
  if (code === 'empty-audio') {
    return 'No audio was captured. Check your microphone input and try again.'
  }
  if (code === 'empty-transcript') {
    return 'The recording contained no recognizable speech. Try again or type your message.'
  }
  if (code === 'audio-too-large') {
    return 'That recording is too large to send. Keep the message brief, then try again.'
  }

  const message =
    error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
      ? error.message.trim()
      : ''
  if (message) return message

  return 'The microphone could not start. Check the site microphone permission and your selected input device, then try again.'
}

export function mergeSpeechSegments(finalText: string, interimText: string) {
  return `${finalText.trim()} ${interimText.trim()}`.trim().replace(/\s+/g, ' ')
}

function recognitionConstructor() {
  if (typeof window === 'undefined') return undefined
  const speechWindow = window as unknown as {
    SpeechRecognition?: RecognitionConstructor
    webkitSpeechRecognition?: RecognitionConstructor
  }
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition
}

function microphoneCaptureSupported() {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  )
}

function stopTracks(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop())
}

function recorderMimeType() {
  if (typeof MediaRecorder === 'undefined') return ''
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
  return candidates.find((type) => !MediaRecorder.isTypeSupported || MediaRecorder.isTypeSupported(type)) ?? ''
}

export function useSpeechInput(
  onTranscript: (text: string) => void,
  options: SpeechInputOptions = {},
) {
  const {
    language = 'en-US',
    maxRecordingMs = 45_000,
    maxRecordingBytes = 4 * 1024 * 1024,
    preferRemote = false,
    browserStartTimeoutMs = 12_000,
  } = options
  const recognitionRef = useRef<RecognitionLike | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const recordingTimerRef = useRef<number | null>(null)
  const browserStartTimerRef = useRef<number | null>(null)
  const finalTranscriptRef = useRef('')
  const generationRef = useRef(0)
  const busyRef = useRef(false)
  const mountedRef = useRef(true)
  const onTranscriptRef = useRef(onTranscript)
  const transcribeRef = useRef(options.transcribe)
  const [status, setStatus] = useState<SpeechInputStatus>('idle')
  const [mode, setMode] = useState<SpeechInputMode | null>(null)
  const [error, setError] = useState<string | null>(null)

  onTranscriptRef.current = onTranscript
  transcribeRef.current = options.transcribe

  // SpeechRecognition owns its microphone capture. Requiring getUserMedia here
  // creates a second, unnecessary permission/device gate before recognition starts.
  const browserRecognitionSupported = Boolean(recognitionConstructor())
  const remoteRecordingSupported = Boolean(
    options.transcribe &&
      microphoneCaptureSupported() &&
      typeof MediaRecorder !== 'undefined',
  )

  const fail = useCallback((cause: unknown) => {
    busyRef.current = false
    if (!mountedRef.current) return
    setError(describeSpeechInputError(cause))
    setStatus('error')
  }, [])

  const clearBrowserStartTimer = useCallback(() => {
    if (browserStartTimerRef.current !== null) {
      window.clearTimeout(browserStartTimerRef.current)
      browserStartTimerRef.current = null
    }
  }, [])

  const beginRemoteRecording = useCallback(
    (stream: MediaStream, generation: number) => {
      const transcribe = transcribeRef.current
      if (!transcribe || typeof MediaRecorder === 'undefined') {
        stopTracks(stream)
        fail('unsupported')
        return
      }

      const chunks: Blob[] = []
      const mimeType = recorderMimeType()
      let recorder: MediaRecorder
      try {
        recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      } catch (cause) {
        stopTracks(stream)
        fail(cause)
        return
      }

      streamRef.current = stream
      recorderRef.current = recorder
      setMode('remote')
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data)
      }
      recorder.onerror = (event) => {
        generationRef.current += 1
        if (recordingTimerRef.current !== null) window.clearTimeout(recordingTimerRef.current)
        recordingTimerRef.current = null
        recorderRef.current = null
        streamRef.current = null
        if (recorder.state === 'recording') recorder.stop()
        stopTracks(stream)
        fail('error' in event && event.error instanceof Error ? event.error : event)
      }
      recorder.onstop = async () => {
        if (recordingTimerRef.current !== null) window.clearTimeout(recordingTimerRef.current)
        recordingTimerRef.current = null
        recorderRef.current = null
        streamRef.current = null
        stopTracks(stream)
        if (generation !== generationRef.current || !mountedRef.current) return

        const audio = new Blob(chunks, { type: recorder.mimeType || mimeType || 'application/octet-stream' })
        if (!audio.size) {
          fail('empty-audio')
          return
        }
        if (audio.size > maxRecordingBytes) {
          fail('audio-too-large')
          return
        }

        setStatus('transcribing')
        try {
          const text = (await transcribe(audio)).trim()
          if (generation !== generationRef.current || !mountedRef.current) return
          if (!text) {
            fail('empty-transcript')
            return
          }
          onTranscriptRef.current(text)
          busyRef.current = false
          setError(null)
          setStatus('idle')
        } catch (cause) {
          if (generation === generationRef.current) fail(cause)
        }
      }

      try {
        recorder.start(250)
        setStatus('listening')
        recordingTimerRef.current = window.setTimeout(() => {
          if (recorder.state === 'recording') recorder.stop()
        }, Math.max(1_000, maxRecordingMs))
      } catch (cause) {
        recorderRef.current = null
        streamRef.current = null
        stopTracks(stream)
        fail(cause)
      }
    },
    [fail, maxRecordingBytes, maxRecordingMs],
  )

  const beginBrowserRecognition = useCallback(
    (Constructor: RecognitionConstructor, generation: number) => {
      const recognition = new Constructor()
      let recognitionFailed = false
      let recognitionStarted = false
      let receivedSpeech = false
      finalTranscriptRef.current = ''
      recognition.continuous = true
      recognition.interimResults = true
      recognition.lang = language
      recognition.onstart = () => {
        if (generation !== generationRef.current) return
        recognitionStarted = true
        clearBrowserStartTimer()
        if (mountedRef.current) setStatus('listening')
      }
      recognition.onresult = (event) => {
        if (generation !== generationRef.current) return
        let interim = ''
        const firstChangedResult = Math.max(0, event.resultIndex ?? 0)
        for (let index = firstChangedResult; index < event.results.length; index += 1) {
          const result = event.results[index]
          const text = result[0]?.transcript?.trim()
          if (!text) continue
          receivedSpeech = true
          if (result.isFinal) finalTranscriptRef.current = mergeSpeechSegments(finalTranscriptRef.current, text)
          else interim = mergeSpeechSegments(interim, text)
        }
        onTranscriptRef.current(mergeSpeechSegments(finalTranscriptRef.current, interim))
      }
      recognition.onerror = (event) => {
        if (generation !== generationRef.current) return
        recognitionFailed = true
        clearBrowserStartTimer()
        recognitionRef.current = null
        fail(event)
      }
      recognition.onend = () => {
        if (generation !== generationRef.current) return
        clearBrowserStartTimer()
        recognitionRef.current = null
        busyRef.current = false
        if (!mountedRef.current || recognitionFailed) return
        if (!recognitionStarted) {
          fail('start-timeout')
          return
        }
        if (!receivedSpeech) {
          fail('no-speech')
          return
        }
        setStatus('idle')
      }
      recognitionRef.current = recognition
      setMode('browser')
      try {
        // Keep this directly in the click task. SpeechRecognition acquires the
        // device itself; a getUserMedia probe here can consume user activation
        // and race the browser while it releases the first device stream.
        recognition.start()
        if (!recognitionStarted) {
          browserStartTimerRef.current = window.setTimeout(() => {
            if (
              generation !== generationRef.current ||
              recognitionStarted ||
              recognitionRef.current !== recognition
            ) return
            recognitionFailed = true
            recognitionRef.current = null
            try {
              recognition.abort?.()
            } catch {
              // The timeout error below is more useful than an abort failure.
            }
            fail('start-timeout')
          }, Math.max(1_000, browserStartTimeoutMs))
        }
      } catch (cause) {
        clearBrowserStartTimer()
        recognitionRef.current = null
        fail(cause)
      }
    },
    [browserStartTimeoutMs, clearBrowserStartTimer, fail, language],
  )

  const start = useCallback(async () => {
    if (busyRef.current) return
    const Constructor = recognitionConstructor()
    const canUseRemote = Boolean(
      transcribeRef.current &&
        microphoneCaptureSupported() &&
        typeof MediaRecorder !== 'undefined',
    )
    const useRemote = canUseRemote && (preferRemote || !Constructor)
    if (!Constructor && !useRemote) {
      fail('unsupported')
      return
    }

    busyRef.current = true
    const generation = ++generationRef.current
    setError(null)
    setStatus('requesting-permission')

    if (!useRemote) {
      // No await before start(): browser recognition must retain the user's
      // click activation and must not wait for a redundant permission probe.
      beginBrowserRecognition(Constructor as RecognitionConstructor, generation)
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      if (generation !== generationRef.current || !mountedRef.current) {
        stopTracks(stream)
        return
      }
      beginRemoteRecording(stream, generation)
    } catch (cause) {
      if (generation === generationRef.current) fail(cause)
    }
  }, [beginBrowserRecognition, beginRemoteRecording, fail, preferRemote])

  const stop = useCallback(() => {
    const recognition = recognitionRef.current
    if (recognition) {
      recognitionRef.current = null
      clearBrowserStartTimer()
      recognition.onstart = null
      recognition.onresult = null
      recognition.onerror = null
      recognition.onend = null
      try {
        recognition.stop()
      } catch {
        recognition.abort?.()
      }
      busyRef.current = false
      setStatus('idle')
      return
    }

    const recorder = recorderRef.current
    if (recorder?.state === 'recording') {
      recorder.stop()
      return
    }

    // Cancels a pending permission request or ignores a late transcription response.
    generationRef.current += 1
    busyRef.current = false
    stopTracks(streamRef.current)
    streamRef.current = null
    setStatus('idle')
  }, [clearBrowserStartTimer])

  const clearError = useCallback(() => {
    setError(null)
    setStatus((current) => (current === 'error' ? 'idle' : current))
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      generationRef.current += 1
      if (recordingTimerRef.current !== null) window.clearTimeout(recordingTimerRef.current)
      clearBrowserStartTimer()
      const recognition = recognitionRef.current
      recognitionRef.current = null
      if (recognition?.abort) recognition.abort()
      else recognition?.stop()
      const recorder = recorderRef.current
      recorderRef.current = null
      if (recorder?.state === 'recording') recorder.stop()
      stopTracks(streamRef.current)
      streamRef.current = null
    }
  }, [clearBrowserStartTimer])

  return {
    supported: browserRecognitionSupported || remoteRecordingSupported,
    browserRecognitionSupported,
    remoteRecordingSupported,
    listening: status === 'listening',
    status,
    mode,
    error,
    start,
    stop,
    clearError,
  }
}
