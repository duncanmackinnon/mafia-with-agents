import { expect, it } from 'vitest'
import { evaluationOptions, runEvaluation } from './run.js'

it('requires separate explicit live and spending opt-ins before any provider setup', () => {
  expect(evaluationOptions([])).toEqual({ live: false, limit: 200, budgetMicros: 0 })
  for (const args of [['--live'], ['--budget-usd', '1'], ['--live', '--budget-usd', '4'], ['--live', '--budget-usd', 'NaN'], ['--limit', '201']]) expect(() => evaluationOptions(args)).toThrow()
  expect(evaluationOptions(['--live', '--budget-usd', '0.10', '--limit', '2'])).toEqual({ live: true, limit: 2, budgetMicros: 100_000 })
})

it('runs an offline report with zero provider cost and labeled evidence limits', async () => {
  const result = await runEvaluation(['--limit', '3'])
  expect(result.passed).toBe(3)
  expect(result.modelDecisions).toBe(0)
  expect(result.budget.spentMicros).toBe(0)
  expect(result.interpretation).toContain('does not establish full-game win rate')
})
