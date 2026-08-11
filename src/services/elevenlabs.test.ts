import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PERSONAS } from '../domain/roster'
import {
  assignAvailableElevenLabsVoices,
  getElevenLabsAgentTurn,
  getElevenLabsLiveSession,
  guideOpeningSpeechUrl,
  speakGuideOpening,
  speakGuideLine,
} from './elevenlabs'

afterEach(() => vi.restoreAllMocks())

describe('ElevenLabs Agent adapter', () => {
  it('sends an automatic route and never accepts a browser-selected Agent or LLM ID', async () => {
    const controller = new AbortController()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ text: 'My read is still moving.', llmModel: 'gemini-2.5-flash' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))

    const result = await getElevenLabsAgentTurn({
      systemPrompt: 'A sufficiently long private system prompt for this isolated seat.',
      userText: 'Take one public turn.',
      route: {
        gameSeed: 117,
        seatId: 'june',
        seatIds: ['mara', 'theo', 'june', 'elias', 'rook'],
        personalityId: 'empath:calibrated:bridge-builder',
      },
      temperature: 0.63,
      signal: controller.signal,
    })

    const [, init] = fetchMock.mock.calls[0]
    const payload = JSON.parse(String(init?.body))
    expect(payload.route).toEqual(expect.objectContaining({ gameSeed: 117, seatId: 'june' }))
    expect(payload.temperature).toBe(0.63)
    expect(init?.signal).toBe(controller.signal)
    expect(payload).not.toHaveProperty('agentId')
    expect(payload).not.toHaveProperty('llmModel')
    expect(result).toEqual({ text: 'My read is still moving.', llmModel: 'gemini-2.5-flash' })
  })

  it('assigns distinct available voices to every empty NPC seat', () => {
    const voices = DEFAULT_PERSONAS.map((persona, index) => ({
      voice_id: `voice-${index}`,
      name: `Studio Voice ${index}`,
      labels: { gender: persona.voice.browserHint },
    }))

    const assigned = assignAvailableElevenLabsVoices(DEFAULT_PERSONAS, voices)

    expect(assigned.every((persona) => persona.voice.voiceId)).toBe(true)
    expect(new Set(assigned.map((persona) => persona.voice.voiceId)).size).toBe(DEFAULT_PERSONAS.length)
  })

  it('requests a short-lived browser session without exposing an Agent ID or API key', async () => {
    const controller = new AbortController()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({
        conversationToken: 'short-lived-token',
        conversationId: 'conversation-1',
        llmModel: 'gemini-2.5-flash',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))

    const result = await getElevenLabsLiveSession({
      gameSeed: 117,
      seatId: 'june',
      seatIds: ['mara', 'theo', 'june', 'elias', 'rook'],
      personalityId: 'empath:calibrated:bridge-builder',
    }, controller.signal)

    const [, init] = fetchMock.mock.calls[0]
    const payload = JSON.parse(String(init?.body))
    expect(fetchMock.mock.calls[0][0]).toBe('/api/elevenlabs/live-session')
    expect(payload.route).toEqual(expect.objectContaining({ gameSeed: 117, seatId: 'june' }))
    expect(payload).not.toHaveProperty('agentId')
    expect(payload).not.toHaveProperty('apiKey')
    expect(init?.signal).toBe(controller.signal)
    expect(result).toEqual({
      conversationToken: 'short-lived-token',
      conversationId: 'conversation-1',
      llmModel: 'gemini-2.5-flash',
    })
  })

  it('requests guide speech with text only and leaves a failed cue silent', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ error: 'guide voice unavailable' }),
      { status: 503, headers: { 'content-type': 'application/json' } },
    ))

    const result = await speakGuideLine('First, here is how the game works.', 'elevenlabs')

    expect(fetchMock).toHaveBeenCalledWith('/api/elevenlabs/guide-speech', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'First, here is how the game works.' }),
    })
    expect(result).toEqual({
      played: false,
      source: 'silent',
      error: 'guide voice unavailable',
    })
  })

  it('does not request guide audio in silent mode', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')

    await expect(speakGuideLine('Visual coach mark only.', 'silent')).resolves.toEqual({
      played: false,
      source: 'silent',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('uses a cacheable GET URL for the fixed opening and stays silent in text mode', async () => {
    expect(guideOpeningSpeechUrl(6)).toBe('/api/elevenlabs/guide-speech?playerCount=6')
    expect(guideOpeningSpeechUrl(12)).toBe('/api/elevenlabs/guide-speech?playerCount=12')
    await expect(speakGuideOpening(12, 'silent')).resolves.toEqual({
      played: false,
      source: 'silent',
    })
  })
})
