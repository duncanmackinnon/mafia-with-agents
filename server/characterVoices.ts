import { ALL_PERSONAS } from '../src/domain/roster.js'

/** Character-to-voice assignment is server-owned, role-neutral, and stable for a match. */
export function createCharacterVoices(options: { apiKey?: string; pinnedIds?: string; fetch?: typeof fetch } = {}) {
  let loading: Promise<string[]> | undefined
  const apiKey = options.apiKey ?? process.env.ELEVENLABS_API_KEY
  const pinned = (options.pinnedIds ?? process.env.ELEVENLABS_CHARACTER_VOICE_IDS ?? '').split(',').map((id) => id.trim()).filter(Boolean)
  async function catalog() {
    if (!apiKey) throw new Error('Character voices require the ElevenLabs key on the coordinator.')
    const response = await (options.fetch ?? fetch)('https://api.elevenlabs.io/v2/voices?page_size=100', { headers: { 'xi-api-key': apiKey }, signal: AbortSignal.timeout(8_000) })
    if (!response.ok) throw new Error('Could not verify the ElevenLabs character voice catalog.')
    const data = await response.json() as { voices?: { voice_id?: string }[] }
    const available = [...new Set((data.voices ?? []).map((voice) => voice.voice_id ?? '').filter((id) => /^[A-Za-z0-9_-]{8,128}$/.test(id)))].sort()
    if (pinned.length) {
      if (pinned.length !== ALL_PERSONAS.length || new Set(pinned).size !== pinned.length || pinned.some((id) => !available.includes(id))) throw new Error('Configure eleven distinct character voice IDs available to this ElevenLabs account.')
      return pinned
    }
    if (available.length < ALL_PERSONAS.length) throw new Error('This account needs eleven available character voices before shared voice can start.')
    return available.slice(0, ALL_PERSONAS.length)
  }
  const prepare = () => loading ??= catalog().catch((error) => { loading = undefined; throw error })
  return {
    prepare,
    async forSeat(seatId: string) {
      const ids = await prepare()
      const personaIndex = ALL_PERSONAS.findIndex((persona) => seatId === persona.id || seatId === `agent-${persona.id}`)
      const proxyIndex = [...seatId].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 0) % ids.length
      return ids[personaIndex >= 0 ? personaIndex : proxyIndex]
    },
  }
}
