import { describe, expect, it } from 'vitest'
import { createGame } from './gameEngine'
import { guideCue, estimatedGuideReadingMs } from './onboarding'
import { DEFAULT_PERSONAS } from './roster'
import type { Player, Role } from './types'

function humanWithRole(role: Role) {
  const game = createGame({
    userName: 'Human',
    voiceMode: 'silent',
    pace: 'measured',
    personas: DEFAULT_PERSONAS,
    seed: 117,
  })
  return {
    human: { ...game.players.find((player) => player.isHuman)!, role },
    players: game.players,
  }
}

describe('guided onboarding copy', () => {
  it('explains the game before exposing any private role', () => {
    const { human } = humanWithRole('sheriff')
    const cue = guideCue('game', human, [])

    expect(cue.private).toBe(false)
    expect(cue.narration).toContain('two are secretly Mafia')
    expect(cue.narration).not.toContain('Sheriff')
  })

  it('explains the larger table with its three-Mafia win condition', () => {
    const { human } = humanWithRole('villager')
    const cue = guideCue('game', human, [], 12)

    expect(cue.title).toBe('Find the 3 liars')
    expect(cue.narration).toContain('Twelve people sit at the table')
    expect(cue.narration).toContain('three are secretly Mafia')
  })

  it('keeps Mafia partner knowledge inside the private role cue', () => {
    const { human, players } = humanWithRole('mafia')
    const partner = { ...players.find((player) => !player.isHuman)!, role: 'mafia' as const } satisfies Player

    const roleCue = guideCue('role', human, [partner])
    const publicCue = guideCue('game', human, [partner])

    expect(roleCue.private).toBe(true)
    expect(roleCue.narration).toContain(partner.name)
    expect(publicCue.narration).not.toContain(partner.name)
  })

  it('gives each role a legal first-night instruction', () => {
    const expected = {
      mafia: 'Choose a town player',
      sheriff: 'Choose one player to investigate',
      doctor: 'Choose one player to protect',
      villager: 'no hidden action',
    }

    for (const role of Object.keys(expected) as Role[]) {
      const { human } = humanWithRole(role)
      expect(guideCue('night', human, []).narration).toContain(expected[role])
    }
  })

  it('uses bounded automatic reading time when audio is unavailable', () => {
    expect(estimatedGuideReadingMs('A short cue.', 'lively')).toBe(2_200)
    expect(estimatedGuideReadingMs('word '.repeat(200), 'measured')).toBe(7_000)
  })
})
