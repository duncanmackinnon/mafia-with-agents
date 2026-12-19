import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import express from 'express'
import { AccessToken, type RoomServiceClient } from 'livekit-server-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVoicePermissions } from './voicePermissions.js'
import type { RoomStore, StoredRoom } from './rooms/model.js'
import { withMediaRoomLock } from './mediaLock.js'

const servers: Server[] = []
afterEach(async () => { for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve())) })
async function fixture(phase = 'discussion', phaseId = 'phase-1') {
  const client = { removeParticipant: vi.fn().mockResolvedValue(undefined), updateParticipant: vi.fn().mockResolvedValue(undefined), deleteRoom: vi.fn().mockResolvedValue(undefined) }
  const room = { id: 'r', voiceEnabled: true, budget: { mode: 'enhanced' }, members: [{ id: 'alice', lastSeenAt: Date.now() }, { id: 'bob', lastSeenAt: Date.now() }], game: { id: 'g', phase, phaseId, players: [{ id: 'alice', alive: true, role: 'mafia' }, { id: 'bob', alive: true, role: 'villager' }] } } as unknown as StoredRoom
  const list = vi.fn().mockResolvedValue([room])
  const app = express()
  app.use('/api/voice', createVoicePermissions({ list } as unknown as RoomStore, { apiKey: 'key', apiSecret: 'test_secret_at_least_thirty_two_chars', client: client as unknown as RoomServiceClient }))
  app.use(express.json())
  const server = createServer(app); servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const post = async (identity = 'alice', event = 'participant_joined', sign = true, roomName = 'mafia-r-g') => {
    const body = JSON.stringify({ event, id: 'event-1', room: { name: roomName }, participant: { identity } })
    const token = new AccessToken('key', 'test_secret_at_least_thirty_two_chars')
    token.sha256 = createHash('sha256').update(body).digest('base64')
    return fetch(base + '/api/voice/livekit-webhook', { method: 'POST', headers: { 'Content-Type': 'application/webhook+json', ...(sign ? { Authorization: await token.toJwt() } : {}) }, body })
  }
  return { client, room, list, post }
}
describe('media permissions follow current game authority', () => {
  it('verifies signed raw bodies before doing anything', async () => {
    const f = await fixture()
    expect((await f.post('alice', 'participant_joined', false)).status).toBe(401)
    expect(f.list).not.toHaveBeenCalled()
    expect(f.client.updateParticipant).not.toHaveBeenCalled()
  })
  it('grants only microphone audio to an admitted living human during discussion', async () => {
    const f = await fixture()
    expect((await f.post()).status).toBe(204)
    expect(f.client.updateParticipant).toHaveBeenCalledWith('mafia-r-g', 'alice', { permission: { canPublish: true, canSubscribe: true, canPublishData: false, canUpdateMetadata: false, canPublishSources: [2] } })
    expect(JSON.stringify(f.client.updateParticipant.mock.calls)).not.toContain('mafia"')
  })
  it('rejects night publication even if a cached token was reused', async () => {
    const f = await fixture('night')
    expect((await f.post('alice', 'track_published')).status).toBe(204)
    expect(f.client.removeParticipant).toHaveBeenCalledWith('mafia-r-g', 'alice', { revokeTokenTs: expect.any(BigInt) })
  })
  it('keeps an eliminated listener muted and removes unknown seats', async () => {
    const f = await fixture(); f.room.game!.players[0].alive = false
    await f.post()
    expect(f.client.updateParticipant.mock.calls[0][2].permission.canPublish).toBe(false)
    await f.post('intruder')
    expect(f.client.removeParticipant).toHaveBeenCalledWith('mafia-r-g', 'intruder', expect.anything())
  })
  it('closes media if authority lookup fails instead of keeping stale grants', async () => {
    const f = await fixture(); f.list.mockRejectedValue(new Error('database unavailable'))
    expect((await f.post()).status).toBe(503)
    expect(f.client.deleteRoom).toHaveBeenCalledWith('mafia-r-g')
  })
  it('treats late events for a departed participant as idempotent success', async () => {
    const f = await fixture(); f.client.updateParticipant.mockRejectedValue({ code: 'not_found', status: 404 })
    expect((await f.post()).status).toBe(204)
    expect(f.client.deleteRoom).not.toHaveBeenCalled()
  })
  it('reads fresh night authority after an earlier permission writer finishes', async () => {
    const f = await fixture()
    let unlock!: () => void
    let entered!: () => void
    const started = new Promise<void>((resolve) => { entered = resolve })
    const prior = withMediaRoomLock('mafia-r-g', () => new Promise<void>((resolve) => { unlock = resolve; entered() }))
    await started
    const incoming = f.post()
    f.room.game!.phase = 'night'; unlock(); await prior
    expect((await incoming).status).toBe(204)
    expect(f.client.updateParticipant.mock.calls[0][2].permission.canPublish).toBe(false)
  })
  it('admits only living Mafia humans and the worker to the private night Mafia channel', async () => {
    const f = await fixture('night', 'g:3')
    const mafiaRoom = 'mafia-r-g-mafia-g_3'
    expect((await f.post('alice', 'participant_joined', true, mafiaRoom)).status).toBe(204)
    expect(f.client.updateParticipant).toHaveBeenCalledWith(mafiaRoom, 'alice', { permission: { canPublish: true, canSubscribe: true, canPublishData: false, canUpdateMetadata: false, canPublishSources: [2] } })
    expect((await f.post('ai-g', 'participant_joined', true, mafiaRoom)).status).toBe(204)
    expect(f.client.updateParticipant).toHaveBeenLastCalledWith(mafiaRoom, 'ai-g', { permission: { canPublish: true, canSubscribe: true, canPublishData: false, canUpdateMetadata: false, canPublishSources: [2] } })

    expect((await f.post('bob', 'participant_joined', true, mafiaRoom)).status).toBe(204)
    expect(f.client.removeParticipant).toHaveBeenCalledWith(mafiaRoom, 'bob', { revokeTokenTs: expect.any(BigInt) })

    f.room.game!.players[0].alive = false
    expect((await f.post('alice', 'participant_joined', true, mafiaRoom)).status).toBe(204)
    expect(f.client.removeParticipant).toHaveBeenLastCalledWith(mafiaRoom, 'alice', { revokeTokenTs: expect.any(BigInt) })

    f.room.game!.players[0].alive = true
    f.room.game!.phase = 'dawn'
    f.room.game!.phaseId = 'g:4'
    expect((await f.post('alice', 'participant_joined', true, mafiaRoom)).status).toBe(204)
    expect(f.client.removeParticipant).toHaveBeenLastCalledWith(mafiaRoom, 'alice', { revokeTokenTs: expect.any(BigInt) })
  })
})
