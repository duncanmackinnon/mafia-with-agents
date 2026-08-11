// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { speakGuideLine, speakGuideOpening } from './elevenlabs'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Guide audio playback', () => {
  it('starts the 12-player opening synchronously and reuses that unlocked player for later coaching', async () => {
    const audio = {
      currentTime: 0,
      onended: null as (() => void) | null,
      onerror: null as (() => void) | null,
      onplaying: null as (() => void) | null,
      pause: vi.fn(),
      play: vi.fn(() => Promise.resolve()),
      load: vi.fn(),
      preload: '',
      src: '',
    }
    const AudioMock = vi.fn(function AudioMock() {
      return audio
    })
    vi.stubGlobal('Audio', AudioMock)

    const onPlaybackStart = vi.fn()
    const opening = speakGuideOpening(12, 'elevenlabs', onPlaybackStart)

    expect(AudioMock).toHaveBeenCalledTimes(1)
    expect(audio.src).toBe('/api/elevenlabs/guide-speech?playerCount=12')
    expect(audio.play).toHaveBeenCalledTimes(1)

    audio.onplaying?.()
    expect(onPlaybackStart).toHaveBeenCalledTimes(1)
    audio.onended?.()
    await expect(opening).resolves.toEqual({ played: true, source: 'elevenlabs' })

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      new Blob(['guide audio'], { type: 'audio/mpeg' }),
      { status: 200, headers: { 'content-type': 'audio/mpeg' } },
    ))
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:guide-line')
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)

    const laterCue = speakGuideLine('Now join the live table.', 'elevenlabs')
    await vi.waitFor(() => expect(audio.play).toHaveBeenCalledTimes(2))

    expect(AudioMock).toHaveBeenCalledTimes(1)
    expect(audio.src).toBe('blob:guide-line')
    audio.onended?.()
    await expect(laterCue).resolves.toEqual({ played: true, source: 'elevenlabs' })
    expect(createObjectUrl).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:guide-line')

    vi.useFakeTimers()
    const blockedOpening = speakGuideOpening(6, 'elevenlabs')
    await vi.advanceTimersByTimeAsync(8_000)
    await expect(blockedOpening).resolves.toEqual({
      played: false,
      source: 'silent',
      error: 'The browser did not allow the Guide audio to start.',
    })
  })
})
