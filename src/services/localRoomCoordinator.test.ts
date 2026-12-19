// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyLocalRoomCommand,
  createLocalRoom,
  getLocalRoomSnapshot,
  joinLocalRoom,
  setLocalRoomMode,
  subscribeLocalRoom,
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
  it('runs a full 6-seat game lifecycle locally without a remote coordinator', async () => {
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
    expect(afterAck.room.phase).toBe('discussion')
    expect(afterAck.room.round).toBe(0)
    expect(afterAck.self.capabilities.speak).toBe(true)

    const spoken = applyLocalRoomCommand(started.room.code, {
      commandId: crypto.randomUUID(),
      gameId: started.room.gameId,
      phaseId: afterAck.room.phaseId,
      type: 'statement',
      payload: { text: 'Hello everyone before Night 1.' },
    })
    expect(spoken.room.transcript.at(-1)?.text).toBe('Hello everyone before Night 1.')

    const called = applyLocalRoomCommand(started.room.code, {
      commandId: crypto.randomUUID(),
      gameId: started.room.gameId,
      phaseId: spoken.room.phaseId,
      type: 'advance',
    })
    // Single player calling Begin Night 1 registers 1 of 4 toward majority quorum instead of unilaterally jumping to Night.
    expect(called.room.phase).toBe('discussion')
    expect(called.room.voteCallIds).toHaveLength(1)
    expect(called.room.voteCallQuorum).toBe(4)

    // After bots greet and reach majority ready, local coordinator smoothly advances to Night 1 well before the 60s timer.
    vi.useFakeTimers()
    let inNight = called
    try {
      const stop = subscribeLocalRoom(
        started.room.code,
        (snap) => { inNight = snap },
        () => undefined,
      )
      try {
        await vi.advanceTimersByTimeAsync(25_000)
      } finally {
        stop()
      }
    } finally {
      vi.useRealTimers()
    }
    expect(inNight.room.phase).toBe('night')
    expect(inNight.room.round).toBe(1)

    const restored = getLocalRoomSnapshot(started.room.code)
    expect(restored.self.role).toBe(started.self.role)

    applyLocalRoomCommand(started.room.code, {
      commandId: crypto.randomUUID(),
      gameId: started.room.gameId,
      phaseId: inNight.room.phaseId,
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

  it('auto-advances local night to daybreak once all humans and agents with night actions complete them', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(100_000)
      const created = createLocalRoom({
        name: 'Duncan',
        avatarId: 'cr1-433100',
        playerCount: 6,
        mode: 'online',
        voiceEnabled: false,
      }, 100_000)
      const readied = applyLocalRoomCommand(created.room.code, {
        commandId: crypto.randomUUID(),
        gameId: null,
        phaseId: created.room.phaseId,
        type: 'ready',
        payload: { ready: true },
      }, 100_000)
      const started = applyLocalRoomCommand(readied.room.code, {
        commandId: crypto.randomUUID(),
        gameId: null,
        phaseId: readied.room.phaseId,
        type: 'start',
      }, 100_000)
      const opening = applyLocalRoomCommand(started.room.code, {
        commandId: crypto.randomUUID(),
        gameId: started.room.gameId,
        phaseId: started.room.phaseId,
        type: 'acknowledge',
      }, 100_000)
      let latest = applyLocalRoomCommand(started.room.code, {
        commandId: crypto.randomUUID(),
        gameId: started.room.gameId,
        phaseId: opening.room.phaseId,
        type: 'advance',
      }, 100_000)

      const stop = subscribeLocalRoom(
        started.room.code,
        (snap) => { latest = snap },
        () => undefined,
      )
      try {
        // Bots greet and reach majority ready for Night 1 well before the 60s opening timer.
        await vi.advanceTimersByTimeAsync(35_000)
        expect(latest.room.phase).toBe('night')

        if (latest.self.capabilities.night) {
          latest = applyLocalRoomCommand(started.room.code, {
            commandId: crypto.randomUUID(),
            gameId: started.room.gameId,
            phaseId: latest.room.phaseId,
            type: 'night',
            payload: { targetId: latest.self.legalTargetIds[0] },
          }, Date.now())
        }
        // Advance far less than the 45-second night timer; agents submit and night auto-advances to dawn.
        await vi.advanceTimersByTimeAsync(4_000)
        expect(latest.room.phase).toBe('dawn')
      } finally {
        stop()
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
