// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { roomRequest, useRoomClient } from './roomClient'
import type { RoomSnapshot } from '../shared/rooms'

const state = (revision = 1): RoomSnapshot => ({
  room: { id: 'room', code: 'ABCDEF7', gameId: 'game', phaseId: 'phase', revision, phase: 'vote', round: 1, playerCount: 6, seats: [], hostId: 'me', deadline: null, serverTime: 0, transcript: [], floor: { status: 'idle' }, humanSpeakingIds: [], votes: [], voteSubmissionCount: 0, suspended: false, voice: { enabled: false, available: false }, budget: { capUsd: 3, spentUsd: 0, reservedUsd: 0, mode: 'text' } },
  self: { seatId: 'me', teammates: [], investigations: [], legalTargetIds: ['other'], submitted: false, roleAcknowledged: true, mafiaMessages: [], capabilities: { ready: false, start: false, acknowledge: false, speak: false, vote: true, night: false, mafiaChat: false, rematch: false } },
})
class Socket {
  static instances: Socket[] = []
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onclose?: (event: { code: number }) => void
  onerror?: () => void
  send = vi.fn()
  close = vi.fn()
  constructor(readonly url: URL) { Socket.instances.push(this) }
  receive(snapshot: RoomSnapshot) { this.onmessage?.({ data: JSON.stringify({ type: 'snapshot', snapshot }) }) }
}
const fetchMock = vi.fn()
beforeEach(() => {
  sessionStorage.clear(); Socket.instances = []; fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock); vi.stubGlobal('WebSocket', Socket)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
async function connected() {
  sessionStorage.setItem('mafia.room', 'ABCDEF7')
  fetchMock.mockResolvedValueOnce(response(state())).mockResolvedValueOnce(response({ ticket: 'single-use-secret', wsUrl: 'wss://rooms.example.test/api/rooms/socket' }))
  const hook = renderHook(useRoomClient)
  await waitFor(() => expect(Socket.instances.length).toBe(1))
  const socket = Socket.instances[0]
  act(() => { socket.onopen?.(); socket.receive(state()) })
  return { ...hook, socket }
}

describe('authenticated room transport', () => {
  it('sends credentials only through same-origin HTTP and a ticket only in the first socket frame', async () => {
    const { result, socket } = await connected()
    expect(result.current.connection).toBe('connected')
    expect(socket.url.toString()).not.toContain('single-use-secret')
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'auth', ticket: 'single-use-secret' }))
    expect(fetchMock.mock.calls[0][1].credentials).toBe('same-origin')
  })
  it('ignores older snapshots but permits private updates at the same public revision', async () => {
    const { result, socket } = await connected()
    act(() => { socket.receive(state(4)); socket.receive(state(2)) })
    expect(result.current.snapshot?.room.revision).toBe(4)
    const privateUpdate = state(4); privateUpdate.self.submitted = true
    act(() => socket.receive(privateUpdate))
    expect(result.current.snapshot?.self.submitted).toBe(true)
  })
  it('includes game and phase identity and rejects failed commands back to the form', async () => {
    const { result, socket } = await connected()
    fetchMock.mockResolvedValueOnce(response({ error: 'That phase has ended.' }, 409))
    await act(async () => { await expect(result.current.command({ type: 'vote', payload: { targetId: 'other' } })).rejects.toThrow('That phase has ended.') })
    expect(result.current.error).toContain('phase has ended')
    const sent = JSON.parse(fetchMock.mock.calls.at(-1)![1].body)
    expect(sent).toMatchObject({ gameId: 'game', phaseId: 'phase', type: 'vote', payload: { targetId: 'other' } })
    expect(sent.commandId).toMatch(/^[a-f0-9-]{36}$/)
    expect(sent.seatId).toBeUndefined()
    act(() => socket.receive(state(2)))
    expect(result.current.error).toContain('phase has ended')
  })
  it('sends a valid command from plain HTTP where randomUUID is unavailable', async () => {
    const { result } = await connected()
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    fetchMock.mockResolvedValueOnce(response(state(2)))
    await act(async () => result.current.command({ type: 'vote', payload: { targetId: 'other' } }))
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).commandId).toMatch(/^[0-9a-f]{32}$/)
  })
  it('stops retrying an expired membership and allows a new room', async () => {
    sessionStorage.setItem('mafia.room', 'EXPIRED')
    fetchMock.mockResolvedValue(response({ error: 'That room has expired.' }, 404))
    const { result } = renderHook(useRoomClient)
    await waitFor(() => expect(result.current.error).toContain('expired'))
    expect(result.current.connection).toBe('offline')
    expect(sessionStorage.getItem('mafia.room')).toBeNull()
    expect(Socket.instances).toHaveLength(0)
  })
  it('does not fight another tab for the same seat', async () => {
    const { result, socket } = await connected()
    act(() => socket.onclose?.({ code: 4001 }))
    expect(result.current.connection).toBe('offline')
    expect(result.current.error).toContain('another tab')
    expect(Socket.instances).toHaveLength(1)
  })
  it('does not restore a departed room when an older command finishes late', async () => {
    const { result, socket } = await connected()
    let finish!: (response: Response) => void
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
    let pending!: Promise<void>
    act(() => { pending = result.current.command({ type: 'vote', payload: { targetId: 'other' } }) })
    act(() => socket.onclose?.({ code: 4001 }))
    await act(async () => { await result.current.leave() })
    await act(async () => { finish(response(state(5))); await pending })
    expect(result.current.snapshot).toBeNull()
    expect(result.current.connection).toBe('offline')
    expect(sessionStorage.getItem('mafia.room')).toBeNull()
  })
  it('handles invalid server response bodies without exposing a parser error', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>bad gateway</html>', { status: 502 }))
    await expect(roomRequest('/api/rooms')).rejects.toThrow('game server could not be reached')
  })
  it.each(['null', '"unexpected"', '<html>maintenance</html>'])('rejects an invalid successful response: %s', async (body) => {
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }))
    await expect(roomRequest('/api/rooms')).rejects.toThrow('invalid response')
  })
  it('keeps playing when browser storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Quota', 'QuotaExceededError') })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError') })
    fetchMock.mockImplementation(async (path: string) => response(path.endsWith('/ticket') ? { ticket: 'ticket' } : state()))
    const { result } = renderHook(useRoomClient)
    await act(async () => result.current.create({ name: 'Alice', avatarId: 'mara', playerCount: 6, mode: 'practice', voiceEnabled: false }))
    await waitFor(() => expect(Socket.instances).toHaveLength(1))
    act(() => Socket.instances[0].receive(state()))
    expect(result.current.connection).toBe('connected')
    expect(result.current.error).toBe('')
    await act(async () => result.current.leave())
    expect(result.current.snapshot).toBeNull()
  })
  it('exits cleanly if the room was already cleared before leave finishes', async () => {
    const { result } = await connected()
    fetchMock.mockResolvedValueOnce(response({ error: 'That room was not found.', code: 'ROOM_NOT_FOUND' }, 404))
    await act(async () => result.current.leave())
    expect(result.current.snapshot).toBeNull()
    expect(result.current.connection).toBe('offline')
    expect(result.current.error).toBe('')
    expect(sessionStorage.getItem('mafia.room')).toBeNull()
  })
  it('keeps the welcome screen usable after an invalid room response', async () => {
    fetchMock.mockResolvedValueOnce(response({ snapshot: null }))
    const { result } = renderHook(useRoomClient)
    await act(async () => {
      await expect(result.current.create({ name: 'Alice', avatarId: 'mara', playerCount: 6, mode: 'practice', voiceEnabled: false })).rejects.toThrow('invalid room')
    })
    expect(result.current.snapshot).toBeNull()
    expect(result.current.pending).toBe(false)
    expect(sessionStorage.getItem('mafia.room')).toBeNull()
  })
})
