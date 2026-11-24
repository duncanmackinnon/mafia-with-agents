const writers = new Map<string, Promise<unknown>>()

/** Serialize Cloud permission writes with webhook reads in the single coordinator deployment. */
export async function withMediaRoomLock<T>(roomName: string, work: () => Promise<T>): Promise<T> {
  const prior = writers.get(roomName) ?? Promise.resolve()
  const task = prior.catch(() => undefined).then(work)
  writers.set(roomName, task)
  try { return await task } finally { if (writers.get(roomName) === task) writers.delete(roomName) }
}

export function isMissingMediaParticipant(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const value = error as { code?: string; status?: number; statusCode?: number }
  return value.code === 'not_found' || value.status === 404 || value.statusCode === 404
}
