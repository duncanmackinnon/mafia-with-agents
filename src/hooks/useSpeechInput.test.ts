// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { describeSpeechInputError, mergeSpeechSegments, useSpeechInput } from './useSpeechInput'

interface FakeRecognitionEvent {
  resultIndex?: number
  results: ArrayLike<{
    0: { transcript: string }
    isFinal: boolean
  }>
}

class FakeRecognition {
  static instances: FakeRecognition[] = []

  continuous = false
  interimResults = false
  lang = ''
  onstart: (() => void) | null = null
  onresult: ((event: FakeRecognitionEvent) => void) | null = null
  onend: (() => void) | null = null
  onerror: ((event: { error?: string }) => void) | null = null
  start = vi.fn()
  stop = vi.fn()
  abort = vi.fn()

  constructor() {
    FakeRecognition.instances.push(this)
  }
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = []
  static isTypeSupported = vi.fn(() => true)

  state: RecordingState = 'inactive'
  mimeType: string
  ondataavailable: ((event: BlobEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  onstop: (() => void) | null = null
  start = vi.fn(() => {
    this.state = 'recording'
  })
  stop = vi.fn(() => {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['voice'], { type: this.mimeType }) } as BlobEvent)
    this.onstop?.()
  })

  constructor(readonly stream: MediaStream, options?: MediaRecorderOptions) {
    this.mimeType = options?.mimeType || 'audio/webm'
    FakeMediaRecorder.instances.push(this)
  }
}

function installBrowserRecognition() {
  Object.defineProperty(window, 'webkitSpeechRecognition', {
    configurable: true,
    value: FakeRecognition,
  })
}

function removeBrowserRecognition() {
  Object.defineProperty(window, 'webkitSpeechRecognition', {
    configurable: true,
    value: undefined,
  })
  Object.defineProperty(window, 'SpeechRecognition', {
    configurable: true,
    value: undefined,
  })
}

beforeEach(() => {
  FakeRecognition.instances = []
  installBrowserRecognition()
})

afterEach(() => {
  removeBrowserRecognition()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('speech input helpers', () => {
  it('turns browser permission failures into an actionable message', () => {
    expect(describeSpeechInputError({ name: 'NotAllowedError' })).toContain('Allow microphone access')
    expect(describeSpeechInputError({ error: 'not-allowed' })).toContain('site settings')
  })

  it('distinguishes missing and busy microphones', () => {
    expect(describeSpeechInputError({ name: 'NotFoundError' })).toContain('No working microphone')
    expect(describeSpeechInputError({ name: 'NotReadableError' })).toContain('busy or unavailable')
  })

  it('preserves useful errors returned by a remote transcription service', () => {
    expect(describeSpeechInputError(new Error('ElevenLabs is not configured.'))).toBe(
      'ElevenLabs is not configured.',
    )
  })

  it('explains when a recording exceeds the production upload limit', () => {
    expect(describeSpeechInputError('audio-too-large')).toContain('too large to send')
  })

  it('combines finalized and interim recognition without whitespace churn', () => {
    expect(mergeSpeechSegments('  I suspect  ', '  Mara   today ')).toBe('I suspect Mara today')
  })

  it('starts browser recognition from the click without opening a throwaway media stream', () => {
    const getUserMedia = vi.fn()
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    })
    const onTranscript = vi.fn()
    const { result } = renderHook(() => useSpeechInput(onTranscript))

    act(() => {
      void result.current.start()
    })

    expect(FakeRecognition.instances).toHaveLength(1)
    expect(FakeRecognition.instances[0].start).toHaveBeenCalledOnce()
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(result.current.status).toBe('requesting-permission')

    act(() => {
      FakeRecognition.instances[0].onstart?.()
    })

    expect(result.current.status).toBe('listening')

    act(() => {
      FakeRecognition.instances[0].onresult?.({
        resultIndex: 0,
        results: [{ 0: { transcript: 'June is suspicious' }, isFinal: true }],
      })
    })

    expect(onTranscript).toHaveBeenLastCalledWith('June is suspicious')
  })

  it('supports browser recognition even when getUserMedia is not separately exposed', () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: undefined,
    })

    const { result } = renderHook(() => useSpeechInput(vi.fn()))

    expect(result.current.browserRecognitionSupported).toBe(true)
    expect(result.current.supported).toBe(true)
  })

  it('does not claim to be listening until the browser confirms recognition started', () => {
    const { result } = renderHook(() => useSpeechInput(vi.fn()))

    act(() => {
      void result.current.start()
    })
    expect(result.current.listening).toBe(false)

    act(() => {
      FakeRecognition.instances[0].onstart?.()
    })
    expect(result.current.listening).toBe(true)
  })

  it('surfaces a useful error when recognition ends without hearing speech', () => {
    const { result } = renderHook(() => useSpeechInput(vi.fn()))

    act(() => {
      void result.current.start()
      FakeRecognition.instances[0].onstart?.()
      FakeRecognition.instances[0].onend?.()
    })

    expect(result.current.status).toBe('error')
    expect(result.current.error).toContain('No speech was detected')
  })

  it('clears a browser error so the microphone can be tried again', () => {
    const { result } = renderHook(() => useSpeechInput(vi.fn()))

    act(() => {
      void result.current.start()
      FakeRecognition.instances[0].onerror?.({ error: 'not-allowed' })
    })
    expect(result.current.error).toContain('Allow microphone access')

    act(() => {
      void result.current.start()
    })
    expect(FakeRecognition.instances).toHaveLength(2)
    expect(FakeRecognition.instances[1].start).toHaveBeenCalledOnce()
  })

  it('uses one live stream for the ElevenLabs recording path', async () => {
    removeBrowserRecognition()
    FakeMediaRecorder.instances = []
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
    const stopTrack = vi.fn()
    const stream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream
    const getUserMedia = vi.fn().mockResolvedValue(stream)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    })
    const transcribe = vi.fn().mockResolvedValue('Theo changed his story')
    const onTranscript = vi.fn()
    const { result } = renderHook(() =>
      useSpeechInput(onTranscript, { transcribe, preferRemote: true }),
    )

    await act(async () => {
      await result.current.start()
    })

    expect(getUserMedia).toHaveBeenCalledOnce()
    expect(FakeMediaRecorder.instances).toHaveLength(1)
    expect(FakeMediaRecorder.instances[0].stream).toBe(stream)
    expect(result.current.mode).toBe('remote')
    expect(result.current.status).toBe('listening')

    await act(async () => {
      result.current.stop()
      await Promise.resolve()
    })

    expect(transcribe).toHaveBeenCalledOnce()
    expect(onTranscript).toHaveBeenCalledWith('Theo changed his story')
    expect(stopTrack).toHaveBeenCalledOnce()
    expect(result.current.status).toBe('idle')
  })
})
