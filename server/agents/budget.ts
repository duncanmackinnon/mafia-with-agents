/** Integer millionths of a US dollar avoid floating point overspend at admission. */
export const GAME_BUDGET_MICROS = 3_000_000
export const ESSENTIAL_RESERVE_MICROS = 600_000
export const OVERHEAD_RESERVE_MICROS = 300_000

export type BudgetPurpose = 'essential' | 'routine' | 'speech' | 'voice' | 'astra' | 'overhead'
export type ReservationStatus = 'pending' | 'unknown' | 'settled' | 'released'

export interface BudgetReservation {
  id: string
  purpose: BudgetPurpose
  maximumMicros: number
  chargedMicros: number
  status: ReservationStatus
  createdAt: number
  reference: string
}

export interface BudgetState {
  version: 1
  currency: 'USD'
  limitMicros: number
  essentialReserveMicros: number
  overheadReserveMicros: number
  sequence: number
  reservations: BudgetReservation[]
}

export interface BudgetSummary {
  limitMicros: number
  spentMicros: number
  reservedMicros: number
  remainingMicros: number
  discretionaryMicros: number
  unknownCharges: number
  exhausted: boolean
}

/** Implement each operation under the same durable room lock used by media. */
export interface CostLedger {
  reserve(purpose: BudgetPurpose, maximumMicros: number, reference: string): Promise<{ id: string } | undefined>
  settle(id: string, chargedMicros: number): Promise<void>
  markUnknown(id: string): Promise<void>
  releaseUndispatched(id: string): Promise<void>
  summary(): Promise<BudgetSummary>
}

export function localCostLedger(budget: GameBudget): CostLedger {
  return {
    reserve: async (purpose, maximum, reference) => budget.reserve(purpose, maximum, reference),
    settle: async (id, charge) => { budget.settle(id, charge) },
    markUnknown: async (id) => { budget.markUnknown(id) },
    releaseUndispatched: async (id) => { budget.releaseUndispatched(id) },
    summary: async () => budget.summary(),
  }
}

function amount(value: number, name: string) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer.`)
  return value
}

export function createBudgetState(limitMicros = GAME_BUDGET_MICROS): BudgetState {
  amount(limitMicros, 'Budget limit')
  return {
    version: 1,
    currency: 'USD',
    limitMicros,
    essentialReserveMicros: Math.min(ESSENTIAL_RESERVE_MICROS, Math.floor(limitMicros * 0.2)),
    overheadReserveMicros: Math.min(OVERHEAD_RESERVE_MICROS, Math.floor(limitMicros * 0.1)),
    sequence: 0,
    reservations: [],
  }
}

function committed(reservation: BudgetReservation) {
  if (reservation.status === 'released') return 0
  return reservation.status === 'settled' ? reservation.chargedMicros : reservation.maximumMicros
}

/**
 * One ledger per authoritative game lease. reserve() is synchronous and atomic
 * within that lease. Persist snapshot() before dispatching a paid request.
 * Distributed writers must acquire the room's database lease before using it.
 */
export class GameBudget {
  private readonly state: BudgetState

  constructor(state: BudgetState = createBudgetState()) {
    this.state = structuredClone(state)
    if (state.version !== 1 || state.currency !== 'USD') throw new Error('Unsupported budget format.')
    amount(state.limitMicros, 'Budget limit')
    amount(state.essentialReserveMicros, 'Essential reserve')
    amount(state.overheadReserveMicros, 'Overhead reserve')
    amount(state.sequence, 'Reservation sequence')
    if (state.essentialReserveMicros + state.overheadReserveMicros > state.limitMicros) {
      throw new Error('Protected reserves exceed the game budget.')
    }
    const seen = new Set<string>()
    for (const entry of this.state.reservations) {
      if (seen.has(entry.id)) throw new Error('Duplicate budget reservation.')
      seen.add(entry.id)
      amount(entry.maximumMicros, 'Reservation maximum')
      amount(entry.chargedMicros, 'Reservation charge')
      if (!['essential', 'routine', 'speech', 'voice', 'astra', 'overhead'].includes(entry.purpose)) throw new Error('Invalid reservation purpose.')
      if (!['pending', 'unknown', 'settled', 'released'].includes(entry.status)) throw new Error('Invalid reservation status.')
    }
  }

  snapshot(): BudgetState {
    return structuredClone(this.state)
  }

  private protectedRemaining(purpose: 'essential' | 'overhead') {
    const allocated = purpose === 'essential' ? this.state.essentialReserveMicros : this.state.overheadReserveMicros
    const used = this.state.reservations.filter((entry) => entry.purpose === purpose).reduce((sum, entry) => sum + committed(entry), 0)
    return Math.max(0, allocated - used)
  }

  summary(): BudgetSummary {
    let spentMicros = 0
    let reservedMicros = 0
    let unknownCharges = 0
    for (const entry of this.state.reservations) {
      if (entry.status === 'settled') spentMicros += entry.chargedMicros
      else if (entry.status !== 'released') reservedMicros += entry.maximumMicros
      if (entry.status === 'unknown') unknownCharges += 1
    }
    const remainingMicros = Math.max(0, this.state.limitMicros - spentMicros - reservedMicros)
    const discretionaryMicros = Math.max(0, remainingMicros - this.protectedRemaining('essential') - this.protectedRemaining('overhead'))
    return { limitMicros: this.state.limitMicros, spentMicros, reservedMicros, remainingMicros, discretionaryMicros, unknownCharges, exhausted: remainingMicros === 0 }
  }

  reserve(purpose: BudgetPurpose, maximumMicros: number, reference: string, now = Date.now()): BudgetReservation | undefined {
    if (!['essential', 'routine', 'speech', 'voice', 'astra', 'overhead'].includes(purpose)) throw new Error('Invalid reservation purpose.')
    amount(maximumMicros, 'Reservation maximum')
    if (!maximumMicros) return undefined
    const summary = this.summary()
    const protectedMicros = (purpose === 'essential' ? 0 : this.protectedRemaining('essential'))
      + (purpose === 'overhead' ? 0 : this.protectedRemaining('overhead'))
    if (maximumMicros > summary.remainingMicros - protectedMicros) return undefined
    if (purpose === 'astra') {
      // Retrying an uncertain request consumes another slot and reservation.
      const attempted = this.state.reservations.filter((entry) => entry.purpose === 'astra' && entry.status !== 'released').length
      if (attempted >= 2 || maximumMicros > 250_000) return undefined
    }
    this.state.sequence += 1
    const entry: BudgetReservation = {
      id: `cost-${this.state.sequence}`,
      purpose,
      maximumMicros,
      chargedMicros: 0,
      status: 'pending',
      createdAt: now,
      reference: reference.slice(0, 200),
    }
    this.state.reservations.push(entry)
    return structuredClone(entry)
  }

  /** Called only with confirmed usage; includes cost of unusable model output. */
  settle(id: string, chargedMicros: number) {
    amount(chargedMicros, 'Confirmed charge')
    const entry = this.find(id)
    if (entry.status === 'released') throw new Error('Cannot charge a released reservation.')
    if (entry.status === 'settled') {
      if (entry.chargedMicros !== chargedMicros) throw new Error('Conflicting confirmed charge.')
      return
    }
    // Keep a provider overcharge visible; do not conceal it by clamping to the reservation.
    entry.chargedMicros = chargedMicros
    entry.status = 'settled'
  }

  /** Abort/network errors are not evidence that the provider charged nothing. */
  markUnknown(id: string) {
    const entry = this.find(id)
    if (entry.status === 'pending') entry.status = 'unknown'
  }

  /** Only for work definitely never dispatched, or a confirmed zero charge. */
  releaseUndispatched(id: string) {
    const entry = this.find(id)
    if (entry.status !== 'pending') throw new Error('Only undispatched pending work can be released.')
    entry.status = 'released'
  }

  /** A restart cannot establish whether a previously pending request was charged. */
  recoverInFlight() {
    for (const entry of this.state.reservations) if (entry.status === 'pending') entry.status = 'unknown'
  }

  private find(id: string) {
    const entry = this.state.reservations.find((item) => item.id === id)
    if (!entry) throw new Error('Unknown budget reservation.')
    return entry
  }
}

export const FREE_TEXT_NOTICE = 'AI and voice budget reached — continuing with free text bots.'

export function reserveSpeechCharacters(budget: GameBudget, text: string, reference: string) {
  // Flash/Turbo: $0.05 per 1,000 Unicode characters. Include submitted spaces.
  return budget.reserve('voice', Math.ceil(Array.from(text).length * 50), reference)
}

export function reserveTranscriptionLease(budget: GameBudget, streams: number, seconds: number, reference: string) {
  if (!Number.isInteger(streams) || streams < 1 || !Number.isFinite(seconds) || seconds <= 0) return undefined
  // Scribe realtime: $0.39 / audio hour, each independently transmitted stream.
  return budget.reserve('voice', Math.ceil(streams * seconds * 390_000 / 3_600), reference)
}
