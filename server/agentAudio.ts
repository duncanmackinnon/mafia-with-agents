export interface PlayableAgentAudio {
  base64: string
  mimeType: 'audio/wav' | 'audio/mpeg'
}

function wavHeader(dataLength: number, sampleRate: number) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + dataLength, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(dataLength, 40)
  return header
}

/** Converts ElevenLabs Agent audio chunks into one browser-playable payload. */
export function makePlayableAgentAudio(
  base64Chunks: readonly string[],
  outputFormat: string,
): PlayableAgentAudio {
  const chunks = base64Chunks
    .filter(Boolean)
    .map((chunk) => Buffer.from(chunk, 'base64'))
    .filter((chunk) => chunk.length)
  if (!chunks.length) throw new Error('The voice Agent completed without audio.')

  const audio = Buffer.concat(chunks)
  const pcm = /^pcm_(\d+)$/.exec(outputFormat)
  if (pcm) {
    const sampleRate = Number(pcm[1])
    if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 96_000) {
      throw new Error(`Unsupported ElevenLabs PCM sample rate: ${outputFormat}.`)
    }
    return {
      base64: Buffer.concat([wavHeader(audio.length, sampleRate), audio]).toString('base64'),
      mimeType: 'audio/wav',
    }
  }

  if (outputFormat.startsWith('mp3_')) {
    return { base64: audio.toString('base64'), mimeType: 'audio/mpeg' }
  }

  throw new Error(`Unsupported ElevenLabs Agent audio format: ${outputFormat || 'unknown'}.`)
}
