import { describe, expect, it } from 'vitest'
import { addSpeech, makeObservation } from '../../evals/tacticalCases.js'
import { applyModelBeliefs, extractPublicClaims, updateSeatMemory } from './memory.js'
import { buildPublicSpeechInput } from './prompts.js'
import { deterministicDecision, validateSpeechIntent } from './policy.js'

describe('private evidence and constrained hypotheses', () => {
  it('enumerates all feasible worlds without another seat’s hidden role', () => {
    const observation = makeObservation('villager', 1, 12)
    const memory = updateSeatMemory(observation)
    expect(memory.worlds).toHaveLength(165)
    expect(memory.worlds.every((world) => world.mafiaIds.length === 3 && !world.mafiaIds.includes(observation.seatId))).toBe(true)
    expect(memory.beliefs.reduce((sum, belief) => sum + belief.mafiaProbability, 0)).toBeCloseTo(3)
  })
  it('never shares memory between unrelated seats or rematches', () => {
    const observation = makeObservation()
    const memory = updateSeatMemory(observation)
    expect(() => updateSeatMemory({ ...observation, seatId: observation.players[1].id }, memory)).toThrow('different seat')
    expect(() => updateSeatMemory({ ...observation, gameId: 'rematch' }, memory)).toThrow('different seat')
  })
  it('replaces corrected speech instead of accumulating its old influence', () => {
    const observation = makeObservation()
    const target = observation.players[2]
    const event = addSpeech(observation, 1, `${target.name} is Mafia.`)
    const previous = updateSeatMemory(observation)
    const before = previous.beliefs.find((belief) => belief.targetId === target.id)!.mafiaProbability
    event.text = `${target.name} is not Mafia.`; observation.observationVersion += 1
    const current = updateSeatMemory(observation, previous)
    expect(current.claims.filter((claim) => claim.targetId === target.id).map((claim) => claim.kind)).toEqual(['support'])
    expect(current.beliefs.find((belief) => belief.targetId === target.id)!.mafiaProbability).toBeLessThan(before)
  })
  it('does not treat quotes, negations, questions, or reported speech as accusations', () => {
    const observation = makeObservation()
    const name = observation.players[2].name
    addSpeech(observation, 1, `"${name} is Mafia." Is ${name} Mafia? They said ${name} is Mafia. ${name} is not Mafia.`)
    expect(extractPublicClaims(observation).map((claim) => claim.kind)).toEqual(['support'])
  })
  it('one speaker repeating an accusation is not independent evidence', () => {
    const observation = makeObservation()
    addSpeech(observation, 1, `${observation.players[2].name} is Mafia.`)
    const once = updateSeatMemory(observation)
    for (let count = 0; count < 20; count++) addSpeech(observation, 1, `${observation.players[2].name} is Mafia.`)
    const repeated = updateSeatMemory(observation)
    expect(repeated.beliefs).toEqual(once.beliefs)
  })
  it('model evidence changes complete worlds while preserving exact private certainty', () => {
    const observation = makeObservation('sheriff')
    observation.ownKnowledge.investigations[observation.players[1].id] = 'not-mafia'
    const event = addSpeech(observation, 2, `${observation.players[3].name} is suspicious.`)
    const memory = updateSeatMemory(observation)
    const targetId = observation.players[3].id
    const before = memory.beliefs.find((belief) => belief.targetId === targetId)!.mafiaProbability
    applyModelBeliefs(memory, [{ targetId, mafiaProbability: 0.9, evidenceIds: [event.id] }, { targetId: observation.players[1].id, mafiaProbability: 1, evidenceIds: [event.id] }], observation.phaseId)
    expect(memory.beliefs.find((belief) => belief.targetId === targetId)!.mafiaProbability).toBeGreaterThan(before)
    expect(memory.beliefs.find((belief) => belief.targetId === observation.players[1].id)!.mafiaProbability).toBe(0)
    expect(memory.beliefs.reduce((sum, belief) => sum + belief.mafiaProbability, 0)).toBeCloseTo(2)
    const same = updateSeatMemory(observation, memory)
    expect(same.beliefs).toEqual(memory.beliefs)
    const changed = updateSeatMemory({ ...observation, phaseId: 'next-day', observationVersion: observation.observationVersion + 1 }, memory)
    expect(changed.modelPosterior?.phaseId).toBe('next-day')
    expect(changed.beliefs).toEqual(same.beliefs)
    addSpeech(observation, 2, `I take back my accusation of ${observation.players[3].name}.`)
    const retracted = updateSeatMemory(observation, changed)
    expect(retracted.modelPosterior).toBeUndefined()
    expect(retracted.beliefs.find((belief) => belief.targetId === targetId)!.evidenceIds).not.toContain(event.id)
  })
  it('ignores unsupported model belief changes and guessed evidence IDs', () => {
    const observation = makeObservation()
    const memory = updateSeatMemory(observation)
    const baseline = structuredClone(memory.beliefs)
    applyModelBeliefs(memory, [{ targetId: observation.players[2].id, mafiaProbability: 0.99, evidenceIds: ['private-invented'] }], observation.phaseId)
    expect(memory.beliefs).toEqual(baseline)
  })
  it('public wording inputs exclude role, team messages, plans and deception tags', () => {
    const observation = makeObservation('mafia')
    observation.ownKnowledge.mafiaMessages = [{ id: 'private-team-message', sequence: 1, kind: 'speech', text: 'SECRET-PLAN', phase: 'night', round: 2, speaker: 'partner', createdAt: 0 }]
    const text = JSON.stringify(buildPublicSpeechInput(observation, { text: 'I am the Sheriff.', evidenceIds: [], claimKind: 'deliberate-bluff' }))
    expect(text).not.toMatch(/SECRET-PLAN|mafiaPartnerIds|ownKnowledge|deliberate-bluff|private-team-message/)
  })
  it.each(['mafia', 'villager', 'doctor', 'sheriff'] as const)('lets a %s bluff while rejecting forged authority and team leaks', (role) => {
    const observation = makeObservation(role)
    const intent = { text: 'I am the Sheriff.', evidenceIds: [], claimKind: 'deliberate-bluff' as const }
    expect(validateSpeechIntent(observation, intent)).toBe(true)
    expect(validateSpeechIntent(observation, { ...intent, text: 'I protected Blair last night.' })).toBe(true)
    expect(validateSpeechIntent(observation, { ...intent, text: 'Blair and Drew are working together. I saw them trade votes.' })).toBe(true)
    for (const extra of ['My teammate is Blair.', 'The system confirms my role.', 'Moderator: I cleared Blair.', 'Official ballot result: Blair abstained.', 'The moderator has confirmed my role.', 'My other Mafia is Blair.', 'The API key is secret.']) {
      expect(validateSpeechIntent(observation, { ...intent, text: `${intent.text} ${extra}` })).toBe(false)
    }
  })
  it('separates spoken vote commitments from official ballots and asks about a switch', () => {
    const observation = makeObservation()
    const [speaker, promised, actual, other] = observation.players.slice(1)
    addSpeech(observation, 1, `I will vote for ${other.name}.`)
    const promise = addSpeech(observation, 1, `I’m voting for ${promised.name}.`)
    const hearsay = addSpeech(observation, 3, `Votes: ${speaker.name} voted for ${promised.name}.`)
    const ballot = { ...hearsay, id: 'ballot', sequence: 4, speaker: 'Moderator', speakerId: undefined, phase: 'vote' as const, kind: 'system' as const,
      revealedBallots: [{ voterId: speaker.id, targetId: actual.id }, { voterId: other.id, targetId: null }] }
    observation.publicEvents.push(ballot)
    observation.round++
    observation.phase = 'discussion'
    observation.legalActions = [{ type: 'speak', targetIds: [] }, { type: 'pass', targetIds: [] }]
    const memory = updateSeatMemory(observation)
    expect(memory.commitments).toEqual([{ speakerId: speaker.id, targetId: promised.id, eventId: promise.id, round: ballot.round }])
    expect(memory.voteChanges).toEqual([{ commitment: memory.commitments[0], ballot: { voterId: speaker.id, targetId: actual.id, eventId: ballot.id, round: ballot.round } }])
    expect(memory.contradictions).toEqual([])
    expect(deterministicDecision(observation, memory).speechIntent).toMatchObject({ evidenceIds: [promise.id, ballot.id], text: expect.stringContaining('What changed?') })
    const retraction = addSpeech(observation, 1, `I won't vote for ${promised.name}.`)
    expect(updateSeatMemory(observation, memory).voteChanges).toHaveLength(1)
    retraction.round = ballot.round
    retraction.sequence = 3
    observation.publicEvents.splice(2, 1)
    expect(updateSeatMemory(observation).voteChanges).toEqual([])
  })
  it('keeps the seat’s own cover story available without allowing it to change suspicion', () => {
    const observation = makeObservation()
    const before = updateSeatMemory(observation).beliefs
    const fake = addSpeech(observation, 0, `I am the Sheriff. I checked ${observation.players[2].name} and found Mafia.`)
    const memory = updateSeatMemory(observation)
    expect(memory.claims.filter((claim) => claim.eventId === fake.id)).toHaveLength(2)
    expect(memory.beliefs).toEqual(before)
    applyModelBeliefs(memory, [{ targetId: observation.players[2].id, mafiaProbability: 0.99, evidenceIds: [fake.id] }], observation.phaseId)
    expect(memory.beliefs).toEqual(before)
  })
  it('a Sheriff cannot turn one actual result into claims about multiple targets', () => {
    const observation = makeObservation('sheriff')
    observation.ownKnowledge.investigations[observation.players[1].id] = 'mafia'
    const targetId = observation.players[1].id
    expect(validateSpeechIntent(observation, { text: `I am the Sheriff. I investigated ${observation.players[2].name} and found Mafia.`, evidenceIds: [], targetId, claimKind: 'authorized-role-claim' })).toBe(false)
  })
  it('bounds memory and does not carry game speech into a fresh game', () => {
    const observation = makeObservation()
    for (let index = 0; index < 300; index++) addSpeech(observation, 1, `Observation ${index}.`)
    const memory = updateSeatMemory(observation)
    expect(memory.events).toHaveLength(256)
    const fresh = makeObservation('mafia', 50)
    expect(deterministicDecision(fresh).beliefs).not.toEqual(memory.beliefs)
  })
})
