import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConnectionState, CreateRoomInput, JoinRoomInput, RoomAction, RoomCommand, RoomSnapshot } from '../shared/rooms'
import {
  applyLocalRoomCommand,
  createLocalRoom,
  getLocalRoomSnapshot,
  isLocalRoomMode,
  joinLocalRoom,
  LocalCoordinatorError,
  setLocalRoomMode,
  subscribeLocalRoom,
} from './localRoomCoordinator'

export class RoomRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
    this.name = 'RoomRequestError'
  }
}

// Storage is a convenience, not a prerequisite for playing (private browsing may deny it).
function savedRoom(): string {
  try { return sessionStorage.getItem('mafia.room') || '' } catch { return '' }
}
function rememberRoom(code: string) {
  try {
    if (code) sessionStorage.setItem('mafia.room', code)
    else sessionStorage.removeItem('mafia.room')
  } catch { /* The current in-memory session can still connect and play. */ }
}

function isCoordinatorUnavailable(cause: unknown): boolean {
  return cause instanceof RoomRequestError && cause.status === 503 && cause.code === 'COORDINATOR_UNCONFIGURED'
}

function fromLocalCall(fn: () => RoomSnapshot): RoomSnapshot {
  try {
    return fn()
  } catch (cause) {
    if (cause instanceof LocalCoordinatorError) {
      throw new RoomRequestError(cause.message, cause.status)
    }
    throw cause
  }
}

export async function roomRequest<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const result: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = result && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
      ? result.error : 'The game server could not be reached. Please try again.'
    const code = result && typeof result === 'object' && 'code' in result && typeof result.code === 'string'
      ? result.code : undefined
    throw new RoomRequestError(message, response.status, code)
  }
  if (!result || typeof result !== 'object') throw new RoomRequestError('The game server returned an invalid response. Please try again.', 502)
  return result as T
}

function unpack(value: RoomSnapshot | { snapshot: RoomSnapshot }): RoomSnapshot {
  const snapshot = 'snapshot' in value ? value.snapshot : value
  if (!snapshot?.room?.id || !snapshot.room.code || !snapshot.self?.seatId) {
    throw new RoomRequestError('The game server returned an invalid room. Please try again.', 502)
  }
  return snapshot
}

export function useRoomClient() {
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null)
  const [connection, setConnection] = useState<ConnectionState>('offline')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [code, setCode] = useState(savedRoom)
  const current = useRef(snapshot)
  const busy = useRef(false)
  const lifecycleEpoch = useRef(0)
  const activeOperation = useRef(0)
  const accept = useCallback((incoming: RoomSnapshot, entering = false) => {
    if (!incoming?.room || !incoming?.self) return
    const previous = current.current
    if (previous && previous.room.id !== incoming.room.id && !entering) return
    if (previous?.room.id === incoming.room.id && previous.room.revision > incoming.room.revision) return
    current.current = incoming
    setSnapshot(incoming)
  }, [])

  useEffect(() => {
    if (!code) return
    if (isLocalRoomMode()) {
      setConnection('connecting')
      let needsInitialSnapshot = true
      return subscribeLocalRoom(
        code,
        (incoming) => {
          accept(incoming)
          setConnection('connected')
          if (needsInitialSnapshot) {
            needsInitialSnapshot = false
            setError('')
          }
        },
        (reason) => {
          lifecycleEpoch.current++; activeOperation.current++; busy.current = false; setPending(false)
          setLocalRoomMode(false)
          rememberRoom(''); current.current = null; setSnapshot(null); setCode(''); setConnection('offline')
          setError(reason)
        },
      )
    }

    let disposed = false
    let socket: WebSocket | undefined
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let connectionTimer: ReturnType<typeof setTimeout> | undefined
    let localStop: (() => void) | undefined
    let attempts = 0
    const abort = new AbortController()
    const connect = async () => {
      if (disposed) return
      setConnection(current.current ? 'reconnecting' : 'connecting')
      try {
        const initial = unpack(await roomRequest<RoomSnapshot>(`/api/rooms/${encodeURIComponent(code)}`, undefined, abort.signal))
        if (disposed) return
        accept(initial)
        const auth = await roomRequest<{ ticket: string; wsUrl?: string }>(`/api/rooms/${encodeURIComponent(code)}/ticket`, {}, abort.signal)
        if (disposed) return
        const target = new URL(auth.wsUrl || '/api/rooms/socket', location.href)
        if (target.protocol === 'http:') target.protocol = 'ws:'
        if (target.protocol === 'https:') target.protocol = 'wss:'
        const candidate = new WebSocket(target)
        let authenticated = false
        socket = candidate
        connectionTimer = setTimeout(() => { if (!disposed && socket === candidate) candidate.close() }, 12_000)
        candidate.onopen = () => candidate.send(JSON.stringify({ type: 'auth', ticket: auth.ticket }))
        candidate.onmessage = (message) => {
          if (disposed || socket !== candidate) return
          try {
            const event = JSON.parse(String(message.data))
            if (event.type === 'error') { setError(event.error || 'The room connection was interrupted.'); return }
            const next = event.snapshot || (event.room && event.self ? event : null)
            if (next) {
              accept(next)
              if (!authenticated) {
                authenticated = true
                clearTimeout(connectionTimer)
                setConnection('connected')
                setError('')
                attempts = 0
              }
            }
          } catch { /* Ignore malformed transport frames; only snapshots affect presentation. */ }
        }
        candidate.onclose = (event) => {
          if (disposed || socket !== candidate) return
          clearTimeout(connectionTimer)
          if (event.code === 4001) { setConnection('offline'); setError('This seat is connected in another tab. Return to that tab, or reload this one to reconnect.'); return }
          scheduleRetry()
        }
        candidate.onerror = () => candidate.close()
      } catch (cause) {
        if (disposed) return
        if (isCoordinatorUnavailable(cause)) {
          try {
            const restored = getLocalRoomSnapshot(code)
            setLocalRoomMode(true)
            accept(restored)
            setConnection('connected')
            setError('')
            localStop = subscribeLocalRoom(
              code,
              (incoming) => accept(incoming),
              (reason) => {
                lifecycleEpoch.current++; activeOperation.current++; busy.current = false; setPending(false)
                setLocalRoomMode(false); rememberRoom(''); current.current = null; setSnapshot(null); setCode(''); setConnection('offline'); setError(reason)
              },
            )
            return
          } catch (localErr) {
            lifecycleEpoch.current++; activeOperation.current++; busy.current = false; setPending(false)
            setLocalRoomMode(false)
            rememberRoom(''); current.current = null; setSnapshot(null); setCode(''); setConnection('offline')
            setError(localErr instanceof Error ? localErr.message : 'That room has expired.')
            return
          }
        }
        setError(cause instanceof Error ? cause.message : 'Could not reconnect to this room.')
        if (cause instanceof RoomRequestError && [401, 403, 404, 410].includes(cause.status)) {
          lifecycleEpoch.current++; activeOperation.current++; busy.current = false; setPending(false)
          rememberRoom(''); current.current = null; setSnapshot(null); setCode(''); setConnection('offline'); return
        }
        scheduleRetry()
      }
    }
    function scheduleRetry() {
      if (disposed) return
      setConnection('reconnecting')
      clearTimeout(retryTimer)
      retryTimer = setTimeout(() => void connect(), Math.min(10_000, 750 * 2 ** Math.min(attempts++, 4)))
    }
    void connect()
    return () => { disposed = true; abort.abort(); clearTimeout(retryTimer); clearTimeout(connectionTimer); socket?.close(); localStop?.() }
  }, [accept, code])

  const perform = useCallback(async (operation: () => Promise<RoomSnapshot>, enter = false) => {
    if (busy.current) throw new Error('Please wait for your previous action to finish.')
    busy.current = true; setPending(true); setError('')
    const epoch = lifecycleEpoch.current
    const operationId = ++activeOperation.current
    try {
      const next = unpack(await operation())
      if (epoch !== lifecycleEpoch.current || operationId !== activeOperation.current) return
      accept(next, enter)
      if (enter) {
        rememberRoom(next.room.code)
        setCode(next.room.code)
      }
    } catch (cause) { if (epoch === lifecycleEpoch.current) setError(cause instanceof Error ? cause.message : 'Something went wrong. Please try again.'); throw cause }
    finally { if (operationId === activeOperation.current) { busy.current = false; setPending(false) } }
  }, [accept])

  const create = useCallback((input: CreateRoomInput) => perform(async () => {
    setLocalRoomMode(false)
    try {
      return await roomRequest<RoomSnapshot>('/api/rooms', input)
    } catch (cause) {
      if (isCoordinatorUnavailable(cause)) {
        return fromLocalCall(() => createLocalRoom(input))
      }
      throw cause
    }
  }, true), [perform])

  const join = useCallback((input: JoinRoomInput) => perform(async () => {
    setLocalRoomMode(false)
    try {
      return await roomRequest<RoomSnapshot>('/api/rooms/join', input)
    } catch (cause) {
      if (isCoordinatorUnavailable(cause)) {
        return fromLocalCall(() => joinLocalRoom(input))
      }
      throw cause
    }
  }, true), [perform])

  const command = useCallback((action: RoomAction) => {
    const state = current.current
    if (!state || connection !== 'connected') return Promise.reject(new Error('Reconnect to your room before taking an action.'))
    // randomUUID is unavailable on HTTP LAN addresses, where getRandomValues still works.
    const commandId = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
    const request: RoomCommand = { ...action, commandId, gameId: state.room.gameId, phaseId: state.room.phaseId }
    if (isLocalRoomMode()) {
      return perform(async () => fromLocalCall(() => applyLocalRoomCommand(state.room.code, request)))
    }
    return perform(() => roomRequest(`/api/rooms/${encodeURIComponent(state.room.code)}/commands`, request))
  }, [connection, perform])

  const leave = useCallback(async () => {
    const state = current.current
    if (state && connection === 'connected') {
      try {
        await command({ type: 'leave' })
      } catch (cause) {
        if (!(cause instanceof RoomRequestError && [403, 404, 410].includes(cause.status))) throw cause
      }
    }
    lifecycleEpoch.current++; activeOperation.current++; busy.current = false; setPending(false)
    setLocalRoomMode(false)
    rememberRoom('')
    current.current = null; setSnapshot(null); setCode(''); setConnection('offline'); setError('')
  }, [command, connection])

  return { snapshot, connection, pending, error, localRoom: Boolean(snapshot) && isLocalRoomMode(), create, join, command, leave }
}
