// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyLocalRoomCommand,
  createLocalRoom,
  getLocalRoomSnapshot,
  joinLocalRoom,
  setLocalRoomMode,
} from './localRoomCoordinator'
import { useRoomClient } from './roomClient'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  setLocalRoomMode(false)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('local browser room coordinator', () => {
  it('runs a full 6-seat game lifecycle locally without a remote coordinator', () => {
    const created = createLocalRoom({
      name: 'Duncan',
      avatarId: 'cr1-433100',
      playerCount: 6,
      mode: 'practice',
      voiceEnabled: false,
    })
    expect(created.room.phase).toBe('lobby')
    expect(created.room.seats[0].avatarId).toBe('cr1-433100')

    const readied = applyLocalRoomCommand(created.room.code, {
      commandId: crypto.randomUUID(),
      gameId: null,
      phaseId: created.room.phaseId,
      type: 'ready',
      payload: { ready: true },
    })
    expect(readied.self.capabilities.start).toBe(true)

    const started = applyLocalRoomCommand(readied.room.code, {
      commandId: crypto.randomUUID(),
      gameId: null,
      phaseId: readied.room.phaseId,
      type: 'start',
    })
    expect(started.room.phase).toBe('role-reveal')
    expect(started.room.seats).toHaveLength(6)
    expect(started.self.role).toMatch(/mafia|sheriff|doctor|villager/)

    const afterAck = applyLocalRoomCommand(started.room.code, {
      commandId: crypto.randomUUID(),
      gameId: started.room.gameId,
      phaseId: started.room.phaseId,
      type: 'acknowledge',
    })
    expect(afterAck.room.phase).toBe('night')

    const restored = getLocalRoomSnapshot(started.room.code)
    expect(restored.self.role).toBe(started.self.role)

    applyLocalRoomCommand(started.room.code, {
      commandId: crypto.randomUUID(),
      gameId: started.room.gameId,
      phaseId: afterAck.room.phaseId,
      type: 'leave',
    })
    expect(() => getLocalRoomSnapshot(started.room.code)).toThrow(/expired/i)
    expect(localStorage.getItem('mafia.local.rooms.v1')).toBe('{}')
  })

  it('falls back seamlessly in useRoomClient when /api/rooms returns 503 COORDINATOR_UNCONFIGURED', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/tts') {
        return new Response(JSON.stringify({ available: false }), { status: 200 })
      }
      return new Response(
        JSON.stringify({ error: 'The game server has not been connected yet.', code: 'COORDINATOR_UNCONFIGURED' }),
        { status: 503 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderHook(useRoomClient)
    await act(async () => {
      await result.current.create({
        name: 'Duncan',
        avatarId: 'cr1-210400',
        playerCount: 6,
        mode: 'online',
        voiceEnabled: true,
      })
    })

    await waitFor(() => expect(result.current.connection).toBe('connected'))
    expect(result.current.snapshot?.room.seats[0].avatarId).toBe('cr1-210400')

    await act(async () => {
      await result.current.command({ type: 'ready', payload: { ready: true } })
    })
    await act(async () => {
      await result.current.command({ type: 'start' })
    })
    expect(result.current.snapshot?.room.phase).toBe('role-reveal')

    expect(() =>
      joinLocalRoom({ code: 'NOTREAL', name: 'Guest', avatarId: 'theo' }),
    ).toThrow(/not found/i)
  })
})
