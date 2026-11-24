import { describe, expect, it } from 'vitest'
import { decisionEnvelope } from '../server/agents/policy.js'
import type { AgentObservation } from '../src/shared/rooms.js'
import { createLegacyPolicy, pairedBootstrap, pairedOptions, runPairedEvaluation, type GameResult, type PairResult } from './paired.js'

describe('free paired whole-game evaluation', () => {
  it('bounds work and rejects paid or unbalanced experiment arguments', () => {
    expect(pairedOptions([])).toEqual({ pairs: 8, seed: 20260913 })
    expect(pairedOptions(['--pairs', '200', '--seed', '7'])).toEqual({ pairs: 200, seed: 7 })
    for (const args of [['--pairs', '0'], ['--pairs', '7'], ['--pairs', '201'], ['--pairs'], ['--pairs', '8', '--pairs', '16'], ['--seed', 'NaN'], ['--seed', '0'], ['--live'], ['--budget-usd', '3']]) {
      expect(() => pairedOptions(args)).toThrow()
    }
  })

  it('replays identical policies identically while keeping observations seat-private', () => {
    const observations: AgentObservation[] = []
    const result = runPairedEvaluation({ pairs: 8, seed: 73 }, context => {
      expect(context.cast.every(persona => !('role' in persona))).toBe(true)
      const legacy = createLegacyPolicy(context)
      return observation => { observations.push(structuredClone(observation)); return legacy(observation) }
    })
    for (const row of result.rows) expect(row.candidate).toEqual(row.legacy)
    expect(result.roleBalancedWinRate.difference).toBe(0)
    expect(result.fallbacks).toEqual({ candidate: 0, legacy: 0 })
    expect(new Set(result.rows.map(row => `${row.playerCount}:${row.focalRole}`)).size).toBe(8)
    expect(observations.length).toBeGreaterThan(10)
    for (const observation of observations) {
      expect(JSON.stringify(observation)).not.toMatch(/roleSeed|guestHash|nightActions|ballots|budgetState|suspicion/)
      expect(observation.players.every(player => !('role' in player) && !('knowledge' in player))).toBe(true)
      if (observation.ownKnowledge.role !== 'mafia') expect(observation.ownKnowledge.mafiaPartnerIds).toEqual([])
    }
  }, 20_000)

  it('reports the actual free comparison without promoting a small sample or calling it live superiority', () => {
    const result = runPairedEvaluation({ pairs: 8, seed: 20260913 })
    expect(result.pairs).toBe(8); expect(result.games).toBe(16)
    expect(result.providerCalls).toBe(0); expect(result.costUsd).toBe(0)
    expect(result.paired95PercentInterval).toEqual({ seedClusters: 1, samples: 0, lower95: null, upper95: null })
    expect(result.acceptanceGate.passed).toBe(false)
    expect(result.acceptanceGate.requiredDifference).toBe(0.08)
    expect(result.limitations.join(' ')).toContain('does not establish live-AI superiority')
    expect(result.roles.every(role => role.pairs === 2)).toBe(true)
    expect(result.rows.every(row => row.candidate.rounds <= 20 && row.legacy.rounds <= 20)).toBe(true)
    expect(result.fallbacks).toEqual({ candidate: 0, legacy: 0 })
  }, 20_000)

  it('counts illegal candidate work as failed passes instead of quietly substituting a stronger policy', () => {
    const result = runPairedEvaluation({ pairs: 8, seed: 11 }, () => observation => ({
      ...decisionEnvelope(observation), action: { type: 'vote', targetId: 'not-a-player' }, source: 'deterministic',
    }))
    expect(result.fallbacks.candidate).toBeGreaterThan(0)
    expect(result.fallbacks.legacy).toBe(0)
    expect(result.rows.some(row => row.candidate.focalFallbacks > 0)).toBe(true)
    expect(result.rows.every(row => row.candidate.passes >= row.candidate.focalFallbacks)).toBe(true)
    expect(result.acceptanceGate.passed).toBe(false)
  }, 20_000)

  it('bootstraps original seeds together rather than treating eight correlated role/size games as independent', () => {
    const outcome = (won: boolean): GameResult => ({ winner: won ? 'town' : 'mafia', focalWon: won, rounds: 1, decisions: 1, focalDecisions: 1, fallbacks: 0, focalFallbacks: 0, passes: 0 })
    const rows: PairResult[] = [1, 2].flatMap(seedCluster => ([6, 12] as const).flatMap(playerCount => (['villager', 'sheriff', 'doctor', 'mafia'] as const).map(focalRole => ({
      seedCluster, playerCount, focalRole, focalSeatId: `${seedCluster}-${playerCount}-${focalRole}`,
      candidate: outcome(seedCluster === 1), legacy: outcome(seedCluster === 2),
    }))))
    const interval = pairedBootstrap(rows, 9)
    expect(interval).toEqual({ seedClusters: 2, samples: 2000, lower95: -1, upper95: 1 })
    expect(pairedBootstrap(rows, 9)).toEqual(interval)
  })
})
