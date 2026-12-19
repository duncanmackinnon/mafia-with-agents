import { describe, expect, it } from 'vitest'
import { addSpeech, makeObservation } from '../../evals/tacticalCases.js'
import { checkRepetition } from './repetition.js'
import { addressesDeadPlayer, buildDeterministicSpeech, deterministicDecision, evaluateDiscussionEligibility, isBeliefReadyToVote, meaningfulDiscussionEvents, validateSpeechIntent } from './policy.js'
import { updateSeatMemory } from './memory.js'
import { AgentRuntime } from './runtime.js'

describe('Milestone 1: liveness, current-day filter, planKey safety, and duplicate guard', () => {
  it('blocks exact duplicates, 8-word near-duplicates, and banned legacy clichés across all seats', () => {
    const prior = ['Theo and Rook both voted for Elias Reed on Day 1 before he flipped villager.']
    expect(checkRepetition(prior[0], prior)).toMatchObject({ ok: false, kind: 'exact' })
    expect(
      checkRepetition('Honestly, Theo and Rook both voted for Elias Reed on Day 1 and need to explain.', prior),
    ).toMatchObject({ ok: false, kind: 'near-duplicate' })
    expect(
      checkRepetition('Mara, my position is provisional. Which part of my account should we test?', []),
    ).toMatchObject({ ok: false, kind: 'cliche' })
    expect(
      checkRepetition('Rook, why did you switch your vote away from Elias?', prior),
    ).toEqual({ ok: true })
  })

  it('rejects addressing a dead player as alive while allowing discussion ABOUT their death/flip', () => {
    const obs = makeObservation('villager', 0, 6)
    obs.phase = 'discussion'
    obs.legalActions = [{ type: 'speak', targetIds: [] }, { type: 'pass', targetIds: [] }]
    const dead = obs.players[2]
    dead.alive = false
    dead.revealedRole = 'sheriff'

    expect(addressesDeadPlayer(obs, `${dead.name}, explain your vote?`, dead.id, 'question')).toBe(true)
    expect(addressesDeadPlayer(obs, `${dead.name}, my position is clear. What do you think?`)).toBe(true)
    expect(validateSpeechIntent(obs, { text: `${dead.name}, what is your read?`, targetId: dead.id, evidenceIds: [], claimKind: 'question' })).toBe(false)

    // Talking ABOUT the dead player is essential and must stay legal!
    const aboutDeath = `${dead.name} died as Sheriff last night—who did they press yesterday?`
    expect(addressesDeadPlayer(obs, aboutDeath)).toBe(false)
    expect(validateSpeechIntent(obs, { text: aboutDeath, evidenceIds: [], claimKind: 'question' })).toBe(true)
  })

  it('ignores dead speakers and earlier-day mentions in deterministic challenges', () => {
    const obs = makeObservation('villager', 0, 6)
    obs.phase = 'discussion'
    obs.round = 2
    obs.legalActions = [{ type: 'speak', targetIds: [] }, { type: 'pass', targetIds: [] }]
    // Mention from Day 2 by player[2] (who then dies on Night 3) and player[3] (living, but old round)
    addSpeech(obs, 2, `${obs.players[0].name}, give your read.`)
    addSpeech(obs, 3, `${obs.players[0].name}, I want your read too.`)
    obs.players[2].alive = false
    obs.round = 3

    const speech = buildDeterministicSpeech(obs, updateSeatMemory(obs))
    expect(speech.targetId).not.toBe(obs.players[2].id)
    expect(speech.evidenceIds).toEqual([])
  })

  it('does not trigger meaningfulDiscussionEvents from non-accused deterministic replies', () => {
    const obs = makeObservation('villager', 0, 6)
    obs.phase = 'discussion'
    obs.round = 1
    obs.legalActions = [{ type: 'speak', targetIds: [] }, { type: 'pass', targetIds: [] }]
    addSpeech(obs, 2, `${obs.players[0].name}, what is your lean?`)
    const reply = buildDeterministicSpeech(obs, updateSeatMemory(obs))
    addSpeech(obs, 0, reply.text)
    const otherObs = { ...obs, seatId: obs.players[3].id }
    expect(meaningfulDiscussionEvents(otherObs).some((e) => e.text === reply.text)).toBe(false)
  })

  it('does not poison discussionPlans when an in-flight model draft is aborted before completion', async () => {
    const obs = makeObservation('villager', 0, 6)
    obs.phase = 'discussion'
    obs.phaseId = 'discussion-1'
    obs.legalActions = [{ type: 'speak', targetIds: [] }, { type: 'pass', targetIds: [] }]

    let startedResolve!: () => void
    const started = new Promise<void>((r) => { startedResolve = r })
    let attempt = 0
    const runtime = new AgentRuntime({
      provider: {
        async generate(req) {
          attempt++
          if (attempt === 1) {
            startedResolve()
            await new Promise((_, rej) => req.signal?.addEventListener('abort', () => rej(req.signal!.reason)))
            return { status: 'incomplete', text: '' }
          }
          return {
            status: 'completed',
            text: JSON.stringify({
              action: 'speak',
              targetId: null,
              statement: 'Who stood out most to everyone after the quiet night?',
              claimKind: 'question',
              evidenceIds: [],
              beliefs: [],
              reason: 'Opening check.',
            }),
            usage: { inputTokens: 100, outputTokens: 40, cachedInputTokens: 0 },
          }
        },
      },
    })

    const ac = new AbortController()
    const first = runtime.decide(obs, { signal: ac.signal }).catch(() => undefined)
    await started
    ac.abort(new Error('human started speaking'))
    await first

    const retry = await runtime.decide({ ...obs, observationVersion: obs.observationVersion + 1 })
    expect(retry.source).toBe('model')
    expect(attempt).toBe(2)
  })

  it('rejects duplicate model output and passes instead of repeating in deterministicDecision', () => {
    const obs = makeObservation('villager', 0, 6)
    obs.phase = 'discussion'
    obs.legalActions = [{ type: 'speak', targetIds: [] }, { type: 'pass', targetIds: [] }]
    const first = deterministicDecision(obs)
    expect(first.action.type).toBe('speak')
    addSpeech(obs, 1, first.speechIntent!.text)
    const second = deterministicDecision(obs)
    if (second.action.type === 'speak') {
      expect(checkRepetition(second.speechIntent!.text, [first.speechIntent!.text]).ok).toBe(true)
    }
  })

  it('retries once with avoid-phrase feedback on 8-word overlap and yields silently if retry still overlaps (C3-4/C3-5)', async () => {
    const obs = makeObservation('villager', 0, 6)
    obs.phase = 'discussion'
    obs.phaseId = 'disc-2'
    obs.legalActions = [{ type: 'speak', targetIds: [] }, { type: 'pass', targetIds: [] }]
    const priorLine = 'Theo and Rook both voted for Elias Reed on Day 1 without a real reason.'
    addSpeech(obs, 2, priorLine)

    // Case 1: first draft overlaps -> retry gets retryConstraint and succeeds cleanly
    let callCount = 0
    let secondPromptHasConstraint = false
    const rtRetry = new AgentRuntime({
      provider: {
        async generate(req) {
          callCount++
          if (callCount === 1) {
            return {
              status: 'completed',
              text: JSON.stringify({ action: 'speak', targetId: null, statement: 'Honestly, Theo and Rook both voted for Elias Reed on Day 1 and owe answers.', claimKind: 'question', evidenceIds: [], beliefs: [], reason: 'dup' }),
              usage: { inputTokens: 200, outputTokens: 50, cachedInputTokens: 0 },
            }
          }
          secondPromptHasConstraint = Boolean((req.input as Record<string, unknown>).retryConstraint)
          return {
            status: 'completed',
            text: JSON.stringify({ action: 'speak', targetId: null, statement: 'Who drove the late swing away from Duncan before votes closed?', claimKind: 'question', evidenceIds: [], beliefs: [], reason: 'fresh' }),
            usage: { inputTokens: 200, outputTokens: 50, cachedInputTokens: 0 },
          }
        },
      },
    })
    const res1 = await rtRetry.decide(obs)
    expect(callCount).toBe(2)
    expect(secondPromptHasConstraint).toBe(true)
    expect(res1.source).toBe('model')
    expect(res1.action.type).toBe('speak')

    // Case 2: both draft and retry overlap -> silent pass (never leaks a template!)
    const rtPass = new AgentRuntime({
      provider: {
        async generate() {
          return {
            status: 'completed',
            text: JSON.stringify({ action: 'speak', targetId: null, statement: priorLine, claimKind: 'question', evidenceIds: [], beliefs: [], reason: 'still dup' }),
            usage: { inputTokens: 200, outputTokens: 50, cachedInputTokens: 0 },
          }
        },
      },
    })
    const res2 = await rtPass.decide(obs)
    expect(res2.action.type).toBe('pass')
  })

  it('caps same-pair back-and-forth exchanges after 2 rounds without new evidence (R4)', () => {
    const obs = makeObservation('villager', 0, 6)
    obs.phase = 'discussion'
    obs.round = 2
    const selfName = obs.players[0].name
    const other = obs.players[1]
    // 2 exchanges back and forth between seat 0 and seat 1 with no new role/contradiction claims
    addSpeech(obs, 0, `${other.name}, why are you quiet?`)
    addSpeech(obs, 1, `${selfName}, I am listening.`)
    addSpeech(obs, 0, `${other.name}, that sounds evasive.`)
    addSpeech(obs, 1, `${selfName}, you have no case.`)

    const mem = updateSeatMemory(obs)
    const elig = evaluateDiscussionEligibility(obs, mem)
    expect(elig.blockedPairIds).toContain(other.id)
    expect(elig.eligible).toBe(false)
  })

  it('rejects spoken internal event IDs, seat IDs, and leaked legacy persona slugs', () => {
    const obs = makeObservation('villager', 0, 6)
    obs.gameId = 'eval-live-6p-4'
    obs.phase = 'discussion'
    obs.legalActions = [{ type: 'speak', targetIds: [] }, { type: 'pass', targetIds: [] }]
    // Rename agent-june's display name to Olivia Bennett (randomized room name)
    obs.players[2] = { ...obs.players[2], id: 'agent-june', name: 'Olivia Bennett' }

    expect(validateSpeechIntent(obs, { text: 'Roman voted with Audrey (eval-live-6p-4:public:18).', evidenceIds: [], claimKind: 'public-evidence' })).toBe(false)
    expect(validateSpeechIntent(obs, { text: 'Her answer in public:33 was too vague.', evidenceIds: [], claimKind: 'public-evidence' })).toBe(false)
    expect(validateSpeechIntent(obs, { text: 'I suspect agent-june for staying quiet.', evidenceIds: [], claimKind: 'public-evidence' })).toBe(false)
    expect(validateSpeechIntent(obs, { text: 'I think June had a weak opener today.', evidenceIds: [], claimKind: 'public-evidence' })).toBe(false)
    // Display name must pass cleanly!
    expect(validateSpeechIntent(obs, { text: 'Olivia Bennett had a weak opener today—can you clarify?', evidenceIds: [], claimKind: 'question' })).toBe(true)
  })

  it('calls the vote only once table discussion and belief state are ready (P2-3 Option A)', () => {
    const obs = makeObservation('sheriff', 0, 6)
    obs.phase = 'discussion'
    obs.round = 1
    obs.legalActions = [{ type: 'speak', targetIds: [] }, { type: 'pass', targetIds: [] }]
    obs.ownKnowledge.investigations[obs.players[2].id] = 'mafia'

    // Before speaking today or before table talk, Sheriff must NOT prematurely call the vote.
    expect(isBeliefReadyToVote(obs, updateSeatMemory(obs), false)).toBe(false)

    // Once Sheriff and enough living seats have spoken today, Sheriff with confirmed Mafia is ready to call the vote.
    addSpeech(obs, 0, `I am the Sheriff. I investigated ${obs.players[2].name} and found Mafia.`)
    addSpeech(obs, 1, 'That is huge—let us hear the defense.')
    addSpeech(obs, 2, 'I deny that claim.')
    addSpeech(obs, 3, 'No counterclaim so far.')
    expect(isBeliefReadyToVote(obs, updateSeatMemory(obs), false)).toBe(true)

    // A regular villager who has publicly committed to a vote today is also ready once half the table has spoken.
    const vObs = makeObservation('villager', 0, 6)
    vObs.phase = 'discussion'
    vObs.round = 1
    addSpeech(vObs, 0, `I'm staying on ${vObs.players[3].name} today.`)
    addSpeech(vObs, 1, `My vote is on ${vObs.players[3].name} as well.`)
    addSpeech(vObs, 2, `I'm voting ${vObs.players[4].name}.`)
    expect(isBeliefReadyToVote(vObs, updateSeatMemory(vObs), false)).toBe(true)

    // In Round 0, once half the living table has greeted, greeted bots are ready for Night 1.
    const r0 = makeObservation('villager', 0, 6)
    r0.phase = 'discussion'
    r0.round = 0
    addSpeech(r0, 0, 'Good evening everyone.')
    expect(isBeliefReadyToVote(r0, updateSeatMemory(r0), false)).toBe(false)
    addSpeech(r0, 1, 'Ready to see how night goes.')
    addSpeech(r0, 2, 'Hello table.')
    expect(isBeliefReadyToVote(r0, updateSeatMemory(r0), false)).toBe(true)
  })
})
