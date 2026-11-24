export class StaleAgentWorkError extends Error {
  constructor() { super('The agent observation is no longer current.'); this.name = 'AbortError' }
}

export class WorkPool {
  private running = 0
  private readonly pending: { priority: number; start: () => void; cancel: () => void; signal?: AbortSignal }[] = []
  constructor(readonly concurrency: number) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('Concurrency must be positive.')
  }

  run<T>(work: () => Promise<T>, signal?: AbortSignal, priority = 0): Promise<T> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      const item = {
        priority,
        signal,
        cancel: () => {
          const index = this.pending.indexOf(item)
          if (index >= 0) this.pending.splice(index, 1)
          signal?.removeEventListener('abort', item.cancel)
          reject(signal?.reason ?? new StaleAgentWorkError())
        },
        start: () => {
          signal?.removeEventListener('abort', item.cancel)
          if (signal?.aborted) { reject(signal.reason); this.pump(); return }
          this.running += 1
          void work().then(resolve, reject).finally(() => { this.running -= 1; this.pump() })
        },
      }
      signal?.addEventListener('abort', item.cancel, { once: true })
      this.pending.push(item)
      this.pending.sort((left, right) => right.priority - left.priority)
      this.pump()
    })
  }

  private pump() {
    while (this.running < this.concurrency && this.pending.length) this.pending.shift()!.start()
  }
}

// Process-wide bound supplements the durable room/provider admission policy.
export const sharedProviderPool = new WorkPool(12)

export function linkedController(signal?: AbortSignal, deadline?: number, now = Date.now()) {
  const controller = new AbortController()
  const abort = () => controller.abort(signal?.reason ?? new StaleAgentWorkError())
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  const timer = deadline === undefined ? undefined : setTimeout(() => controller.abort(new StaleAgentWorkError()), Math.max(0, deadline - now))
  return {
    controller,
    dispose: () => { signal?.removeEventListener('abort', abort); if (timer !== undefined) clearTimeout(timer) },
  }
}
