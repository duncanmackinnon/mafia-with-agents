import express from 'express'
import { RoomServiceClient, WebhookReceiver } from 'livekit-server-sdk'
import type { VoiceChannel } from '../src/shared/rooms.js'
import type { RoomStore, StoredRoom } from './rooms/model.js'
import { isPresent } from './rooms/projections.js'
import { isMissingMediaParticipant, mafiaMediaRoomName, publicMediaRoomName, withMediaRoomLock } from './mediaLock.js'

/** Re-check joins and publications against current authority, including cached-token reconnects. */
export function createVoicePermissions(store: RoomStore, options: {
  apiKey?: string; apiSecret?: string; url?: string
  client?: Pick<RoomServiceClient, 'removeParticipant' | 'updateParticipant' | 'deleteRoom'>
} = {}) {
  const router = express.Router()
  const key = options.apiKey || process.env.LIVEKIT_API_KEY
  const secret = options.apiSecret || process.env.LIVEKIT_API_SECRET
  const url = options.url || process.env.LIVEKIT_URL
  const receiver = key && secret ? new WebhookReceiver(key, secret) : undefined
  const client = options.client || (key && secret && url ? new RoomServiceClient(url.replace(/^ws/, 'http'), key, secret) : undefined)
  router.post('/livekit-webhook', express.text({ type: ['application/webhook+json', 'application/json'], limit: '64kb' }), async (request, response) => {
    if (!receiver || !client) { response.sendStatus(503); return }
    let event
    try { event = await receiver.receive(request.body, request.get('Authorization')) }
    catch { response.sendStatus(401); return }
    if (!['participant_joined', 'track_published'].includes(event.event) || !event.room?.name || !event.participant?.identity) { response.sendStatus(204); return }
    const name = event.room.name
    const identity = event.participant.identity
    if (!name.startsWith('mafia-')) { response.sendStatus(204); return }
    try {
      await withMediaRoomLock(name, async () => {
        const now = Date.now()
        let room: StoredRoom | undefined
        let channel: VoiceChannel | undefined
        for (const item of await store.list(now)) {
          if (!item.game) continue
          if (name === publicMediaRoomName(item.id, item.game.id)) {
            room = item; channel = 'public'; break
          }
          if (item.game.phase === 'night' && item.game.phaseId && name === mafiaMediaRoomName(item.id, item.game.id, item.game.phaseId)) {
            room = item; channel = 'mafia'; break
          }
        }
        const active = Boolean(room?.game && room.voiceEnabled && room.budget.mode === 'enhanced' && !room.suspendedAt && room.game.phase !== 'game-over')
        const member = room?.members.find((item) => item.id === identity)
        const player = room?.game?.players.find((item) => item.id === identity)
        const isWorker = active && identity === `ai-${room!.game!.id}`
        const presentHuman = Boolean(member && !member.leftAt && isPresent(member, now))
        const admitted = channel === 'mafia'
          ? Boolean(active && room!.game!.phase === 'night' && (isWorker || (presentHuman && player?.alive && player.role === 'mafia' && !member?.proxy)))
          : channel === 'public'
            ? Boolean(active && (isWorker || presentHuman))
            : false
        const canPublish = channel === 'mafia'
          ? Boolean(admitted && (isWorker || (player?.alive && player.role === 'mafia' && !member?.proxy && room!.game!.phase === 'night')))
          : Boolean(isWorker || (admitted && player?.alive && !member?.proxy && room!.game!.phase === 'discussion'))
        try {
          if (!admitted || (event.event === 'track_published' && !canPublish)) {
            await client.removeParticipant(name, identity, { revokeTokenTs: BigInt(Math.floor(now / 1000) + 1) })
          } else {
            await client.updateParticipant(name, identity, { permission: { canPublish, canSubscribe: true, canPublishData: false, canUpdateMetadata: false, canPublishSources: [2] } })
          }
        } catch (error) { if (!isMissingMediaParticipant(error)) throw error }
      })
      response.sendStatus(204)
    } catch {
      // If current authority cannot be confirmed, stop media rather than retain stale permissions.
      await client.deleteRoom(name).catch(() => undefined)
      response.sendStatus(503)
    }
  })
  return router
}
