import express from 'express'
import { timingSafeEqual } from 'node:crypto'
import type { Server } from 'node:http'
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk'
import { WebSocket, WebSocketServer } from 'ws'
import type { RoomSnapshot, VoiceChannel } from '../src/shared/rooms.js'
import { isMissingMediaParticipant, mafiaMediaRoomName, publicMediaRoomName, withMediaRoomLock } from './mediaLock.js'

export interface VoiceEvent {
  code: string; gameId: string; phaseId: string; channel?: VoiceChannel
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
export interface SpeechDispatch { code: string; roomId: string; gameId: string; phaseId: string; utteranceId: string; seatId: string; text: string; voiceId?: string; channel?: VoiceChannel }
interface MediaRoom { code: string; roomId: string; channel: VoiceChannel; gameId: string; phaseId: string; roomName: string; allowed: string[]; participants: Set<string>; leaseUntil: number; renewing?: boolean; expiry?: ReturnType<typeof setTimeout> }
interface Receipt { id: string; code: string; channel: VoiceChannel; gameId: string; maximumMicros: number; createdAt: number }
const receiptKey = (code: string, gameId: string, id: string) => `${code}:${gameId}:${id}`
const mediaKey = (code: string, channel: VoiceChannel) => `${code}:${channel}`
const CHANNELS: readonly VoiceChannel[] = ['public', 'mafia']
export interface VoiceBridgeOptions {
  enabled?: boolean; livekitUrl?: string; apiKey?: string; apiSecret?: string; workerSecret?: string
  verifiedRates?: boolean; mediaMicrosPerParticipantMinute?: number; sttMicrosPerSecond?: number; ttsMicrosPerCharacter?: number
  client?: Pick<RoomServiceClient, 'updateParticipant' | 'deleteRoom'> & Partial<Pick<RoomServiceClient, 'removeParticipant'>>
}

class VoiceTokenError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

/** The media worker is trusted for audio only. It never receives hidden game state. */
export function createVoiceBridge(options: VoiceBridgeOptions = {}) {
  const router = express.Router()
  router.use(express.json({ limit: '16kb' }))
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
  const cancelledSpeeches = new Map<string, { code: string; channel: VoiceChannel }>()
  const attachments: { server: Server; sockets: WebSocketServer; upgrade: Parameters<Server['on']>[1] }[] = []
  let host: VoiceHost | undefined
  let worker: WebSocket | undefined
  let workerSupportsChannels = false
  let closed = false
  let lastPong = Date.now()
  const send = (value: unknown) => { if (worker?.readyState === WebSocket.OPEN) { worker.send(JSON.stringify(value)); return true } return false }
  const available = () => !closed && configured && worker?.readyState === WebSocket.OPEN
  const workerAcceptsChannel = (channel: VoiceChannel) => channel === 'public' || workerSupportsChannels
  const participantLimit = (channel: VoiceChannel) => channel === 'mafia' ? 4 : 13
  const token = async (roomName: string, identity: string, publish: boolean) => {
    const access = new AccessToken(apiKey, apiSecret, { identity, ttl: '2m' })
    access.addGrant({ roomJoin: true, room: roomName, canPublish: publish, canSubscribe: true, canPublishData: false, canUpdateOwnMetadata: false, canPublishSources: [2] })
    return access.toJwt()
  }
  const stopChannel = async (code: string, channel: VoiceChannel) => {
    const key = mediaKey(code, channel)
    const media = rooms.get(key)
    if (!media) return
    rooms.delete(key); clearTimeout(media.expiry)
    if (workerAcceptsChannel(channel)) send({ type: 'room.stop', code, channel })
    for (const [id, entry] of cancelledSpeeches) if (entry.code === code && entry.channel === channel) cancelledSpeeches.delete(id)
    for (const [utteranceId, speech] of speeches) if (speech.code === code && (speech.channel ?? 'public') === channel && speech.gameId === media.gameId) {
      speeches.delete(utteranceId)
      await host?.handleVoiceEvent({ ...speech, type: 'playback-ended', text: '' }).catch(() => undefined)
    }
    for (const receipt of receipts.values()) if (receipt.code === code && receipt.channel === channel && receipt.gameId === media.gameId) {
      await host?.settleVoiceCost(code, media.gameId, receipt.id).catch(() => undefined)
    }
    await livekit?.deleteRoom(media.roomName).catch(async (error) => {
      if (isMissingMediaParticipant(error)) return
      await host?.degradeRoom(code, media.gameId, 'Voice could not be closed cleanly. Shared voice is stopped; continue with text.')
    })
  }
  const stopRoom = async (code: string) => {
    await Promise.all(CHANNELS.map((channel) => stopChannel(code, channel)))
  }
  const failRoom = async (code: string, reason: string) => {
    const existing = CHANNELS.map((channel) => rooms.get(mediaKey(code, channel))).filter((item): item is MediaRoom => Boolean(item))
    if (!existing.length) return
    const gameId = existing[0].gameId
    await stopRoom(code)
    await host?.degradeRoom(code, gameId, reason)
  }
  const armExpiry = (media: MediaRoom) => {
    clearTimeout(media.expiry)
    media.expiry = setTimeout(() => {
      if (rooms.get(mediaKey(media.code, media.channel)) !== media) return
      if (media.channel === 'mafia') void stopChannel(media.code, 'mafia').catch(() => undefined)
      else void failRoom(media.code, 'Voice spending could not be renewed. Continue with text.').catch(() => undefined)
    }, Math.max(0, media.leaseUntil - Date.now()))
    media.expiry.unref?.()
  }
  const ensureMediaRoom = async (params: { code: string; roomId: string; gameId: string; phaseId: string; channel: VoiceChannel; allowed: string[] }) => {
    const key = mediaKey(params.code, params.channel)
    let media = rooms.get(key)
    if (media && (media.gameId !== params.gameId || (params.channel === 'mafia' && media.phaseId !== params.phaseId))) {
      await stopChannel(params.code, params.channel)
      media = undefined
    }
    if (!media) {
      let setup = initializing.get(key)
      if (!setup) {
        setup = (async () => {
          const maximum = Math.ceil(participantLimit(params.channel) * mediaRate / 2)
          const reference = params.channel === 'mafia' ? `media:mafia:initial-30s:${params.phaseId}` : 'media:initial-30s'
          const reservation = await host!.reserveVoiceCost(params.code, params.gameId, maximum, reference)
          if (!reservation) throw new Error('Voice would exceed the remaining game budget.')
          if (!available()) { await host!.settleVoiceCost(params.code, params.gameId, reservation.reservationId, 0); throw new Error('The audio worker disconnected.') }
          await host!.settleVoiceCost(params.code, params.gameId, reservation.reservationId, maximum)
          const roomName = params.channel === 'mafia'
            ? mafiaMediaRoomName(params.roomId, params.gameId, params.phaseId)
            : publicMediaRoomName(params.roomId, params.gameId)
          const created: MediaRoom = {
            code: params.code, roomId: params.roomId, channel: params.channel, gameId: params.gameId, phaseId: params.phaseId,
            roomName, allowed: [...params.allowed], participants: new Set(), leaseUntil: Date.now() + 30_000,
          }
          rooms.set(key, created); armExpiry(created)
          if (workerAcceptsChannel(params.channel)) {
            const workerToken = await token(created.roomName, `ai-${params.gameId}`, true)
            if (!send({ type: 'room.start', code: params.code, channel: params.channel, gameId: params.gameId, phaseId: created.phaseId, roomName: created.roomName, url, token: workerToken, allowedSeatIds: created.allowed, leaseUntil: created.leaseUntil, sttRate, ttsRate })) {
              await failRoom(params.code, 'The audio worker disconnected. Continue with text.'); throw new Error('Shared voice disconnected.')
            }
          }
          return created
        })().finally(() => initializing.delete(key))
        initializing.set(key, setup)
      }
      media = await setup
    }
    return media
  }
  const authorize = async (request: express.Request) => {
    if (!host) throw new Error('Room service is not ready.')
    const origin = request.headers.origin
    const allowedOrigins = (process.env.ROOM_ALLOWED_ORIGINS || '').split(',').map((item) => item.trim())
    if (origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}` && !allowedOrigins.includes(origin)) throw new VoiceTokenError(403, 'This origin is not allowed.')
    const code = String(request.params.code).toUpperCase()
    const result = await host.authorize(request, code)
    if (!available()) throw new Error('Shared voice is not connected. You can continue with text.')
    if (!result.snapshot.room.voice.enabled || !result.snapshot.room.gameId || result.snapshot.room.budget.mode !== 'enhanced') throw new Error('Voice is unavailable for this game.')
    return { code, ...result }
  }
  router.post('/rooms/:code/voice-token', async (request, response) => {
    try {
      const rawChannel = request.body && typeof request.body === 'object' ? (request.body as { channel?: unknown }).channel : undefined
      if (rawChannel !== undefined && rawChannel !== 'public' && rawChannel !== 'mafia') {
        throw new VoiceTokenError(400, 'Invalid voice channel.')
      }
      const channel: VoiceChannel = rawChannel === 'mafia' ? 'mafia' : 'public'
      const { code, seatId, snapshot } = await authorize(request)
      const gameId = snapshot.room.gameId!
      if (channel === 'mafia') {
        if (snapshot.room.phase !== 'night' || snapshot.self.role !== 'mafia' || !snapshot.self.capabilities?.mafiaChat) {
          throw new VoiceTokenError(403, 'The private Mafia channel is only available to living Mafia during night.')
        }
      }
      const allowed = channel === 'mafia'
        ? (() => {
            const mafiaIds = new Set([seatId, ...(snapshot.self.teammates ?? []).map((item) => item.id)])
            return snapshot.room.seats.filter((seat) => seat.isHuman && seat.alive && seat.controller === 'human' && mafiaIds.has(seat.id)).map((seat) => seat.id)
          })()
        : snapshot.room.phase === 'discussion'
          ? snapshot.room.seats.filter((seat) => seat.isHuman && seat.alive && seat.controller === 'human').map((seat) => seat.id)
          : []
      const media = await ensureMediaRoom({ code, roomId: snapshot.room.id, gameId, phaseId: snapshot.room.phaseId, channel, allowed })
      if (media.gameId !== gameId || rooms.get(mediaKey(code, channel)) !== media || (channel === 'mafia' && media.phaseId !== snapshot.room.phaseId) || !available()) {
        throw new Error('This voice session is no longer current.')
      }
      media.participants.add(seatId)
      // The signed LiveKit join webhook grants microphone access against fresh room authority.
      response.set('Cache-Control', 'no-store').json({ url, token: await token(media.roomName, seatId, false), channel })
    } catch (error) {
      const status = error instanceof VoiceTokenError ? error.status : 503
      response.status(status).json({ error: error instanceof Error ? error.message : 'Voice is unavailable.' })
    }
  })

  const onMediaPermissions = async (event: { code: string; roomId?: string; gameId: string | null; phaseId?: string; publishSeatIds: string[]; mafiaPublishSeatIds?: string[]; stopped?: boolean }) => {
    const publicMedia = rooms.get(mediaKey(event.code, 'public'))
    if (publicMedia) {
      await withMediaRoomLock(publicMedia.roomName, async () => {
        if (rooms.get(mediaKey(event.code, 'public')) !== publicMedia) return
        if (event.gameId !== publicMedia.gameId || event.stopped) { await stopChannel(event.code, 'public'); return }
        publicMedia.allowed = event.publishSeatIds
        if (event.phaseId) publicMedia.phaseId = event.phaseId
        send({ type: 'room.permissions', code: event.code, channel: 'public', gameId: publicMedia.gameId, phaseId: publicMedia.phaseId, allowedSeatIds: publicMedia.allowed })
        try {
          await Promise.all([...publicMedia.participants].map(async (id) => {
            try { await livekit?.updateParticipant(publicMedia.roomName, id, undefined, { canSubscribe: true, canPublish: publicMedia.allowed.includes(id), canPublishData: false, canPublishSources: [2] }) }
            catch (error) { if (!isMissingMediaParticipant(error)) throw error }
          }))
        } catch { await failRoom(event.code, 'Microphone permissions could not be confirmed. Continue with text.') }
      })
    }

    const mafiaAllowed = event.mafiaPublishSeatIds ?? []
    const existingMafia = rooms.get(mediaKey(event.code, 'mafia'))
    if (existingMafia) {
      await withMediaRoomLock(existingMafia.roomName, async () => {
        if (rooms.get(mediaKey(event.code, 'mafia')) !== existingMafia) return
        const mustStop = event.gameId !== existingMafia.gameId
          || Boolean(event.stopped)
          || (Boolean(event.phaseId) && event.phaseId !== existingMafia.phaseId)
          || mafiaAllowed.length === 0
        if (mustStop) { await stopChannel(event.code, 'mafia'); return }
        existingMafia.allowed = [...mafiaAllowed]
        if (workerAcceptsChannel('mafia')) {
          send({ type: 'room.permissions', code: event.code, channel: 'mafia', gameId: existingMafia.gameId, phaseId: existingMafia.phaseId, allowedSeatIds: existingMafia.allowed })
        }
        try {
          await Promise.all([...existingMafia.participants].map(async (id) => {
            const allowedNow = existingMafia.allowed.includes(id)
            try {
              if (!allowedNow && livekit?.removeParticipant) {
                await livekit.removeParticipant(existingMafia.roomName, id, { revokeTokenTs: BigInt(Math.floor(Date.now() / 1000) + 1) })
                existingMafia.participants.delete(id)
              } else {
                await livekit?.updateParticipant(existingMafia.roomName, id, undefined, { canSubscribe: allowedNow, canPublish: allowedNow, canPublishData: false, canPublishSources: [2] })
              }
            } catch (error) { if (!isMissingMediaParticipant(error)) throw error }
          }))
        } catch { await stopChannel(event.code, 'mafia') }
      })
    }

    // Proactively spin up the private Mafia room when living human Mafia are already in room audio.
    const activePublic = rooms.get(mediaKey(event.code, 'public'))
    const mafiaRoomId = event.roomId ?? activePublic?.roomId
    if (!event.stopped && event.gameId && event.phaseId && mafiaRoomId && mafiaAllowed.length > 0 && activePublic && activePublic.gameId === event.gameId && available() && workerAcceptsChannel('mafia') && mafiaAllowed.some((id) => activePublic.participants.has(id))) {
      const currentMafia = rooms.get(mediaKey(event.code, 'mafia'))
      if (!currentMafia || currentMafia.gameId !== event.gameId || currentMafia.phaseId !== event.phaseId) {
        try {
          await ensureMediaRoom({ code: event.code, roomId: mafiaRoomId, gameId: event.gameId, phaseId: event.phaseId, channel: 'mafia', allowed: mafiaAllowed })
        } catch {
          /* Voice token joins or room degradation handle budget/worker failures explicitly. */
        }
      }
    }
  }
  const onSpeech = async (speech: SpeechDispatch) => {
    const channel: VoiceChannel = speech.channel ?? 'public'
    const key = mediaKey(speech.code, channel)
    const media = rooms.get(key)
    if (!host) return
    if (cancelledSpeeches.has(speech.utteranceId)) { await host.handleVoiceEvent({ ...speech, type: 'playback-ended', text: '' }); return }
    if (speeches.has(speech.utteranceId)) return
    if (!media || media.gameId !== speech.gameId || !available() || !workerAcceptsChannel(channel)) {
      // With no audio worker in this channel, deliver the line directly as a text turn.
      await host.handleVoiceEvent({ ...speech, type: 'playback-ended', text: speech.text })
      return
    }
    if (media.phaseId !== speech.phaseId) { await host.handleVoiceEvent({ ...speech, type: 'playback-ended', text: '' }); return }
    speeches.set(speech.utteranceId, { ...speech, channel })
    const maximum = Math.ceil((Array.from(speech.text).length + 2) * ttsRate)
    const reserved = await host.reserveVoiceCost(speech.code, speech.gameId, maximum, `tts:${speech.utteranceId}`)
    if (!reserved) { await failRoom(speech.code, 'Voice budget reached. Continue with text.'); return }
    const receipt = receiptKey(speech.code, speech.gameId, reserved.reservationId)
    receipts.set(receipt, { id: reserved.reservationId, code: speech.code, channel, gameId: speech.gameId, maximumMicros: maximum, createdAt: Date.now() })
    if (rooms.get(key) !== media || media.phaseId !== speech.phaseId || !available() || !speeches.has(speech.utteranceId) || cancelledSpeeches.has(speech.utteranceId)) {
      await host.settleVoiceCost(speech.code, speech.gameId, reserved.reservationId, 0); receipts.delete(receipt)
      speeches.delete(speech.utteranceId); cancelledSpeeches.delete(speech.utteranceId)
      await host.handleVoiceEvent({ ...speech, type: 'playback-ended', text: '' }); return
    }
    const voiceId = speech.voiceId || process.env.ELEVENLABS_DEFAULT_VOICE_ID || '21m00Tcm4TlvDq8ikWAM'
    if (!send({ type: 'speak', ...speech, channel, voiceId, reservationId: reserved.reservationId, maximumMicros: maximum })) {
      await host.settleVoiceCost(speech.code, speech.gameId, reserved.reservationId, 0); receipts.delete(receipt)
      await failRoom(speech.code, 'The audio worker disconnected. Continue with text.')
    }
  }
  const onSpeechCancelled = (event: { code: string; utteranceId?: string; channel?: VoiceChannel }) => {
    if (event.utteranceId) {
      const existing = speeches.get(event.utteranceId)
      cancelledSpeeches.set(event.utteranceId, { code: event.code, channel: event.channel ?? existing?.channel ?? 'public' })
    } else {
      for (const speech of speeches.values()) {
        if (speech.code === event.code && (!event.channel || (speech.channel ?? 'public') === event.channel)) {
          cancelledSpeeches.set(speech.utteranceId, { code: event.code, channel: speech.channel ?? 'public' })
        }
      }
    }
    if (event.channel === 'mafia' && !workerAcceptsChannel('mafia')) return
    send({ type: 'cancel', ...event })
  }
  const warmVoice = (event: { code: string; gameId: string; phaseId: string; voiceId: string; channel?: VoiceChannel }) => {
    const channel: VoiceChannel = event.channel ?? 'public'
    const media = rooms.get(mediaKey(event.code, channel))
    if (media?.gameId === event.gameId && media.phaseId === event.phaseId && available() && workerAcceptsChannel(channel)) send({ type: 'warm', ...event, channel })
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
      const maximum = Math.ceil(participantLimit(media.channel) * mediaRate / 2)
      const reference = media.channel === 'mafia' ? `media:mafia:30s:${media.leaseUntil}` : `media:30s:${media.leaseUntil}`
      const key = mediaKey(media.code, media.channel)
      void host.reserveVoiceCost(media.code, media.gameId, maximum, reference).then(async (reservation) => {
        if (!reservation) { await failRoom(media.code, 'Voice budget reached. Continue with text.'); return }
        if (rooms.get(key) !== media || Date.now() >= media.leaseUntil) { await host?.settleVoiceCost(media.code, media.gameId, reservation.reservationId, 0); return }
        await host?.settleVoiceCost(media.code, media.gameId, reservation.reservationId, maximum)
        if (rooms.get(key) !== media) return
        media.leaseUntil = Date.now() + 30_000; armExpiry(media)
        if (workerAcceptsChannel(media.channel)) {
          send({ type: 'room.lease', code: media.code, channel: media.channel, gameId: media.gameId, leaseUntil: media.leaseUntil })
        }
      }).catch(() => media.channel === 'mafia' ? stopChannel(media.code, 'mafia') : failRoom(media.code, 'Voice spending could not be renewed. Continue with text.')).finally(() => { media.renewing = false })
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
              clearTimeout(timeout); authenticated = true; worker = peer; workerSupportsChannels = message.channels === true; lastPong = Date.now()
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
            const channel: VoiceChannel = message.channel === 'mafia' ? 'mafia' : 'public'
            const key = mediaKey(String(message.code), channel)
            const media = rooms.get(key)
            if (!media || message.gameId !== media.gameId) return
            if (message.type === 'reserve') {
              // Worker may only request bounded STT leases; it cannot consume model or arbitrary budgets.
              if (!media.allowed.includes(message.seatId) || message.phaseId !== media.phaseId || typeof message.requestId !== 'string' || message.requestId.length > 100) { peer.send(JSON.stringify({ type: 'reservation', requestId: message.requestId, reservation: null })); return }
              const seconds = Math.min(10, Math.max(1, Number(message.seconds) || 10))
              const maximum = Math.ceil(seconds * sttRate)
              const sttPrefix = channel === 'mafia' ? 'stt:mafia' : 'stt'
              const reservation = await host.reserveVoiceCost(media.code, media.gameId, maximum, `${sttPrefix}:${message.seatId}:${message.requestId}`)
              const rKey = reservation ? receiptKey(media.code, media.gameId, reservation.reservationId) : ''
              if (reservation) receipts.set(rKey, { id: reservation.reservationId, code: media.code, channel, gameId: media.gameId, maximumMicros: maximum, createdAt: Date.now() })
              if (reservation && (rooms.get(key) !== media || !media.allowed.includes(message.seatId) || message.phaseId !== media.phaseId)) {
                await host.settleVoiceCost(media.code, media.gameId, reservation.reservationId, 0); receipts.delete(rKey)
                peer.send(JSON.stringify({ type: 'reservation', requestId: message.requestId, reservation: null })); return
              }
              peer.send(JSON.stringify({ type: 'reservation', code: media.code, channel, gameId: media.gameId, requestId: message.requestId, reservation, maximumMicros: maximum }))
              if (!reservation) await failRoom(media.code, 'Voice budget reached. Continue with text.')
            } else if (message.type === 'event') {
              const event = message.event as VoiceEvent
              if (!event || event.code !== media.code || event.gameId !== media.gameId) return
              const eventChannel: VoiceChannel = event.channel === 'mafia' ? 'mafia' : channel
              if (eventChannel !== channel) return
              if (!['human-speaking', 'human-transcript', 'human-caption', 'playback-started', 'playback-progress', 'playback-ended'].includes(event.type)) return
              if (event.type === 'human-speaking' || event.type === 'human-transcript' || event.type === 'human-caption') {
                if (!event.seatId || !media.allowed.includes(event.seatId) || event.phaseId !== media.phaseId || (event.text && (typeof event.text !== 'string' || event.text.length > 2000))) return
              } else {
                const speech = event.utteranceId ? speeches.get(event.utteranceId) : undefined
                if (!speech || speech.code !== media.code || (speech.channel ?? 'public') !== channel || speech.gameId !== media.gameId || speech.phaseId !== event.phaseId || event.seatId !== speech.seatId) return
                if (event.text && (typeof event.text !== 'string' || !speech.text.startsWith(event.text))) return
                if (event.type === 'playback-ended') { speeches.delete(speech.utteranceId); cancelledSpeeches.delete(speech.utteranceId) }
              }
              await host.handleVoiceEvent(channel === 'mafia' ? { ...event, channel: 'mafia' } : event)
            } else if (message.type === 'failure') {
              if (channel === 'mafia') await stopChannel(media.code, 'mafia')
              else await failRoom(media.code, 'Shared voice disconnected. Continue with text.')
            }
          })().catch(() => peer.close(1011, 'Worker protocol error'))
        })
        peer.on('pong', () => { if (worker === peer) lastPong = Date.now() })
        peer.on('close', () => { clearTimeout(timeout); if (worker === peer) { worker = undefined; workerSupportsChannels = false; const codes = new Set([...rooms.values()].map((item) => item.code)); for (const code of codes) void failRoom(code, 'The audio worker disconnected. Continue with text.').catch(() => undefined) } })
      })
    }
    server.on('upgrade', upgrade)
    attachments.push({ server, sockets, upgrade })
    return sockets
  }
  return { router, available, configured, attach, onSpeech, onSpeechCancelled, onMediaPermissions, warmVoice, setHost(value: VoiceHost) { host = value }, async close() { closed = true; clearInterval(timer); const codes = new Set([...rooms.values()].map((item) => item.code)); await Promise.all([...codes].map(stopRoom)); worker?.close(); for (const attachment of attachments) { attachment.server.off('upgrade', attachment.upgrade); attachment.sockets.close() } } }
}
