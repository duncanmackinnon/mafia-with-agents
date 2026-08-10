// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createGame } from '../domain/gameEngine'
import { DEFAULT_PERSONAS } from '../domain/roster'
import { PlayerCard } from './PlayerCard'

describe('PlayerCard', () => {
  it('shows the public agent name without exposing the personality subtitle', () => {
    const game = createGame({
      userName: 'Test Player',
      voiceMode: 'silent',
      pace: 'lively',
      personas: DEFAULT_PERSONAS,
      seed: 117,
    })
    const player = game.players.find((candidate) => !candidate.isHuman)!

    render(
      <PlayerCard
        player={player}
        active={false}
        selected={false}
        selectable={false}
        revealed={false}
      />,
    )

    expect(screen.getByText(player.name)).toBeTruthy()
    expect(screen.queryByText(player.title)).toBeNull()
  })
})
