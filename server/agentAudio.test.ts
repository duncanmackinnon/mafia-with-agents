import { describe, expect, it } from 'vitest'
import { makePlayableAgentAudio } from './agentAudio'

describe('ElevenLabs Agent audio packaging', () => {
  it('wraps streamed PCM chunks in a valid mono WAV file', () => {
    const first = Buffer.from([0, 0, 1, 0]).toString('base64')
    const second = Buffer.from([2, 0, 3, 0]).toString('base64')
    const result = makePlayableAgentAudio([first, second], 'pcm_16000')
    const wav = Buffer.from(result.base64, 'base64')

    expect(result.mimeType).toBe('audio/wav')
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE')
    expect(wav.readUInt32LE(24)).toBe(16_000)
    expect(wav.readUInt32LE(40)).toBe(8)
    expect([...wav.subarray(44)]).toEqual([0, 0, 1, 0, 2, 0, 3, 0])
  })

  it('passes concatenated MP3 chunks through without a WAV header', () => {
    const result = makePlayableAgentAudio([
      Buffer.from('first').toString('base64'),
      Buffer.from('second').toString('base64'),
    ], 'mp3_44100_128')

    expect(result.mimeType).toBe('audio/mpeg')
    expect(Buffer.from(result.base64, 'base64').toString()).toBe('firstsecond')
  })

  it('rejects missing or unsupported audio instead of returning a silent turn', () => {
    expect(() => makePlayableAgentAudio([], 'pcm_16000')).toThrow('without audio')
    expect(() => makePlayableAgentAudio(['YQ=='], 'ulaw_8000')).toThrow('Unsupported')
  })
})
