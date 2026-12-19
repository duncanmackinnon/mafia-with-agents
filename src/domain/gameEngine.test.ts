import { describe, expect, it } from 'vitest'
import {
  addHumanStatement,
  appendTranscript,
  beginNight,
  canResolveNight,
  canResolveVote,
  checkWinner,
  createGame,
  generateAgentStatement,
  legalNightTargets,
  legalVoteTargets,
  resolveNight,
  resolveVote,
} from './gameEngine'
import { PERSONALITY_ARCHETYPES } from './personalities'
import { buildAgentPrompt } from './prompts'
import { ALL_PERSONAS, DEFAULT_PERSONAS } from './roster'
import type { GameState, Role } from './types'

function gameAtSeed(seed: number) {
  return createGame({
    userName: 'Test Player',
    voiceMode: 'silent',
    pace: 'lively',
    personas: DEFAULT_PERSONAS,
    seed,
  })
}

function gameWithHumanRole(role: Role) {
  for (let seed = 1; seed < 5_000; seed += 1) {
    const game = gameAtSeed(seed)
    if (game.players.find((player) => player.isHuman)?.role === role) return game
  }
  throw new Error(`Could not find a seeded ${role} game.`)
}

describe('Mafia game engine', () => {
  it('deals the balanced 12-player role deck', () => {
    const game = createGame({
      userName: 'Test Player',
      voiceMode: 'silent',
      pace: 'lively',
      personas: ALL_PERSONAS,
      seed: 2112,
    })
    const roleCounts = game.players.reduce<Record<Role, number>>((counts, player) => {
      counts[player.role] += 1
      return counts
    }, { mafia: 0, sheriff: 0, doctor: 0, villager: 0 })

    expect(game.players).toHaveLength(12)
    expect(new Set(game.players.map((player) => player.id)).size).toBe(12)
    expect(roleCounts).toEqual({ mafia: 3, sheriff: 1, doctor: 1, villager: 7 })
  })

  it('ships a broad library of strategy-complete personality archetypes', () => {
    expect(PERSONALITY_ARCHETYPES.length).toBeGreaterThanOrEqual(16)
    PERSONALITY_ARCHETYPES.forEach((archetype) => {
      expect(Object.keys(archetype.roleStrategies).sort()).toEqual(['doctor', 'mafia', 'sheriff', 'villager'])
      expect(archetype.discussionFrames.length).toBeGreaterThan(0)
    })
  })

  it('reproduces the same roles, profiles, and initial reads from the same seed', () => {
    const snapshot = (game: GameState) => game.players.map((player) => ({
      id: player.id,
      name: player.name,
      monogram: player.monogram,
      role: player.role,
      profile: player.personality.id,
      agentRuntime: player.agentRuntime,
      traits: player.personality.traits,
      suspicion: player.suspicion,
    }))

    expect(snapshot(gameAtSeed(117))).toEqual(snapshot(gameAtSeed(117)))
  })

  it('rotates unique public agent names across seeds without changing seat IDs', () => {
    const first = gameAtSeed(117).players.filter((player) => !player.isHuman)
    const second = gameAtSeed(118).players.filter((player) => !player.isHuman)

    expect(first.map((player) => player.id)).toEqual(second.map((player) => player.id))
    expect(first.map((player) => player.name)).not.toEqual(second.map((player) => player.name))
    expect(new Set(first.map((player) => player.name)).size).toBe(first.length)
    DEFAULT_PERSONAS.forEach((persona) => {
      expect(first.find((player) => player.id === persona.id)?.voice).toEqual(persona.voice)
    })
    first.forEach((player) => {
      expect(player.monogram).toBe(
        player.name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase(),
      )
    })
  })

  it('rotates profiles across seeds while keeping archetypes unique at one table', () => {
    const first = gameAtSeed(117).players.filter((player) => !player.isHuman)
    const second = gameAtSeed(118).players.filter((player) => !player.isHuman)
    const firstAssignments = first.map((player) => `${player.id}:${player.personality.id}`)
    const secondAssignments = second.map((player) => `${player.id}:${player.personality.id}`)

    expect(new Set(first.map((player) => player.personality.archetypeId)).size).toBe(first.length)
    expect(new Set(second.map((player) => player.personality.archetypeId)).size).toBe(second.length)
    expect(secondAssignments).not.toEqual(firstAssignments)
  })

  it('generates identical deterministic dialogue from identical seeded state', () => {
    const first = { ...gameAtSeed(812), phase: 'discussion' as const, round: 2 }
    const second = { ...gameAtSeed(812), phase: 'discussion' as const, round: 2 }
    const firstAgent = first.players.find((player) => !player.isHuman)!
    const secondAgent = second.players.find((player) => player.id === firstAgent.id)!

    expect(generateAgentStatement(first, firstAgent)).toBe(generateAgentStatement(second, secondAgent))
  })

  it('opens Day 1 by gathering evidence instead of naming an unsupported suspect', () => {
    let game: GameState = { ...gameAtSeed(812), phase: 'discussion', round: 1, transcript: [] }
    const speakers = game.players.filter((player) => !player.isHuman).slice(0, 3)

    for (const speaker of speakers) {
      const currentSpeaker = game.players.find((player) => player.id === speaker.id)!
      const line = generateAgentStatement(game, currentSpeaker)
      const otherNames = game.players
        .filter((player) => player.id !== currentSpeaker.id)
        .map((player) => player.name)
      expect(otherNames.some((name) => line.includes(name))).toBe(false)
      game = appendTranscript(game, currentSpeaker.name, line, 'speech', currentSpeaker.id)
    }

    const prompt = buildAgentPrompt(
      { ...game, transcript: game.transcript.slice(0, 2) },
      game.players.find((player) => !player.isHuman)!,
    )
    expect(prompt).toContain('EVIDENCE GATE')
    expect(prompt).toContain('Do not name or imply a Mafia suspect yet.')
    expect(prompt).toContain('A death or survival alone does not implicate a particular living player.')
  })

  it('uses numeric social traits to produce different belief updates', () => {
    const base = { ...gameAtSeed(144), phase: 'discussion' as const, round: 1 }
    const agent = base.players.find((player) => !player.isHuman)!
    const target = base.players.find((player) => player.id !== agent.id && !player.isHuman)!
    const initial = agent.suspicion[target.id]
    const withTraits = (socialTrust: number, volatility: number, independence: number): GameState => ({
      ...base,
      players: base.players.map((player) => player.id === agent.id
        ? {
            ...player,
            personality: {
              ...player.personality,
              traits: { ...player.personality.traits, socialTrust, volatility, independence },
            },
          }
        : player),
    })

    const receptive = addHumanStatement(withTraits(100, 100, 0), `${target.name} is suspicious and lying.`)
    const stubborn = addHumanStatement(withTraits(0, 0, 100), `${target.name} is suspicious and lying.`)
    const receptiveRead = receptive.players.find((player) => player.id === agent.id)!.suspicion[target.id]
    const stubbornRead = stubborn.players.find((player) => player.id === agent.id)!.suspicion[target.id]

    expect(receptiveRead - initial).toBeGreaterThan(stubbornRead - initial)
  })

  it('updates private reads from every public speaker and keeps mixed claims scoped to their target', () => {
    const base = { ...gameAtSeed(144), phase: 'discussion' as const, round: 1 }
    const [speaker, listener, trusted, accused] = base.players.filter((player) => !player.isHuman)
    const before = listener.suspicion
    const next = appendTranscript(
      base,
      speaker.name,
      `I trust ${trusted.name}, but ${accused.name} is suspicious and lying.`,
      'speech',
      speaker.id,
    )
    const updated = next.players.find((player) => player.id === listener.id)!

    expect(updated.suspicion[trusted.id]).toBeLessThan(before[trusted.id])
    expect(updated.suspicion[accused.id]).toBeGreaterThan(before[accused.id])
  })

  it('handles explicit distrust and Mafia negation before generic sentiment words', () => {
    const base = { ...gameAtSeed(145), phase: 'discussion' as const, round: 1 }
    const listener = base.players.find((player) => !player.isHuman && player.role !== 'mafia')!
    const target = base.players.find((player) => player.id !== listener.id && player.alive)!
    const initial = listener.suspicion[target.id]

    const distrusted = addHumanStatement(base, `I don't trust ${target.name}.`)
    const cleared = addHumanStatement(base, `${target.name} is not Mafia.`)
    const distrustRead = distrusted.players.find((player) => player.id === listener.id)!.suspicion[target.id]
    const clearRead = cleared.players.find((player) => player.id === listener.id)!.suspicion[target.id]

    expect(distrustRead).toBeGreaterThan(initial)
    expect(clearRead).toBeLessThan(initial)
  })

  it('creates the six-seat role deck with two Mafia and one of each power role', () => {
    const game = gameAtSeed(117)
    expect(game.players).toHaveLength(6)
    expect(game.players.filter((player) => player.role === 'mafia')).toHaveLength(2)
    expect(game.players.filter((player) => player.role === 'sheriff')).toHaveLength(1)
    expect(game.players.filter((player) => player.role === 'doctor')).toHaveLength(1)
    expect(game.players.filter((player) => player.role === 'villager')).toHaveLength(2)
    expect(new Set(game.players.map((player) => player.id)).size).toBe(6)
  })

  it('exposes only legal targets for each living human night role', () => {
    const mafiaGame = gameWithHumanRole('mafia')
    const mafiaNight: GameState = { ...mafiaGame, phase: 'night', round: 1 }
    const humanMafia = mafiaNight.players.find((player) => player.isHuman)!
    const mafiaPartner = mafiaNight.players.find(
      (player) => player.role === 'mafia' && player.id !== humanMafia.id,
    )!
    const mafiaTargets = legalNightTargets(mafiaNight)
    expect(mafiaTargets.length).toBeGreaterThan(0)
    expect(mafiaTargets.every((player) => player.alive && player.role !== 'mafia')).toBe(true)
    expect(mafiaTargets.some((player) => player.id === mafiaPartner.id)).toBe(false)
    expect(canResolveNight(mafiaNight)).toBe(false)
    expect(canResolveNight(mafiaNight, mafiaTargets[0].id)).toBe(true)

    const sheriffGame = gameWithHumanRole('sheriff')
    const humanSheriff = sheriffGame.players.find((player) => player.isHuman)!
    const investigated = sheriffGame.players.find((player) => player.id !== humanSheriff.id)!
    const sheriffNight: GameState = {
      ...sheriffGame,
      phase: 'night',
      round: 2,
      players: sheriffGame.players.map((player) => player.id === humanSheriff.id
        ? { ...player, knowledge: { [investigated.id]: 'not-mafia' as const } }
        : player),
    }
    expect(legalNightTargets(sheriffNight).some((player) => player.id === investigated.id)).toBe(false)
    expect(canResolveNight(sheriffNight, investigated.id)).toBe(false)

    const doctorGame = gameWithHumanRole('doctor')
    const humanDoctor = doctorGame.players.find((player) => player.isHuman)!
    const doctorNight1: GameState = { ...doctorGame, phase: 'night', round: 1 }
    expect(legalNightTargets(doctorNight1).some((player) => player.id === humanDoctor.id)).toBe(true)
    expect(canResolveNight(doctorNight1, humanDoctor.id)).toBe(true)

    const doctorSelfRepeatNight: GameState = {
      ...doctorGame,
      phase: 'night',
      round: 2,
      players: doctorGame.players.map((player) => player.id === humanDoctor.id
        ? { ...player, lastProtectedId: humanDoctor.id }
        : player),
    }
    expect(legalNightTargets(doctorSelfRepeatNight).some((player) => player.id === humanDoctor.id)).toBe(false)
    expect(canResolveNight(doctorSelfRepeatNight, humanDoctor.id)).toBe(false)

    const previousProtection = doctorGame.players.find((player) => player.id !== humanDoctor.id)!
    const doctorNight: GameState = {
      ...doctorGame,
      phase: 'night',
      round: 2,
      players: doctorGame.players.map((player) => player.id === humanDoctor.id
        ? { ...player, lastProtectedId: previousProtection.id }
        : player),
    }
    expect(legalNightTargets(doctorNight).some((player) => player.id === humanDoctor.id)).toBe(true)
    expect(legalNightTargets(doctorNight).some((player) => player.id === previousProtection.id)).toBe(false)
    expect(canResolveNight(doctorNight, previousProtection.id)).toBe(false)
  })

  it('allows no-target night resolution only for Villagers and dead humans', () => {
    const villagerGame = gameWithHumanRole('villager')
    const villagerNight: GameState = { ...villagerGame, phase: 'night', round: 1 }
    const otherPlayer = villagerNight.players.find((player) => !player.isHuman)!
    expect(legalNightTargets(villagerNight)).toEqual([])
    expect(canResolveNight(villagerNight)).toBe(true)
    expect(canResolveNight(villagerNight, otherPlayer.id)).toBe(false)

    const deadNight: GameState = {
      ...villagerNight,
      players: villagerNight.players.map((player) => player.isHuman ? { ...player, alive: false } : player),
    }
    expect(legalNightTargets(deadNight)).toEqual([])
    expect(canResolveNight(deadNight)).toBe(true)
  })

  it('keeps the human safe from the AI Mafia kill on Night 1', () => {
    const game = gameWithHumanRole('villager')
    const human = game.players.find((player) => player.isHuman)!
    const result = resolveNight({ ...game, phase: 'night', round: 1 })
    expect(result).not.toBe(game)
    expect(result.dawnVictimId).not.toBe(human.id)
    expect(result.players.find((player) => player.id === human.id)?.alive).toBe(true)
  })

  it('gives the human Sheriff a private and accurate investigation result', () => {
    const game = gameWithHumanRole('sheriff')
    const mafia = game.players.find((player) => player.role === 'mafia')!
    const result = resolveNight({ ...game, phase: 'night', round: 1 }, mafia.id)
    expect(result.privateNotice).toContain(mafia.name)
    expect(result.privateNotice).toContain('MAFIA')
    expect(result.players.find((player) => player.isHuman)?.knowledge[mafia.id]).toBe('mafia')
    expect(result.players.find((player) => player.isHuman)?.suspicion[mafia.id]).toBe(100)
  })

  it('never lets an AI Sheriff accuse or vote for a confirmed innocent', () => {
    const game = gameAtSeed(1)
    const sheriff = game.players.find((player) => player.role === 'sheriff' && !player.isHuman)!
    const confirmedInnocent = game.players.find(
      (player) => player.id !== sheriff.id && player.role !== 'mafia',
    )!
    const prepared: GameState = {
      ...game,
      phase: 'discussion',
      round: 2,
      players: game.players.map((player) => player.id === sheriff.id
        ? {
            ...player,
            knowledge: { [confirmedInnocent.id]: 'not-mafia' },
            suspicion: Object.fromEntries(
              game.players
                .filter((candidate) => candidate.id !== sheriff.id)
                .map((candidate) => [candidate.id, candidate.id === confirmedInnocent.id ? 100 : 0]),
            ),
          }
        : player),
    }
    const updatedSheriff = prepared.players.find((player) => player.id === sheriff.id)!
    const human = prepared.players.find((player) => player.isHuman)!
    const humanVote = prepared.players.find((player) => player.id !== human.id)!.id
    const result = resolveVote({ ...prepared, phase: 'vote' }, humanVote)
    const sheriffVote = result.votes.find((vote) => vote.voterId === sheriff.id)

    expect(generateAgentStatement(prepared, updatedSheriff)).not.toContain(confirmedInnocent.name)
    expect(sheriffVote?.targetId).not.toBe(confirmedInnocent.id)

    const prompt = buildAgentPrompt(prepared, updatedSheriff)
    expect(prompt).toContain(`${confirmedInnocent.name}: not Mafia`)
    expect(prompt).toContain('Never accuse, pressure as Mafia, or vote for a player marked not Mafia.')
    expect(prompt).toContain('a new investigation result overrides an older public position')
  })

  it('never accepts a living Mafia partner as the human Mafia kill target', () => {
    const game = gameWithHumanRole('mafia')
    const partner = game.players.find((player) => player.role === 'mafia' && !player.isHuman)!
    const night: GameState = { ...game, phase: 'night', round: 1 }
    const result = resolveNight(night, partner.id)
    expect(canResolveNight(night, partner.id)).toBe(false)
    expect(result).toBe(night)
    expect(result.players.find((player) => player.id === partner.id)?.alive).toBe(true)
  })

  it('records one legal vote for every living player', () => {
    const game = gameAtSeed(92)
    const human = game.players.find((player) => player.isHuman)!
    const target = game.players.find((player) => player.id !== human.id)!
    const result = resolveVote({ ...game, phase: 'vote', round: 1 }, target.id)
    expect(result.votes).toHaveLength(6)
    result.votes.forEach((vote) => {
      expect(vote.targetId).not.toBe(vote.voterId)
      expect(game.players.find((player) => player.id === vote.targetId)?.alive).toBe(true)
    })
    expect(result.transcript.some((item) => item.text.startsWith('Vote ledger:'))).toBe(true)
  })

  it('exposes legal human vote targets and refuses an incomplete living vote', () => {
    const game = gameAtSeed(93)
    const human = game.players.find((player) => player.isHuman)!
    const eliminated = game.players.find((player) => !player.isHuman)!
    const voteState: GameState = {
      ...game,
      phase: 'vote',
      round: 1,
      players: game.players.map((player) => player.id === eliminated.id ? { ...player, alive: false } : player),
    }
    const targets = legalVoteTargets(voteState)
    expect(targets.every((player) => player.alive && player.id !== human.id)).toBe(true)
    expect(targets.some((player) => player.id === eliminated.id)).toBe(false)
    expect(canResolveVote(voteState, targets[0].id)).toBe(true)
    expect(canResolveVote(voteState)).toBe(false)
    expect(canResolveVote(voteState, human.id)).toBe(false)
    expect(resolveVote(voteState, '')).toBe(voteState)
  })

  it('keeps vote history, revealed roles, direct challenges, and commitments in later prompts', () => {
    let game: GameState = { ...gameAtSeed(92), phase: 'discussion', round: 1 }
    const agent = game.players.find((player) => !player.isHuman)!
    const challenger = game.players.find((player) => !player.isHuman && player.id !== agent.id)!
    const human = game.players.find((player) => player.isHuman)!
    game = {
      ...game,
      players: game.players.map((player) => player.isHuman
        ? player
        : {
            ...player,
            suspicion: Object.fromEntries(
              game.players
                .filter((candidate) => candidate.id !== player.id)
                .map((candidate) => [candidate.id, candidate.id === human.id ? 100 : 0]),
            ),
          }),
    }
    game = appendTranscript(game, agent.name, 'My strongest concern is the timing of that reversal.', 'speech', agent.id)
    game = appendTranscript(game, challenger.name, `${agent.name}, explain what evidence changed your mind.`, 'speech', challenger.id)
    const target = game.players.find((player) => player.id !== human.id)!
    const verdict = resolveVote({ ...game, phase: 'vote' }, target.id)
    const eliminated = verdict.players.find((player) => !player.alive)!
    const later = beginNight(verdict)
    const survivingAgent = later.players.find((player) => player.id === agent.id && player.alive)
      ?? later.players.find((player) => !player.isHuman && player.alive)!
    const prompt = buildAgentPrompt(later, survivingAgent)

    expect(prompt).toContain('PUBLIC VOTE HISTORY')
    expect(prompt).toContain('voted for')
    expect(prompt).toContain('Publicly revealed roles:')
    expect(prompt).toContain(`${eliminated.name}: ${eliminated.role.toUpperCase()}`)
    if (survivingAgent.id === agent.id) {
      expect(prompt).toContain('My strongest concern is the timing of that reversal.')
      expect(prompt).toContain(`${challenger.name}: ${agent.name}, explain what evidence changed your mind.`)
      expect(prompt).toContain('Respond to the most recent direct challenge')
    }
  })

  it('continues voting in spectator mode after the human dies', () => {
    const game = gameAtSeed(204)
    const human = game.players.find((player) => player.isHuman)!
    const spectatorState: GameState = {
      ...game,
      phase: 'vote',
      round: 2,
      players: game.players.map((player) => player.id === human.id ? { ...player, alive: false } : player),
    }
    const result = resolveVote(spectatorState, '')
    expect(legalVoteTargets(spectatorState)).toEqual([])
    expect(canResolveVote(spectatorState)).toBe(true)
    expect(result.votes.some((vote) => vote.voterId === human.id)).toBe(false)
    expect(result.votes).toHaveLength(5)
    expect(['verdict', 'game-over']).toContain(result.phase)
  })

  it('starts agents with independent reads instead of a systematic human dogpile', () => {
    let unanimousDogpiles = 0
    const firstTargets = new Set<string>()
    for (let seed = 1; seed <= 80; seed += 1) {
      const game = gameAtSeed(seed)
      const human = game.players.find((player) => player.isHuman)!
      const target = game.players.find((player) => player.id !== human.id)!
      const result = resolveVote({ ...game, phase: 'vote', round: 1 }, target.id)
      const aiVotesForHuman = result.votes.filter(
        (vote) => vote.voterId !== human.id && vote.targetId === human.id,
      ).length
      if (aiVotesForHuman === 5) unanimousDogpiles += 1
      const firstAiVote = result.votes.find((vote) => vote.voterId !== human.id)
      if (firstAiVote) firstTargets.add(firstAiVote.targetId)
    }
    expect(unanimousDogpiles).toBe(0)
    expect(firstTargets.size).toBeGreaterThan(2)
  })

  it('detects town and Mafia win conditions', () => {
    const base = gameAtSeed(33)
    const noMafia: GameState = {
      ...base,
      players: base.players.map((player) => player.role === 'mafia' ? { ...player, alive: false } : player),
    }
    expect(checkWinner(noMafia)).toBe('town')

    const mafiaControl: GameState = {
      ...base,
      players: base.players.map((player) => {
        if (player.role === 'mafia') return player
        const firstTown = base.players.find((candidate) => candidate.role !== 'mafia')
        return { ...player, alive: player.id === firstTown?.id }
      }),
    }
    expect(checkWinner(mafiaControl)).toBe('mafia')
  })

  it('keeps private transcript entries out of an agent prompt', () => {
    const game = gameAtSeed(41)
    const agent = game.players.find((player) => !player.isHuman)!
    const withPrivate: GameState = {
      ...game,
      transcript: [
        ...game.transcript,
        { id: 'secret', round: 1, phase: 'night', speaker: 'Private note', text: 'NEVER LEAK THIS', kind: 'private' },
      ],
    }
    const prompt = buildAgentPrompt(withPrivate, agent)
    expect(prompt).not.toContain('NEVER LEAK THIS')
    expect(prompt).toContain(agent.name)
    expect(prompt).toContain(agent.role.toUpperCase())
    expect(prompt).toContain(agent.personality.roleStrategies[agent.role])
    expect(prompt).toContain(agent.personality.reasoningLens)
    expect(prompt).toContain('YOUR PRIVATE WORKING READS')
    expect(prompt).toContain('/100 suspicion')
  })

  it('treats a Mafia partner as known alignment instead of a fallible suspicion read', () => {
    const game = gameAtSeed(1)
    const mafia = game.players.find((player) => player.role === 'mafia' && !player.isHuman)!
    const partner = game.players.find((player) => player.role === 'mafia' && player.id !== mafia.id)!
    const prompt = buildAgentPrompt(game, mafia)

    expect(mafia.suspicion[partner.id]).toBe(0)
    expect(prompt).toContain(`Living Mafia teammate(s): ${partner.name}.`)
    expect(prompt).not.toContain(`${partner.name}: 0/100 suspicion`)
  })
})
