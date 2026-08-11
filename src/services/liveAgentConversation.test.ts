import { describe, expect, it } from 'vitest'
import {
  AGENT_SEAT_SAFETY_LIMIT_MS,
  AGENT_SEAT_SAFETY_LIMIT_SECONDS,
  agentSeatSecondsRemaining,
} from './liveAgentConversation'

describe('live Agent seat safety cap', () => {
  it('counts down the internal per-seat safety ceiling independently from the round clock', () => {
    const startedAt = 10_000

    expect(agentSeatSecondsRemaining(startedAt, startedAt)).toBe(AGENT_SEAT_SAFETY_LIMIT_SECONDS)
    expect(agentSeatSecondsRemaining(startedAt, startedAt + 20_250)).toBe(35)
  })

  it('stops at zero after the seat limit', () => {
    const startedAt = 10_000

    expect(agentSeatSecondsRemaining(startedAt, startedAt + AGENT_SEAT_SAFETY_LIMIT_MS)).toBe(0)
    expect(agentSeatSecondsRemaining(startedAt, startedAt + AGENT_SEAT_SAFETY_LIMIT_MS + 5_000)).toBe(0)
  })
})
