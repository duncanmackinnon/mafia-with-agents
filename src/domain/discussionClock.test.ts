import { describe, expect, it } from 'vitest'
import {
  discussionDurationSeconds,
  discussionSecondsRemaining,
  describeDiscussionTime,
  formatDiscussionTime,
} from './discussionClock'

describe('discussion clock', () => {
  it('gives six-player rounds three minutes and twelve-player rounds six minutes', () => {
    expect(discussionDurationSeconds(6)).toBe(180)
    expect(discussionDurationSeconds(12)).toBe(360)
  })

  it('counts down against one shared round deadline', () => {
    const deadline = 370_000

    expect(discussionSecondsRemaining(deadline, 10_000)).toBe(360)
    expect(discussionSecondsRemaining(deadline, 10_250)).toBe(360)
    expect(discussionSecondsRemaining(deadline, 70_001)).toBe(300)
    expect(discussionSecondsRemaining(deadline, 375_000)).toBe(0)
  })

  it('formats the central timer with stable minutes and seconds', () => {
    expect(formatDiscussionTime(360)).toBe('6:00')
    expect(formatDiscussionTime(179)).toBe('2:59')
    expect(formatDiscussionTime(0)).toBe('0:00')
    expect(describeDiscussionTime(179)).toBe('Discussion time remaining: 2 minutes, 59 seconds')
  })
})
