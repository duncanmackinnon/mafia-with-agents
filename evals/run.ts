import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { AgentRuntime } from '../server/agents/runtime.js'
import { GameBudget, createBudgetState, localCostLedger } from '../server/agents/budget.js'
import { updateSeatMemory } from '../server/agents/memory.js'
import { deterministicDecision } from '../server/agents/policy.js'
import { createOpenAIProvider } from '../server/providers/openai.js'
import { heldoutTacticalCases, tacticalFailures } from './tacticalCases.js'

interface EvaluationRow {
  id: string; role: string; family: string; source: 'model' | 'deterministic'
  passed: boolean; baselinePassed: boolean; failures: string[]; elapsedMs: number
}

export function evaluationOptions(args: string[]) {
  const live = args.includes('--live')
  const allowed = new Set(['--live', '--budget-usd', '--limit'])
  for (let index = 0; index < args.length; index++) {
    if (!allowed.has(args[index])) throw new Error(`Unknown evaluation argument: ${args[index]}`)
    if (args[index] !== '--live') index++
  }
  const value = (flag: string) => args.includes(flag) ? Number(args[args.indexOf(flag) + 1]) : undefined
  const budgetUsd = value('--budget-usd')
  const limit = value('--limit') ?? 200
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('Evaluation limit must be 1 to 200.')
  if (live && (budgetUsd === undefined || !Number.isFinite(budgetUsd) || budgetUsd <= 0 || budgetUsd > 3)) throw new Error('Live evaluations require an explicit --budget-usd above 0 and at most 3.')
  if (!live && budgetUsd !== undefined) throw new Error('A paid budget requires explicit --live. Offline evaluations are free.')
  return { live, limit, budgetMicros: live ? Math.floor(budgetUsd! * 1e6) : 0 }
}

export async function runEvaluation(args: string[]) {
  const options = evaluationOptions(args)
  // No provider is constructed and no credential is accessed without both opt-ins.
  if (options.live && process.env.PROVIDER_RATES_VERIFIED !== 'true') throw new Error('Verify current provider tariffs and set PROVIDER_RATES_VERIFIED=true before a live evaluation.')
  const provider = options.live ? createOpenAIProvider({ apiKey: process.env.OPENAI_API_KEY ?? '' }) : undefined
  const budget = new GameBudget(createBudgetState(options.budgetMicros))
  const ledger = localCostLedger(budget)
  const rows: EvaluationRow[] = []
  for (const test of heldoutTacticalCases().slice(0, options.limit)) {
    const memory = test.previousObservation ? updateSeatMemory(test.previousObservation) : undefined
    const baseline = deterministicDecision(test.observation, updateSeatMemory(test.observation, memory))
    const runtime = new AgentRuntime({ provider, costLedger: ledger, snapshot: { version: 1, memories: memory ? [memory] : [], budgetTextGames: [] } })
    const started = performance.now()
    const candidate = await runtime.decide(test.observation)
    const failures = tacticalFailures(test, candidate)
    rows.push({ id: test.id, role: test.role, family: test.tactic, source: candidate.source, passed: !failures.length, baselinePassed: !tacticalFailures(test, baseline).length, failures, elapsedMs: Math.round(performance.now() - started) })
  }
  const roles = ['villager', 'sheriff', 'doctor', 'mafia'].map((role) => {
    const selected = rows.filter((row) => row.role === role)
    return { role, cases: selected.length, passed: selected.filter((row) => row.passed).length, modelDecisions: selected.filter((row) => row.source === 'model').length }
  })
  const latency = rows.map((row) => row.elapsedMs).sort((a, b) => a - b)
  return {
    mode: options.live ? 'explicitly budgeted provider evaluation' : 'offline tactical regression',
    cases: rows.length, independentTacticalFamilies: new Set(rows.map((row) => `${row.role}:${row.family}`)).size,
    passed: rows.filter((row) => row.passed).length, roles,
    improved: rows.filter((row) => row.passed && !row.baselinePassed).length,
    regressed: rows.filter((row) => !row.passed && row.baselinePassed).length,
    modelDecisions: rows.filter((row) => row.source === 'model').length,
    latencyMs: { p50: latency[Math.floor(latency.length * 0.5)] ?? 0, p95: latency[Math.min(latency.length - 1, Math.floor(latency.length * 0.95))] ?? 0 },
    budget: budget.summary(),
    failures: rows.filter((row) => !row.passed),
    interpretation: 'Seat permutations share tactical families. This regression set does not establish full-game win rate, human-level ability, statistical superiority, or live voice latency. Fallback decisions are not counted as model decisions.',
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runEvaluation(process.argv.slice(2)).then((result) => { console.log(JSON.stringify(result, null, 2)); if (result.passed !== result.cases) process.exitCode = 1 })
    .catch((error) => { console.error(error instanceof Error ? error.message : 'Evaluation failed.'); process.exitCode = 1 })
}
