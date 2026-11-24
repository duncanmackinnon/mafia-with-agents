import express from 'express'
import { timingSafeEqual } from 'node:crypto'
import type { Server } from 'node:http'
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk'
import { WebSocket, WebSocketServer } from 'ws'
import type { RoomSnapshot } from '../src/shared/rooms.js'
import { isMissingMediaParticipant, withMediaRoomLock } from './mediaLock.js'

export interface VoiceEvent {
  code: string; gameId: string; phaseId: string
  type: 'human-speaking' | 'human-transcript' | 'human-caption' | 'playback-started' | 'playback-progress' | 'playback-ended'
  seatId?: string; text?: string; speaking?: boolean; utteranceId?: string
}
export interface VoiceHost {
  authorize(request: express.Request, code: string): Promise<{ seatId: string; snapshot: RoomSnapshot }>
  handleVoiceEvent(event: VoiceEvent): Promise<unknown>
  reserveVoiceCost(code: string, gameId: string, maximumMicros: number, reference: string): Promise<{ reservationId: string } | null>
  settleVoiceCost(code: string, gameId: string, id: string, chargedMicros?: number): Promise<unknown>
  degradeRoom(code: string, gameId: string, reason?: string): Promise<unknown>
}
export interface SpeechDispatch { code: string; roomId: string; gameId: string; phaseId: string; utteranceId: string; seatId: string; text: string; voiceId?: string }
interface MediaRoom { code: string; gameId: string; phaseId: string; roomName: string; allowed: string[]; participants: Set<string>; leaseUntil: number; renewing?: boolean; expiry?: ReturnType<typeof setTimeout> }
interface Receipt { id: string; code: string; gameId: string; maximumMicros: number; createdAt: number }
const receiptKey = (code: string, gameId: string, id: string) => `${code}:${gameId}:${id}`
export interface VoiceBridgeOptions {
  enabled?: boolean; livekitUrl?: string; apiKey?: string; apiSecret?: string; workerSecret?: string
  verifiedRates?: boolean; mediaMicrosPerParticipantMinute?: number; sttMicrosPerSecond?: number; ttsMicrosPerCharacter?: number
  client?: Pick<RoomServiceClient, 'updateParticipant' | 'deleteRoom'>
}

/** The media worker is trusted for audio only. It never receives hidden game state. */
export function createVoiceBridge(options: VoiceBridgeOptions = {}) {
  const router = express.Router()
  const url = options.livekitUrl || process.env.LIVEKIT_URL || ''
  const apiKey = options.apiKey || process.env.LIVEKIT_API_KEY || ''
  const apiSecret = options.apiSecret || process.env.LIVEKIT_API_SECRET || ''
  const workerSecret = options.workerSecret || process.env.VOICE_WORKER_SECRET || ''
  const rateVerified = options.verifiedRates ?? process.env.PROVIDER_RATES_VERIFIED === 'true'
  const mediaRate = options.mediaMicrosPerParticipantMinute ?? Number(process.env.LIVEKIT_MAX_MICROS_PER_PARTICIPANT_MINUTE || 0)
  const sttRate = options.sttMicrosPerSecond ?? Number(process.env.SCRIBE_MAX_MICROS_PER_SECOND || 0)
  const ttsRate = options.ttsMicrosPerCharacter ?? Number(process.env.TTS_MAX_MICROS_PER_CHARACTER || 0)
  const configured = Boolean((options.enabled ?? process.env.SHARED_VOICE_ENABLED === 'true') && url && apiKey && apiSecret && workerSecret.length >= 32 && rateVerified && [mediaRate, sttRate, ttsRate].every((rate) => Number.isFinite(rate) && rate > 0))
  const livekit = configured ? options.client ?? new RoomServiceClient(url.replace(/^ws/, 'http'), apiKey, apiSecret) : undefined
  const rooms = new Map<string, MediaRoom>()
  const initializing = new Map<string, Promise<MediaRoom>>()
  const receipts = new Map<string, Receipt>()
  const speeches = new Map<string, SpeechDispatch>()
  const cancelledSpeeches = new Map<string, string>()
  const attachments: { server: Server; sockets: WebSocketServer; upgrade: Parameters<Server['on']>[1] }[] = []
  let host: VoiceHost | undefined
  let worker: WebSocket | undefined
  let closed = false
  let lastPong = Date.now()
  const send = (value: unknown) => { if (worker?.readyState === WebSocket.OPEN) { worker.send(JSON.stringify(value)); return true } return false }
  const available = () => !closed && configured && worker?.readyState === WebSocket.OPEN
  const token = async (roomName: string, identity: string, publish: boolean) => {
    const access = new AccessToken(apiKey, apiSecret, { identity, ttl: '2m' })
    access.addGrant({ roomJoin: true, room: roomName, canPublish: publish, canSubscribe: true, canPublishData: false, canUpdateOwnMetadata: false, canPublishSources: [2] })
    return access.toJwt()
  }
  const stopRoom = async (code: string) => {
    const media = rooms.get(code)
    if (!media) return
    rooms.delete(code); clearTimeout(media.expiry); send({ type: 'room.stop', code })
    for (const [id, roomCode] of cancelledSpeeches) if (roomCode === code) cancelledSpeeches.delete(id)
    for (const [utteranceId, speech] of speeches) if (speech.code === code && speech.gameId === media.gameId) {
      speeches.delete(utteranceId)
      await host?.handleVoiceEvent({ ...speech, type: 'playback-ended', text: '' }).catch(() => undefined)
    }
    for (const receipt of receipts.values()) if (receipt.code === code && receipt.gameId === media.gameId) {
      await host?.settleVoiceCost(code, media.gameId, receipt.id).catch(() => undefined)
    }
    await livekit?.deleteRoom(media.roomName).catch(async () => { await host?.degradeRoom(code, media.gameId, 'Voice could not be closed cleanly. Shared voice is stopped; continue with text.') })
  }
  const failRoom = async (code: string, reason: string) => {
    const media = rooms.get(code)
    if (!media) return
    await stopRoom(code)
    await host?.degradeRoom(code, media.gameId, reason)
  }
  const armExpiry = (media: MediaRoom) => {
    clearTimeout(media.expiry)
    media.expiry = setTimeout(() => { if (rooms.get(media.code) === media) void failRoom(media.code, 'Voice spending could not be renewed. Continue with text.').catch(() => undefined) }, Math.max(0, media.leaseUntil - Date.now()))
    media.expiry.unref?.()
  }
  const authorize = async (request: express.Request) => {
    if (!host) throw new Error('Room service is not ready.')
    const origin = request.headers.origin
    const allowedOrigins = (process.env.ROOM_ALLOWED_ORIGINS || '').split(',').map((item) => item.trim())
    if (origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}` && !allowedOrigins.includes(origin)) throw new Error('This origin is not allowed.')
    const code = String(request.params.code).toUpperCase()
    const result = await host.authorize(request, code)
    if (!available()) throw new Error('Shared voice is not connected. You can continue with text.')
    if (!result.snapshot.room.voice.enabled || !result.snapshot.room.gameId || result.snapshot.room.budget.mode !== 'enhanced') throw new Error('Voice is unavailable for this game.')
    return { code, ...result }
  }
  router.post('/rooms/:code/voice-token', async (request, response) => {
    try {
      const { code, seatId, snapshot } = await authorize(request)
      const gameId = snapshot.room.gameId!
      let media = rooms.get(code)
      if (media && media.gameId !== gameId) { await stopRoom(code); media = undefined }
      if (!media) {
        let setup = initializing.get(code)
        if (!setup) {
          setup = (async () => {
        const reservation = await host!.reserveVoiceCost(code, gameId, Math.ceil(13 * mediaRate / 2), 'media:initial-30s')
        if (!reservation) throw new Error('Voice would exceed the remaining game budget.')
        if (!available()) { await host!.settleVoiceCost(code, gameId, reservation.reservationId, 0); throw new Error('The audio worker disconnected.') }
        await host!.settleVoiceCost(code, gameId, reservation.reservationId, Math.ceil(13 * mediaRate / 2))
        const created: MediaRoom = { code, gameId, phaseId: snapshot.room.phaseId, roomName: `mafia-${snapshot.room.id}-${gameId}`, allowed: snapshot.room.phase === 'discussion' ? snapshot.room.seats.filter((seat) => seat.isHuman && seat.alive && seat.controller === 'human').map((seat) => seat.id) : [], participants: new Set(), leaseUntil: Date.now() + 30_000 }
        rooms.set(code, created); armExpiry(created)
        const workerToken = await token(created.roomName, `ai-${gameId}`, true)
        if (!send({ type: 'room.start', code, gameId, phaseId: created.phaseId, roomName: created.roomName, url, token: workerToken, allowedSeatIds: created.allowed, leaseUntil: created.leaseUntil, sttRate, ttsRate })) {
          await failRoom(code, 'The audio worker disconnected. Continue with text.'); throw new Error('Shared voice disconnected.')
        }
        return created
          })().finally(() => initializing.delete(code))
          initializing.set(code, setup)
        }
        media = await setup
      }
      if (media.gameId !== gameId || rooms.get(code) !== media || !available()) throw new Error('This voice session is no longer current.')
      media.participants.add(seatId)
      // The signed LiveKit join webhook grants microphone access against fresh room authority.
      response.set('Cache-Control', 'no-store').json({ url, token: await token(media.roomName, seatId, false) })
    } catch (error) { response.status(503).json({ error: error instanceof Error ? error.message : 'Voice is unavailable.' }) }
  })

  const onMediaPermissions = async (event: { code: string; gameId: string | null; phaseId?: string; publishSeatIds: string[]; stopped?: boolean }) => {
    const media = rooms.get(event.code)
    if (!media) return
    await withMediaRoomLock(media.roomName, async () => {
      if (rooms.get(event.code) !== media) return
      if (event.gameId !== media.gameId || event.stopped) { await stopRoom(event.code); return }
      media.allowed = event.publishSeatIds
      if (event.phaseId) media.phaseId = event.phaseId
      send({ type: 'room.permissions', code: event.code, gameId: media.gameId, phaseId: media.phaseId, allowedSeatIds: media.allowed })
      try {
        await Promise.all([...media.participants].map(async (id) => {
          try { await livekit?.updateParticipant(media.roomName, id, undefined, { canSubscribe: true, canPublish: media.allowed.includes(id), canPublishData: false, canPublishSources: [2] }) }
          catch (error) { if (isMissingMediaParticipant(error)) media.participants.delete(id); else throw error }
        }))
      } catch { await failRoom(event.code, 'Microphone permissions could not be confirmed. Continue with text.') }
    })
  }
  const onSpeech = async (speech: SpeechDispatch) => {
    const media = rooms.get(speech.code)
    if (!host) return
    if (cancelledSpeeches.has(speech.utteranceId)) { await host.handleVoiceEvent({ ...speech, type: 'playback-ended', text: '' }); return }
    if (speeches.has(speech.utteranceId)) return
    if (!media || media.gameId !== speech.gameId || !available()) {
      // With no audio participants, this is an ordinary text turn, not invented playback.
      await host.handleVoiceEvent({ ...speech, type: 'playback-ended', text: speech.text })
      return
    }
    if (media.phaseId !== speech.phaseId) { await host.handleVoiceEvent({ ...speech, type: 'playback-ended', text: '' }); return }
    speeches.set(speech.utteranceId, speech)
    const maximum = Math.ceil((Array.from(speech.text).length + 2) * ttsRate)
    const reserved = await host.reserveVoiceCost(speech.code, speech.gameId, maximum, `tts:${speech.utteranceId}`)
    if (!reserved) { await failRoom(speech.code, 'Voice budget reached. Continue with text.'); return }
    const key = receiptKey(speech.code, speech.gameId, reserved.reservationId)
    receipts.set(key, { id: reserved.reservationId, code: speech.code, gameId: speech.gameId, maximumMicros: maximum, createdAt: Date.now() })
    if (rooms.get(speech.code) !== media || media.phaseId !== speech.phaseId || !available() || !speeches.has(speech.utteranceId) || cancelledSpeeches.has(speech.utteranceId)) {
      await host.settleVoiceCost(speech.code, speech.gameId, reserved.reservationId, 0); receipts.delete(key)
      speeches.delete(speech.utteranceId); cancelledSpeeches.delete(speech.utteranceId)
      await host.handleVoiceEvent({ ...speech, type: 'playback-ended', text: '' }); return
    }
    const voiceId = speech.voiceId || process.env.ELEVENLABS_DEFAULT_VOICE_ID || '21m00Tcm4TlvDq8ikWAM'
    if (!send({ type: 'speak', ...speech, voiceId, reservationId: reserved.reservationId, maximumMicros: maximum })) {
      await host.settleVoiceCost(speech.code, speech.gameId, reserved.reservationId, 0); receipts.delete(key)
      await failRoom(speech.code, 'The audio worker disconnected. Continue with text.')
    }
  }
  const onSpeechCancelled = (event: { code: string; utteranceId?: string }) => {
    if (event.utteranceId) cancelledSpeeches.set(event.utteranceId, event.code)
    else for (const speech of speeches.values()) if (speech.code === event.code) cancelledSpeeches.set(speech.utteranceId, event.code)
    send({ type: 'cancel', ...event })
  }
  const warmVoice = (event: { code: string; gameId: string; phaseId: string; voiceId: string }) => {
    const media = rooms.get(event.code)
    if (media?.gameId === event.gameId && media.phaseId === event.phaseId && available()) send({ type: 'warm', ...event })
  }

  const timer = setInterval(() => {
    if (!host || closed) return
    // Unknown amounts remain in the durable ledger; expired acknowledgments need
    // no in-memory routing entry once their bounded worker operation is long over.
    for (const [key, receipt] of receipts) if (Date.now() - receipt.createdAt > 10 * 60_000) receipts.delete(key)
    if (worker?.readyState === WebSocket.OPEN) { if (Date.now() - lastPong > 20_000) worker.terminate(); else worker.ping() }
    for (const media of rooms.values()) {
      if (media.renewing || media.leaseUntil - Date.now() > 10_000) continue
      media.renewing = true
      const maximum = Math.ceil(13 * mediaRate / 2)
      void host.reserveVoiceCost(media.code, media.gameId, maximum, `media:30s:${media.leaseUntil}`).then(async (reservation) => {
        if (!reservation) { await failRoom(media.code, 'Voice budget reached. Continue with text.'); return }
        if (rooms.get(media.code) !== media || Date.now() >= media.leaseUntil) { await host?.settleVoiceCost(media.code, media.gameId, reservation.reservationId, 0); return }
        await host?.settleVoiceCost(media.code, media.gameId, reservation.reservationId, maximum)
        if (rooms.get(media.code) !== media) return
        media.leaseUntil = Date.now() + 30_000; armExpiry(media)
        send({ type: 'room.lease', code: media.code, gameId: media.gameId, leaseUntil: media.leaseUntil })
      }).catch(() => failRoom(media.code, 'Voice spending could not be renewed. Continue with text.')).finally(() => { media.renewing = false })
    }
  }, 5_000)
  timer.unref()

  function attach(server: Server) {
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 65_536 })
    const upgrade = (request: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
      if (request.url?.split('?')[0] !== '/api/voice/worker/socket') return
      if (!configured) { socket.destroy(); return }
      sockets.handleUpgrade(request, socket, head, (peer) => {
        let authenticated = false
        const timeout = setTimeout(() => peer.close(1008, 'Authentication required'), 5_000)
        peer.on('message', (raw) => {
          void (async () => {
            const message = JSON.parse(raw.toString())
            if (!authenticated) {
              const supplied = Buffer.from(String(message.secret || ''))
              const expected = Buffer.from(workerSecret)
              if (message.type !== 'auth' || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) { peer.close(1008, 'Unauthorized'); return }
              if (worker?.readyState === WebSocket.OPEN) { peer.close(1008, 'Worker already attached'); return }
              clearTimeout(timeout); authenticated = true; worker = peer; lastPong = Date.now()
              peer.send(JSON.stringify({ type: 'ready' })); return
            }
            if (!host) return
            if (message.type === 'settle') {
              const key = receiptKey(String(message.code), String(message.gameId), String(message.reservationId))
              const receipt = receipts.get(key)
              if (!receipt || receipt.code !== message.code || receipt.gameId !== message.gameId) return
              // A late receipt from an already replaced game cannot damage a new worker session.
              await host.settleVoiceCost(receipt.code, receipt.gameId, String(message.reservationId), message.confirmed === true ? receipt.maximumMicros : message.undispatched === true ? 0 : undefined).catch(() => undefined)
              if (message.confirmed === true || message.undispatched === true) receipts.delete(key)
              return
            }
            const media = rooms.get(message.code)
            if (!media || message.gameId !== media.gameId) return
            if (message.type === 'reserve') {
              // Worker may only request bounded STT leases; it cannot consume model or arbitrary budgets.
              if (!media.allowed.includes(message.seatId) || message.phaseId !== media.phaseId || typeof message.requestId !== 'string' || message.requestId.length > 100) { peer.send(JSON.stringify({ type: 'reservation', requestId: message.requestId, reservation: null })); return }
              const seconds = Math.min(10, Math.max(1, Number(message.seconds) || 10))
              const maximum = Math.ceil(seconds * sttRate)
              const reservation = await host.reserveVoiceCost(media.code, media.gameId, maximum, `stt:${message.seatId}:${message.requestId}`)
              const key = reservation ? receiptKey(media.code, media.gameId, reservation.reservationId) : ''
              if (reservation) receipts.set(key, { id: reservation.reservationId, code: media.code, gameId: media.gameId, maximumMicros: maximum, createdAt: Date.now() })
              if (reservation && (rooms.get(media.code) !== media || !media.allowed.includes(message.seatId) || message.phaseId !== media.phaseId)) {
                await host.settleVoiceCost(media.code, media.gameId, reservation.reservationId, 0); receipts.delete(key)
                peer.send(JSON.stringify({ type: 'reservation', requestId: message.requestId, reservation: null })); return
              }
              peer.send(JSON.stringify({ type: 'reservation', code: media.code, gameId: media.gameId, requestId: message.requestId, reservation, maximumMicros: maximum }))
              if (!reservation) await failRoom(media.code, 'Voice budget reached. Continue with text.')
            } else if (message.type === 'event') {
              const event = message.event as VoiceEvent
              if (!event || event.code !== media.code || event.gameId !== media.gameId) return
              if (!['human-speaking', 'human-transcript', 'human-caption', 'playback-started', 'playback-progress', 'playback-ended'].includes(event.type)) return
              if (event.type === 'human-speaking' || event.type === 'human-transcript' || event.type === 'human-caption') {
                if (!event.seatId || !media.allowed.includes(event.seatId) || event.phaseId !== media.phaseId || (event.text && (typeof event.text !== 'string' || event.text.length > 2000))) return
              } else {
                const speech = event.utteranceId ? speeches.get(event.utteranceId) : undefined
                if (!speech || speech.code !== media.code || speech.gameId !== media.gameId || speech.phaseId !== event.phaseId || event.seatId !== speech.seatId) return
                if (event.text && (typeof event.text !== 'string' || !speech.text.startsWith(event.text))) return
                if (event.type === 'playback-ended') { speeches.delete(speech.utteranceId); cancelledSpeeches.delete(speech.utteranceId) }
              }
              await host.handleVoiceEvent(event)
            } else if (message.type === 'failure') {
              await failRoom(media.code, 'Shared voice disconnected. Continue with text.')
            }
          })().catch(() => peer.close(1011, 'Worker protocol error'))
        })
        peer.on('pong', () => { if (worker === peer) lastPong = Date.now() })
        peer.on('close', () => { clearTimeout(timeout); if (worker === peer) { worker = undefined; for (const code of [...rooms.keys()]) void failRoom(code, 'The audio worker disconnected. Continue with text.').catch(() => undefined) } })
      })
    }
    server.on('upgrade', upgrade)
    attachments.push({ server, sockets, upgrade })
    return sockets
  }
  return { router, available, configured, attach, onSpeech, onSpeechCancelled, onMediaPermissions, warmVoice, setHost(value: VoiceHost) { host = value }, async close() { closed = true; clearInterval(timer); await Promise.all([...rooms.keys()].map(stopRoom)); worker?.close(); for (const attachment of attachments) { attachment.server.off('upgrade', attachment.upgrade); attachment.sockets.close() } } }
}
