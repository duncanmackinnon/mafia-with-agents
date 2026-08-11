export const SIX_PLAYER_DISCUSSION_SECONDS = 3 * 60
export const TWELVE_PLAYER_DISCUSSION_SECONDS = 6 * 60

export function discussionDurationSeconds(playerCount: number) {
  return playerCount >= 12
    ? TWELVE_PLAYER_DISCUSSION_SECONDS
    : SIX_PLAYER_DISCUSSION_SECONDS
}

export function discussionSecondsRemaining(deadline: number, now = Date.now()) {
  return Math.max(0, Math.ceil((deadline - now) / 1_000))
}

export function formatDiscussionTime(seconds: number) {
  const safeSeconds = Math.max(0, Math.floor(seconds))
  const minutes = Math.floor(safeSeconds / 60)
  const remainder = safeSeconds % 60
  return `${minutes}:${remainder.toString().padStart(2, '0')}`
}

export function describeDiscussionTime(seconds: number) {
  const safeSeconds = Math.max(0, Math.ceil(seconds))
  const minutes = Math.floor(safeSeconds / 60)
  const remainder = safeSeconds % 60
  const minuteLabel = `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  const secondLabel = `${remainder} ${remainder === 1 ? 'second' : 'seconds'}`
  return `Discussion time remaining: ${minuteLabel}, ${secondLabel}`
}
