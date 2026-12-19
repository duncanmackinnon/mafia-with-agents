import { describe, expect, it } from 'vitest'
import {
  advanceMatch, canAdvanceEarly, createMultiplayerMatch, legalMatchTargets, submitMatchAction, submitMatchSpeech,
  type MultiplayerMatch,
} from './multiplayerEngine.js'
import type { Role } from './types.js'

function match(count = 6) {
  return createMultiplayerMatch({
    id: 'test-match', roleSeed: 'private-test-seed-0123456789abcdef0123456789abcdef', now: 1000,
    seats: Array.from({ length: count }, (_, index) => ({ id: `seat-${index}`, name: `Player ${index}`, avatarId: `portrait-${index}`, color: '#fff', isHuman: index < 3 })),
  })
}
function roles(game: MultiplayerMatch, assignment: Role[] = ['mafia', 'mafia', 'sheriff', 'doctor', 'villager', 'villager']) {
  game.players.forEach((player, index) => { player.role = assignment[index] }); return game
}
function night() { const game = roles(match()); advanceMatch(game, 2000); advanceMatch(game, 4000); return game }

describe('authoritative mixed-seat rules', () => {
  it.each([6, 12])('deals the full %i-seat role deck across human and agent seats reproducibly', count => {
    const game = match(count)
    expect(game.players.filter(p => p.role === 'mafia')).toHaveLength(count === 6 ? 2 : 3)
    expect(game.players.filter(p => p.role === 'doctor')).toHaveLength(1)
    expect(game.players.filter(p => p.role === 'sheriff')).toHaveLength(1)
    expect(game.players.map(p => p.role)).toEqual(match(count).players.map(p => p.role))
    expect(game.phase).toBe('role-reveal')
  })
  it('requires a server-generated secret seed and valid unique seats', () => {
    expect(() => createMultiplayerMatch({ id: 'x', now: 1, roleSeed: 'public', seats: match().players })).toThrow('private random')
    expect(() => createMultiplayerMatch({ id: 'x', now: 1, roleSeed: 'a'.repeat(64), seats: Array(6).fill(match().players[0]) })).toThrow('unique seats')
  })
  it('allows Mafia to vote teammates by day and prohibits teammate night kills for every controller', () => {
    const game = night()
    expect(legalMatchTargets(game, 'seat-0', 'night')).not.toContain('seat-1')
    expect(() => submitMatchAction(game, 'seat-0', 'night', 'seat-1')).toThrow('available targets')
    game.phase = 'vote'
    expect(legalMatchTargets(game, 'seat-0', 'vote')).toContain('seat-1')
    submitMatchAction(game, 'seat-0', 'vote', 'seat-1')
    expect(game.ballots['seat-0']).toBe('seat-1')
  })
  it('collects independent sealed votes and counts tied totals without elimination', () => {
    const game = night(); game.phase = 'vote'
    submitMatchAction(game, 'seat-0', 'vote', 'seat-4')
    submitMatchAction(game, 'seat-1', 'vote', 'seat-5')
    expect(game.events.some((event) => event.revealedBallots)).toBe(false)
    expect(() => submitMatchAction(game, 'seat-0', 'vote', 'seat-5')).toThrow('already sealed')
    advanceMatch(game, 8000)
    expect(game.players.every(p => p.alive)).toBe(true)
    expect(game.revealedVotes).toHaveLength(2)
    const record = game.events.find((event) => event.revealedBallots)
    expect(record).toMatchObject({ audience: 'public', phase: 'vote', kind: 'system' })
    expect(record?.revealedBallots).toEqual([
      { voterId: 'seat-0', targetId: 'seat-4' }, { voterId: 'seat-1', targetId: 'seat-5' },
      ...[2, 3, 4, 5].map((seat) => ({ voterId: `seat-${seat}`, targetId: null })),
    ])
    expect(game.phase).toBe('verdict')
  })
  it('opens a pre-night discussion after role reveal before advancing into Night 1', () => {
    const game = roles(match())
    expect(game.phase).toBe('role-reveal')
    expect(game.round).toBe(0)
    advanceMatch(game, 2000)
    expect(game.phase).toBe('discussion')
    expect(game.round).toBe(0)
    expect(game.deadline).toBe(2000 + 60_000)
    const opening = submitMatchSpeech(game, 'seat-4', 'Good evening, everyone.', 3000)
    expect(opening.audience).toBe('public')
    expect(opening.round).toBe(0)
    advanceMatch(game, 5000)
    expect(game.phase).toBe('night')
    expect(game.round).toBe(1)
    advanceMatch(game, 50_000)
    expect(game.phase).toBe('dawn')
    advanceMatch(game, 58_000)
    expect(game.phase).toBe('discussion')
    expect(game.round).toBe(1)
    expect(game.deadline).toBe(58_000 + 180_000)
    advanceMatch(game, 60_000)
    expect(game.phase).toBe('vote')
  })
  it('resolves simultaneous protection and investigation without leaking either into public events', () => {
    const game = night()
    submitMatchAction(game, 'seat-0', 'night', 'seat-4')
    submitMatchAction(game, 'seat-1', 'night', 'seat-4')
    submitMatchAction(game, 'seat-3', 'night', 'seat-4')
    expect(canAdvanceEarly(game)).toBe(false)
    submitMatchAction(game, 'seat-2', 'night', 'seat-0')
    expect(canAdvanceEarly(game)).toBe(true)
    advanceMatch(game, 49000)
    expect(game.players.every(p => p.alive)).toBe(true)
    expect(game.players[2].knowledge).toEqual({ 'seat-0': 'mafia' })
    expect(game.players[3].lastProtectedId).toBe('seat-4')
    expect(game.events.filter(e => e.audience === 'public').map(e => e.text).join(' ')).not.toContain('investigat')
    expect(game.privateNotices['seat-2']).toContain('Player 0 is Mafia')
  })
  it('ignores eliminated night roles and living villagers when deciding night early advance', () => {
    const game = night()
    game.players[2].alive = false // Sheriff eliminated
    submitMatchAction(game, 'seat-0', 'night', 'seat-4')
    submitMatchAction(game, 'seat-1', 'night', 'seat-4')
    expect(canAdvanceEarly(game)).toBe(false)
    submitMatchAction(game, 'seat-3', 'night', 'seat-4')
    expect(canAdvanceEarly(game)).toBe(true)
  })
  it('lets missing night actions pass and never invents a successful Doctor save', () => {
    const game = night(); advanceMatch(game, 49000)
    expect(game.players.every(p => p.alive)).toBe(true)
    expect(game.events.at(-1)?.text).toBe('Dawn arrives. Nobody died last night.')
  })
  it('resolves Mafia plurality ties reproducibly without shielding human targets', () => {
    const run = () => {
      const game = night()
      submitMatchAction(game, 'seat-0', 'night', 'seat-2')
      submitMatchAction(game, 'seat-1', 'night', 'seat-3')
      advanceMatch(game, 49000)
      return game.players.filter(p => !p.alive).map(p => p.id)
    }
    expect(run()).toHaveLength(1); expect(run()).toEqual(run())
    expect(['seat-2', 'seat-3']).toContain(run()[0])
  })
  it('allows Doctor self-protection while enforcing consecutive-night limits and preserving the Sheriff ledger', () => {
    const game = night()
    expect(legalMatchTargets(game, 'seat-3', 'night')).toContain('seat-3')
    expect(legalMatchTargets(game, 'seat-2', 'night')).not.toContain('seat-2')
    expect(legalMatchTargets(game, 'seat-0', 'night')).not.toContain('seat-0')
    submitMatchAction(game, 'seat-0', 'night', 'seat-3')
    submitMatchAction(game, 'seat-1', 'night', 'seat-3')
    submitMatchAction(game, 'seat-3', 'night', 'seat-3')
    advanceMatch(game, 49000)
    expect(game.players[3].alive).toBe(true)
    expect(game.players[3].lastProtectedId).toBe('seat-3')
    expect(game.privateNotices['seat-3']).toBe('You protected yourself.')

    // Next night: Doctor cannot protect themselves two nights in a row.
    game.phase = 'night'
    game.nightActions = {}
    expect(legalMatchTargets(game, 'seat-3', 'night')).not.toContain('seat-3')
    expect(() => submitMatchAction(game, 'seat-3', 'night', 'seat-3')).toThrow('available targets')
    expect(legalMatchTargets(game, 'seat-3', 'night')).toContain('seat-4')

    // Protecting another player blocks that player next night, while re-enabling self-protection.
    game.players[3].lastProtectedId = 'seat-4'
    game.players[2].knowledge['seat-4'] = 'not-mafia'
    expect(legalMatchTargets(game, 'seat-3', 'night')).toContain('seat-3')
    expect(legalMatchTargets(game, 'seat-3', 'night')).not.toContain('seat-4')
    expect(legalMatchTargets(game, 'seat-2', 'night')).not.toContain('seat-4')
    expect(legalMatchTargets(game, 'seat-4', 'night')).toEqual([])
  })
  it('rejects dead-player speech and limits Mafia chat to living teammates', () => {
    const game = night()
    expect(() => submitMatchSpeech(game, 'seat-2', 'secret', 5000, true)).toThrow('cannot speak')
    const message = submitMatchSpeech(game, 'seat-0', 'Our private nomination.', 5000, true)
    expect(message.audience).toEqual(['seat-0', 'seat-1'])
    game.phase = 'discussion'; game.players[0].alive = false
    expect(() => submitMatchSpeech(game, 'seat-0', 'I know the roles!', 6000)).toThrow('cannot speak')
  })
  it('keeps private message activity out of public sequence numbers', () => {
    const game = night(); const publicSequence = game.publicSequence
    submitMatchSpeech(game, 'seat-0', 'Private message', 5000, true)
    expect(game.publicSequence).toBe(publicSequence)
    game.phase = 'discussion'
    const event = submitMatchSpeech(game, 'seat-2', 'Public message', 6000)
    expect(event.sequence).toBe(publicSequence + 1)
  })
})
