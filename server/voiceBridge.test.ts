import { createServer, type Server } from 'node:http'
import { setTimeout as pause } from 'node:timers/promises'
import express from 'express'
import { WebSocket } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RoomSnapshot } from '../src/shared/rooms.js'
import { createVoiceBridge, type SpeechDispatch, type VoiceBridgeOptions, type VoiceHost } from './voiceBridge.js'

type Message = Record<string, unknown>
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.useRealTimers() })
async function until(predicate: () => boolean) { for (let attempt = 0; attempt < 500 && !predicate(); attempt++) await pause(2); expect(predicate()).toBe(true) }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((yes) => { resolve = yes }); return { promise, resolve } }

async function fixture(options: Partial<VoiceBridgeOptions> = {}, connect = true, workerAuthExtra: Record<string, unknown> = { channels: true }) {
  const snapshot = {
    room: { id: 'room', gameId: 'game', phaseId: 'discussion-1', phase: 'discussion', budget: { mode: 'enhanced' }, voice: { enabled: true }, seats: [
      { id: 'alice', isHuman: true, alive: true, controller: 'human' }, { id: 'bob', isHuman: true, alive: true, controller: 'human' }, { id: 'dead', isHuman: true, alive: false, controller: 'human' },
    ] }, self: { seatId: 'alice' },
  } as RoomSnapshot
  let sequence = 0
  const host = {
    authorize: vi.fn<VoiceHost['authorize']>(async () => ({ seatId: 'alice', snapshot })),
    handleVoiceEvent: vi.fn(async () => true),
    reserveVoiceCost: vi.fn(async () => ({ reservationId: `receipt-${++sequence}` })),
    settleVoiceCost: vi.fn(async () => {}),
    degradeRoom: vi.fn(async () => {}),
  }
  const client = { updateParticipant: vi.fn(async () => ({})), deleteRoom: vi.fn(async () => {}) }
  const bridge = createVoiceBridge({ enabled: true, livekitUrl: 'wss://example.invalid', apiKey: 'test-key', apiSecret: 'test-secret-that-is-long-enough-for-signing', workerSecret: 'test-worker-secret-32-characters-long', verifiedRates: true, mediaMicrosPerParticipantMinute: 10, sttMicrosPerSecond: 109, ttsMicrosPerCharacter: 50, client: client as unknown as VoiceBridgeOptions['client'], ...options })
  bridge.setHost(host as unknown as VoiceHost)
  const app = express(); app.use('/api', bridge.router)
  const server: Server = createServer(app); bridge.attach(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const base = `http://127.0.0.1:${address.port}`
  let peer: WebSocket | undefined
  const messages: Message[] = []
  cleanups.push(async () => { peer?.terminate(); await bridge.close(); server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())) })
  if (connect) {
    peer = new WebSocket(`${base.replace('http', 'ws')}/api/voice/worker/socket`)
    peer.on('message', (raw) => messages.push(JSON.parse(String(raw))))
    await new Promise<void>((resolve, reject) => { peer!.once('open', resolve); peer!.once('error', reject) })
    peer.send(JSON.stringify({ type: 'auth', secret: 'test-worker-secret-32-characters-long', ...workerAuthExtra }))
    await until(() => messages.some((message) => message.type === 'ready'))
  }
  const send = (message: Message) => peer!.send(JSON.stringify({ code: 'ROOM', gameId: 'game', phaseId: 'discussion-1', ...message }))
  const join = (code = 'ROOM', body?: Record<string, unknown>) => fetch(`${base}/api/rooms/${code}/voice-token`, {
    method: 'POST',
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
  const speech: SpeechDispatch = { code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'discussion-1', utteranceId: 'speech-1', seatId: 'bot', text: 'I want evidence.', voiceId: 'testvoice' }
  return { bridge, host, client, peer, messages, send, join, speech, snapshot }
}

describe('shared voice bridge with local sockets and no provider calls', () => {
  it('does not offer shared voice without a connected trusted worker', async () => {
    const { join, host, bridge } = await fixture({}, false)
    expect(bridge.available()).toBe(false)
    expect((await join()).status).toBe(503)
    expect(host.reserveVoiceCost).not.toHaveBeenCalled()
  })
  it('creates one funded media room for concurrent joins and grants human microphone access only after webhook review', async () => {
    const { join, host, messages } = await fixture()
    const responses = await Promise.all([join(), join()])
    const payload = await responses[0].json() as { token: string }
    const jwt = JSON.parse(Buffer.from(payload.token.split('.')[1], 'base64url').toString())
    expect(jwt.video).toMatchObject({ canPublish: false, canSubscribe: true, canPublishData: false, canPublishSources: ['microphone'] })
    expect(jwt.exp - Math.floor(Date.now() / 1000)).toBeGreaterThan(0)
    expect(jwt.exp - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(120)
    expect(host.reserveVoiceCost).toHaveBeenCalledOnce()
    await until(() => messages.some((message) => message.type === 'room.start'))
    const start = messages.find((message) => message.type === 'room.start')!
    const workerJwt = JSON.parse(Buffer.from(String(start.token).split('.')[1], 'base64url').toString())
    expect(workerJwt.video.canPublish).toBe(true)
    expect(start.allowedSeatIds).toEqual(['alice', 'bob'])
    expect(start.leaseUntil).toBeGreaterThan(Date.now())
  })
  it('admits only identity- and phase-bound STT leases of at most ten seconds', async () => {
    const { join, host, send, messages } = await fixture()
    await join()
    send({ type: 'reserve', seatId: 'dead', requestId: 'dead-request', seconds: 10 })
    send({ type: 'reserve', seatId: 'alice', phaseId: 'night', requestId: 'stale-request', seconds: 10 })
    await until(() => messages.filter((message) => message.type === 'reservation').length === 2)
    expect(host.reserveVoiceCost).toHaveBeenCalledOnce()
    send({ type: 'reserve', seatId: 'alice', requestId: 'valid-request', seconds: 1000, purpose: 'essential' })
    await until(() => messages.some((message) => message.requestId === 'valid-request'))
    expect(host.reserveVoiceCost).toHaveBeenLastCalledWith('ROOM', 'game', 1090, 'stt:alice:valid-request')
  })
  it('settles only server-issued receipt maxima and ignores forged model receipt IDs', async () => {
    const { join, host, send, messages } = await fixture()
    await join()
    send({ type: 'reserve', seatId: 'alice', requestId: 'valid', seconds: 10 })
    await until(() => messages.some((message) => message.requestId === 'valid'))
    const receipt = messages.find((message) => message.requestId === 'valid')!.reservation as { reservationId: string }
    send({ type: 'settle', reservationId: 'made-up-model-cost', maximumMicros: 0, confirmed: true })
    send({ type: 'settle', reservationId: receipt.reservationId, maximumMicros: 0, confirmed: true })
    await until(() => host.settleVoiceCost.mock.calls.length === 2)
    expect(host.settleVoiceCost).toHaveBeenLastCalledWith('ROOM', 'game', receipt.reservationId, 1090)
  })
  it('keeps equal reservation IDs from different rooms isolated', async () => {
    const { join, host, bridge, speech, send } = await fixture()
    await join()
    host.authorize.mockImplementationOnce(async () => ({ seatId: 'alice', snapshot: { room: { id: 'second-room', gameId: 'second-game', phaseId: 'discussion-1', phase: 'discussion', budget: { mode: 'enhanced' }, voice: { enabled: true }, seats: [{ id: 'alice', isHuman: true, alive: true, controller: 'human' }] }, self: {} } as RoomSnapshot }))
    await join('SECOND')
    host.reserveVoiceCost.mockResolvedValue({ reservationId: 'cost-1' })
    await bridge.onSpeech(speech)
    await bridge.onSpeech({ ...speech, code: 'SECOND', gameId: 'second-game', utteranceId: 'speech-2', text: 'Different line.' })
    send({ type: 'settle', reservationId: 'cost-1', confirmed: true })
    send({ type: 'settle', code: 'SECOND', gameId: 'second-game', reservationId: 'cost-1', confirmed: true })
    await until(() => host.settleVoiceCost.mock.calls.length === 4)
    expect(host.settleVoiceCost).toHaveBeenCalledWith('ROOM', 'game', 'cost-1', (speech.text.length + 2) * 50)
    expect(host.settleVoiceCost).toHaveBeenCalledWith('SECOND', 'second-game', 'cost-1', ('Different line.'.length + 2) * 50)
  })
  it('cancels speech while admission is pending and refunds it before any text reaches TTS', async () => {
    const { join, host, bridge, messages, speech } = await fixture()
    await join()
    const pending = deferred<{ reservationId: string }>()
    host.reserveVoiceCost.mockImplementationOnce(() => pending.promise)
    const work = bridge.onSpeech(speech)
    await until(() => host.reserveVoiceCost.mock.calls.length === 2)
    bridge.onSpeechCancelled({ code: 'ROOM', utteranceId: speech.utteranceId })
    pending.resolve({ reservationId: 'late-speech-cost' })
    await work
    expect(messages.some((message) => message.type === 'speak')).toBe(false)
    expect(host.settleVoiceCost).toHaveBeenCalledWith('ROOM', 'game', 'late-speech-cost', 0)
    expect(host.handleVoiceEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'playback-ended', text: '' }))
  })
  it('reserves the provider trailing space and prewarms without submitting text', async () => {
    const { join, host, bridge, messages, speech } = await fixture()
    await join()
    bridge.warmVoice({ code: 'ROOM', gameId: 'game', phaseId: 'discussion-1', voiceId: 'nextvoice' })
    await bridge.onSpeech(speech)
    await until(() => messages.some((message) => message.type === 'speak'))
    expect(messages.find((message) => message.type === 'warm')).not.toHaveProperty('text')
    expect(host.reserveVoiceCost).toHaveBeenLastCalledWith('ROOM', 'game', (Array.from(speech.text).length + 2) * 50, `tts:${speech.utteranceId}`)
  })
  it('keeps simultaneous humans attributed to separate authorized seats', async () => {
    const { join, send, host } = await fixture()
    await join()
    for (const seatId of ['alice', 'bob', 'dead']) send({ type: 'event', event: { code: 'ROOM', gameId: 'game', phaseId: 'discussion-1', type: 'human-speaking', seatId, speaking: true } })
    await until(() => host.handleVoiceEvent.mock.calls.length === 2)
    expect(host.handleVoiceEvent.mock.calls.map((call) => (call as unknown as [Record<string, unknown>])[0].seatId)).toEqual(['alice', 'bob'])
  })
  it('forwards only the approved played prefix for the actual utterance and seat', async () => {
    const { join, send, host, bridge, speech } = await fixture()
    await join(); await bridge.onSpeech(speech)
    const event = { code: 'ROOM', gameId: 'game', phaseId: 'discussion-1', type: 'playback-ended', seatId: 'bot', utteranceId: speech.utteranceId }
    send({ type: 'event', event: { ...event, text: 'I am the Sheriff.' } })
    send({ type: 'event', event: { ...event, text: 'I want' } })
    await until(() => host.handleVoiceEvent.mock.calls.length === 1)
    expect(host.handleVoiceEvent).toHaveBeenCalledWith({ ...event, text: 'I want' })
  })
  it('keeps transient human and played-prefix captions separate from final transcript events', async () => {
    const { join, send, host, bridge, speech } = await fixture()
    await join(); await bridge.onSpeech(speech)
    send({ type: 'event', event: { code: 'ROOM', gameId: 'game', phaseId: 'discussion-1', type: 'human-caption', seatId: 'alice', text: 'An unfinished thought' } })
    send({ type: 'event', event: { code: 'ROOM', gameId: 'game', phaseId: 'discussion-1', type: 'playback-progress', seatId: 'bot', utteranceId: speech.utteranceId, text: 'I want' } })
    send({ type: 'event', event: { code: 'ROOM', gameId: 'game', phaseId: 'discussion-1', type: 'playback-ended', seatId: 'bot', utteranceId: speech.utteranceId, text: speech.text } })
    await until(() => host.handleVoiceEvent.mock.calls.length === 3)
    expect(host.handleVoiceEvent.mock.calls.map((call) => (call as unknown as [Record<string, unknown>])[0].type)).toEqual(['human-caption', 'playback-progress', 'playback-ended'])
  })
  it('stops media and clears pending speech if permission changes cannot be enforced', async () => {
    const { join, bridge, client, host, speech, messages } = await fixture()
    await join(); await bridge.onSpeech(speech)
    client.updateParticipant.mockRejectedValueOnce(new Error('Control API unavailable'))
    await bridge.onMediaPermissions({ code: 'ROOM', gameId: 'game', phaseId: 'night', publishSeatIds: [] })
    expect(client.deleteRoom).toHaveBeenCalled()
    expect(host.degradeRoom).toHaveBeenCalledWith('ROOM', 'game', expect.stringContaining('permissions'))
    expect(host.handleVoiceEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'playback-ended', text: '' }))
    await until(() => messages.some((message) => message.type === 'room.stop'))
  })
  it('serializes microphone grants and revocations with the shared media mutex', async () => {
    const { join, bridge, client } = await fixture()
    await join()
    const pending = deferred<object>()
    client.updateParticipant.mockImplementationOnce(() => pending.promise)
    const grant = bridge.onMediaPermissions({ code: 'ROOM', gameId: 'game', phaseId: 'discussion-1', publishSeatIds: ['alice'] })
    await until(() => client.updateParticipant.mock.calls.length === 1)
    const revoke = bridge.onMediaPermissions({ code: 'ROOM', gameId: 'game', phaseId: 'night', publishSeatIds: [] })
    await pause(5)
    expect(client.updateParticipant).toHaveBeenCalledOnce()
    pending.resolve({}); await Promise.all([grant, revoke])
    expect(client.updateParticipant).toHaveBeenLastCalledWith('mafia-room-game', 'alice', undefined, expect.objectContaining({ canPublish: false }))
  })
  it('ignores only a participant already gone from LiveKit during permission changes', async () => {
    const { join, bridge, client, host } = await fixture()
    await join()
    client.updateParticipant.mockRejectedValueOnce({ code: 'not_found' })
    await bridge.onMediaPermissions({ code: 'ROOM', gameId: 'game', phaseId: 'night', publishSeatIds: [] })
    expect(client.deleteRoom).not.toHaveBeenCalled()
    expect(host.degradeRoom).not.toHaveBeenCalled()
  })
  it('a disconnected worker clears floor state and retains unknown paid work conservatively', async () => {
    const { join, bridge, peer, host, speech } = await fixture()
    await join(); await bridge.onSpeech(speech)
    peer!.terminate()
    await until(() => host.degradeRoom.mock.calls.length > 0)
    expect(bridge.available()).toBe(false)
    expect(host.handleVoiceEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'playback-ended', text: '' }))
    expect(host.settleVoiceCost).toHaveBeenCalledWith('ROOM', 'game', 'receipt-2')
  })
  it('does not extend the media lease while a renewal admission is stalled', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const { join, host, client } = await fixture()
    await join()
    const pending = deferred<{ reservationId: string }>()
    host.reserveVoiceCost.mockImplementationOnce(() => pending.promise)
    await vi.advanceTimersByTimeAsync(20_000)
    await pause(5)
    expect(host.reserveVoiceCost.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(client.deleteRoom).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    await until(() => client.deleteRoom.mock.calls.length > 0)
    pending.resolve({ reservationId: 'too-late' })
    await until(() => host.settleVoiceCost.mock.calls.some((call) => (call as unknown[])[2] === 'too-late'))
    expect(host.settleVoiceCost).toHaveBeenCalledWith('ROOM', 'game', 'too-late', 0)
  })
  it('isolates the private Mafia night audio channel, blocks non-Mafia tokens, and closes Mafia media at dawn', async () => {
    const { join, host, bridge, client, messages, send, snapshot } = await fixture()
    await join()
    await until(() => messages.some((message) => message.type === 'room.start' && message.channel === 'public'))

    // Non-night / non-Mafia requests for the Mafia channel are rejected with 403 and spend nothing.
    const reservesBefore = host.reserveVoiceCost.mock.calls.length
    expect((await join('ROOM', { channel: 'mafia' })).status).toBe(403)
    expect(host.reserveVoiceCost).toHaveBeenCalledTimes(reservesBefore)

    // Enter night with Alice as living Mafia and Bob as living Town.
    snapshot.room.phase = 'night'
    snapshot.room.phaseId = 'game:3'
    snapshot.self = {
      seatId: 'alice', role: 'mafia', teammates: [{ id: 'bot-mafia', name: 'Mara' }], investigations: [],
      legalTargetIds: ['bob'], submitted: false, roleAcknowledged: true, mafiaMessages: [],
      capabilities: { ready: false, start: false, acknowledge: false, speak: false, vote: false, night: true, mafiaChat: true, rematch: false },
    }
    await bridge.onMediaPermissions({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:3', publishSeatIds: [], mafiaPublishSeatIds: ['alice'] })
    await until(() => messages.some((message) => message.type === 'room.start' && message.channel === 'mafia'))
    const mafiaStart = messages.find((message) => message.type === 'room.start' && message.channel === 'mafia')!
    expect(mafiaStart.roomName).toBe('mafia-room-game-mafia-game_3')
    expect(mafiaStart.allowedSeatIds).toEqual(['alice'])

    const mafiaJoin = await join('ROOM', { channel: 'mafia' })
    expect(mafiaJoin.status).toBe(200)
    const mafiaPayload = await mafiaJoin.json() as { token: string; channel: string }
    expect(mafiaPayload.channel).toBe('mafia')
    const mafiaJwt = JSON.parse(Buffer.from(mafiaPayload.token.split('.')[1], 'base64url').toString())
    expect(mafiaJwt.video.room).toBe('mafia-room-game-mafia-game_3')
    expect(mafiaJwt.video.canPublish).toBe(false)

    // Worker STT and human transcript events on Mafia channel are accepted for Alice and rejected for Bob.
    send({ type: 'reserve', channel: 'mafia', phaseId: 'game:3', seatId: 'bob', requestId: 'bob-mafia', seconds: 10 })
    send({ type: 'reserve', channel: 'mafia', phaseId: 'game:3', seatId: 'alice', requestId: 'alice-mafia', seconds: 10 })
    await until(() => messages.some((message) => message.requestId === 'alice-mafia'))
    expect(messages.find((message) => message.requestId === 'bob-mafia')?.reservation).toBeNull()
    expect(messages.find((message) => message.requestId === 'alice-mafia')?.reservation).toBeTruthy()

    send({ type: 'event', channel: 'mafia', phaseId: 'game:3', event: { code: 'ROOM', channel: 'mafia', gameId: 'game', phaseId: 'game:3', type: 'human-transcript', seatId: 'alice', text: 'Let us target Bob.' } })
    await until(() => host.handleVoiceEvent.mock.calls.some((call) => (call as unknown as [Record<string, unknown>])[0].channel === 'mafia'))
    expect(host.handleVoiceEvent).toHaveBeenCalledWith(expect.objectContaining({ channel: 'mafia', seatId: 'alice', text: 'Let us target Bob.' }))

    // Agent speech on the Mafia channel routes to the Mafia LiveKit worker channel.
    await bridge.onSpeech({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:3', utteranceId: 'mafia-line-1', seatId: 'bot-mafia', text: 'Bob works for me.', voiceId: 'testvoice', channel: 'mafia' })
    await until(() => messages.some((message) => message.type === 'speak' && message.channel === 'mafia'))

    // Transition to dawn closes and deletes only the private Mafia room while keeping the public room alive.
    await bridge.onMediaPermissions({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:4', publishSeatIds: [], mafiaPublishSeatIds: [] })
    await until(() => messages.some((message) => message.type === 'room.stop' && message.channel === 'mafia'))
    expect(client.deleteRoom).toHaveBeenCalledWith('mafia-room-game-mafia-game_3')
    expect(client.deleteRoom).not.toHaveBeenCalledWith('mafia-room-game')
  })

  it('keeps public Day 1 voice alive when deleting an already-closed Mafia room returns 404 or Mafia worker fails', async () => {
    const { join, host, bridge, client, messages, send, snapshot } = await fixture()
    await join()
    await until(() => messages.some((message) => message.type === 'room.start' && message.channel === 'public'))

    snapshot.room.phase = 'night'
    snapshot.room.phaseId = 'game:3'
    snapshot.self = {
      seatId: 'alice', role: 'mafia', teammates: [{ id: 'bot-mafia', name: 'Mara' }], investigations: [],
      legalTargetIds: ['bob'], submitted: false, roleAcknowledged: true, mafiaMessages: [],
      capabilities: { ready: false, start: false, acknowledge: false, speak: false, vote: false, night: true, mafiaChat: true, rematch: false },
    }
    await bridge.onMediaPermissions({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:3', publishSeatIds: [], mafiaPublishSeatIds: ['alice'] })
    await until(() => messages.some((message) => message.type === 'room.start' && message.channel === 'mafia'))

    // Simulate LiveKit returning 404 because the empty Mafia room was already closed before deleteRoom ran.
    client.deleteRoom.mockRejectedValueOnce({ code: 'not_found', status: 404 })
    await bridge.onMediaPermissions({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:4', publishSeatIds: [], mafiaPublishSeatIds: [] })
    expect(host.degradeRoom).not.toHaveBeenCalled()

    // Day 1 Discussion still routes public permissions and agent speech normally.
    await bridge.onMediaPermissions({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:5', publishSeatIds: ['alice', 'bob'], mafiaPublishSeatIds: [] })
    await bridge.onSpeech({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:5', utteranceId: 'day1-line', seatId: 'bot', text: 'Day one begins.', voiceId: 'testvoice' })
    await until(() => messages.some((message) => message.type === 'speak' && message.phaseId === 'game:5' && message.channel === 'public'))

    // A Mafia worker failure on Night 2 isolates to the Mafia channel and does not degrade the public room.
    await bridge.onMediaPermissions({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:6', publishSeatIds: [], mafiaPublishSeatIds: ['alice'] })
    await until(() => messages.some((message) => message.type === 'room.start' && message.channel === 'mafia' && message.phaseId === 'game:6'))
    client.deleteRoom.mockRejectedValueOnce({ code: 'not_found', status: 404 })
    send({ type: 'failure', channel: 'mafia', phaseId: 'game:6' })
    await until(() => messages.some((message) => message.type === 'room.stop' && message.channel === 'mafia' && messages.filter((m) => m.type === 'room.stop' && m.channel === 'mafia').length === 2))
    expect(host.degradeRoom).not.toHaveBeenCalled()
    await bridge.onMediaPermissions({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:7', publishSeatIds: ['alice'], mafiaPublishSeatIds: [] })
    await bridge.onSpeech({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:7', utteranceId: 'day2-line', seatId: 'bot', text: 'Still speaking on Day two.', voiceId: 'testvoice' })
    await until(() => messages.some((message) => message.type === 'speak' && message.phaseId === 'game:7' && message.channel === 'public'))
  })

  it('protects the public channel across Night 1 when connected to a legacy single-channel voice worker', async () => {
    const { join, host, bridge, messages, snapshot } = await fixture({}, true, {})
    await join()
    await until(() => messages.some((message) => message.type === 'room.start' && message.channel === 'public'))

    snapshot.room.phase = 'night'
    snapshot.room.phaseId = 'game:3'
    snapshot.self = {
      seatId: 'alice', role: 'mafia', teammates: [{ id: 'bot-mafia', name: 'Mara' }], investigations: [],
      legalTargetIds: ['bob'], submitted: false, roleAcknowledged: true, mafiaMessages: [],
      capabilities: { ready: false, start: false, acknowledge: false, speak: false, vote: false, night: true, mafiaChat: true, rematch: false },
    }
    await bridge.onMediaPermissions({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:3', publishSeatIds: [], mafiaPublishSeatIds: ['alice'] })
    expect((await join('ROOM', { channel: 'mafia' })).status).toBe(200)

    // Legacy worker never receives channel:'mafia' room.start/room.stop/cancel that would overwrite its public room.
    await bridge.onSpeech({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:3', utteranceId: 'mafia-text-fallback', seatId: 'bot-mafia', text: 'Let us target Bob.', voiceId: 'testvoice', channel: 'mafia' })
    expect(host.handleVoiceEvent).toHaveBeenCalledWith(expect.objectContaining({ utteranceId: 'mafia-text-fallback', type: 'playback-ended', text: 'Let us target Bob.' }))
    bridge.onSpeechCancelled({ code: 'ROOM', utteranceId: 'mafia-text-fallback', channel: 'mafia' })

    await bridge.onMediaPermissions({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:4', publishSeatIds: [], mafiaPublishSeatIds: [] })
    await bridge.onMediaPermissions({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:5', publishSeatIds: ['alice', 'bob'], mafiaPublishSeatIds: [] })
    await bridge.onSpeech({ code: 'ROOM', roomId: 'room', gameId: 'game', phaseId: 'game:5', utteranceId: 'day1-public', seatId: 'bot', text: 'Day one public voice.', voiceId: 'testvoice' })
    await until(() => messages.some((message) => message.type === 'speak' && message.utteranceId === 'day1-public'))

    expect(messages.some((message) => message.channel === 'mafia')).toBe(false)
    expect(messages.some((message) => message.type === 'room.stop')).toBe(false)
    expect(host.degradeRoom).not.toHaveBeenCalled()
  })
})
