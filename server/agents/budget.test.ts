import { describe, expect, it } from 'vitest'
import { createBudgetState, GameBudget, localCostLedger, reserveSpeechCharacters, reserveTranscriptionLease } from './budget.js'

describe('one reservation ledger for model and voice spending', () => {
  it('protects $0.60 for decisions and $0.30 for shutdown from ordinary voice spending', () => {
    const budget = new GameBudget()
    expect(budget.reserve('voice', 2_100_000, 'voice')).toBeDefined()
    expect(budget.reserve('speech', 1, 'extra')).toBeUndefined()
    expect(budget.reserve('essential', 600_000, 'decisive')).toBeDefined()
    expect(budget.reserve('essential', 1, 'overhead cannot be stolen')).toBeUndefined()
    expect(budget.reserve('overhead', 300_000, 'shutdown')).toBeDefined()
    expect(budget.summary()).toMatchObject({ remainingMicros: 0, reservedMicros: 3_000_000, exhausted: true })
  })
  it('admits simultaneous independent reservations atomically', async () => {
    const budget = new GameBudget()
    const ledger = localCostLedger(budget)
    const result = await Promise.all(Array.from({ length: 100 }, (_, index) => ledger.reserve(index % 2 ? 'voice' : 'speech', 100_000, `work-${index}`)))
    expect(result.filter(Boolean)).toHaveLength(21)
    expect(budget.summary().reservedMicros).toBe(2_100_000)
  })
  it('counts completed but unusable reasoning output and only releases proven unused maximum', () => {
    const budget = new GameBudget()
    const reservation = budget.reserve('essential', 70_000, 'incomplete')!
    budget.settle(reservation.id, 48_000)
    expect(budget.summary()).toMatchObject({ spentMicros: 48_000, reservedMicros: 0, remainingMicros: 2_952_000 })
  })
  it('retains uncertain charges through a snapshot and restart', () => {
    const budget = new GameBudget()
    budget.reserve('voice', 99_999, 'lost socket')
    const restored = new GameBudget(budget.snapshot())
    restored.recoverInFlight()
    expect(restored.summary()).toMatchObject({ reservedMicros: 99_999, unknownCharges: 1 })
    expect(() => restored.releaseUndispatched('cost-1')).toThrow()
    restored.settle('cost-1', 25_000)
    expect(restored.summary()).toMatchObject({ reservedMicros: 0, spentMicros: 25_000 })
  })
  it('settles idempotently and rejects conflicting receipts', () => {
    const budget = new GameBudget()
    const { id } = budget.reserve('voice', 100, 'work')!
    budget.settle(id, 40); budget.settle(id, 40)
    expect(() => budget.settle(id, 41)).toThrow('Conflicting')
    expect(budget.summary().spentMicros).toBe(40)
  })
  it('caps Astra at two actual attempts, including interrupted unknown attempts', () => {
    const budget = new GameBudget()
    expect(budget.reserve('astra', 250_001, 'too large')).toBeUndefined()
    const first = budget.reserve('astra', 250_000, 'attempt-1')!
    budget.markUnknown(first.id)
    const second = budget.reserve('astra', 250_000, 'attempt-2')!
    budget.settle(second.id, 2_000)
    expect(budget.reserve('astra', 1, 'attempt-3')).toBeUndefined()
    expect(budget.reserve('essential', 40_000, 'Terra still allowed')).toBeDefined()
  })
  it('can release an undispatched attempt, without pretending an unknown attempt is free', () => {
    const budget = new GameBudget()
    const first = budget.reserve('astra', 250_000, 'cancelled in queue')!
    budget.releaseUndispatched(first.id)
    expect(budget.reserve('astra', 250_000, 'actual 1')).toBeDefined()
    expect(budget.reserve('astra', 250_000, 'actual 2')).toBeDefined()
    expect(() => budget.settle(first.id, 10)).toThrow()
  })
  it('counts transmitted streams separately and Unicode characters once', () => {
    const budget = new GameBudget()
    expect(reserveTranscriptionLease(budget, 3, 30, 'three people')?.maximumMicros).toBe(9_750)
    expect(reserveSpeechCharacters(budget, 'Hi 😀', 'speech')?.maximumMicros).toBe(200)
    expect(reserveTranscriptionLease(budget, 0, 30, 'invalid')).toBeUndefined()
  })
  it('makes unexpectedly high confirmed usage visible and stops new admission', () => {
    const budget = new GameBudget(createBudgetState(100))
    const reservation = budget.reserve('voice', 70, 'receipt')!
    budget.settle(reservation.id, 101)
    expect(budget.summary()).toMatchObject({ spentMicros: 101, exhausted: true })
    expect(budget.reserve('overhead', 1, 'no')).toBeUndefined()
  })
  it('rejects malformed persisted money and invalid purposes', () => {
    expect(() => createBudgetState(-1)).toThrow()
    const budget = new GameBudget()
    expect(() => budget.reserve('voice', NaN, 'bad')).toThrow()
    expect(() => budget.reserve('bogus' as 'voice', 1, 'bad')).toThrow()
    const state = budget.snapshot()
    state.essentialReserveMicros = 4_000_000
    expect(() => new GameBudget(state)).toThrow()
  })
  it('does not expose mutable state through snapshots or reservations', () => {
    const budget = new GameBudget()
    const entry = budget.reserve('voice', 100, 'test')!
    entry.maximumMicros = 0
    const state = budget.snapshot(); state.reservations[0].maximumMicros = 0
    expect(budget.summary().reservedMicros).toBe(100)
  })
})
