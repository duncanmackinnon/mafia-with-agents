import { describe, expect, it } from 'vitest'
import { addHumanStatement, appendTranscript, createGame } from './gameEngine'
import { DEFAULT_PERSONAS } from './roster'
import { selectAgentSpeakers } from './turnOrder'

describe('selectAgentSpeakers', () => {
  it('prioritizes a directly addressed living agent', () => {
    let state = createGame({
      userName: 'Human',
      voiceMode: 'silent',
      pace: 'measured',
      personas: DEFAULT_PERSONAS,
      seed: 17,
    })
    const target = state.players.find((player) => !player.isHuman)!
    state = addHumanStatement(state, `${target.name.split(/\s+/)[0]}, explain that vote.`)

    expect(selectAgentSpeakers(state, 2)[0].id).toBe(target.id)
  })

  it('rotates toward agents who spoke least recently', () => {
    let state = createGame({
      userName: 'Human',
      voiceMode: 'silent',
      pace: 'measured',
      personas: DEFAULT_PERSONAS,
      seed: 19,
    })
    const agents = state.players.filter((player) => !player.isHuman)
    state = appendTranscript(state, agents[0].name, 'First.', 'speech', agents[0].id)
    state = appendTranscript(state, agents[1].name, 'Second.', 'speech', agents[1].id)

    const selected = selectAgentSpeakers(state, 2)
    expect(selected.map((player) => player.id)).not.toContain(agents[0].id)
    expect(selected.map((player) => player.id)).not.toContain(agents[1].id)
  })
})
