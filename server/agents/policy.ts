import type { AgentDecision, AgentObservation, PublicSpeechIntent } from '../../src/shared/rooms.js'
import { entropy, mentions, updateSeatMemory, type SeatMemory } from './memory.js'

export function decisionEnvelope(observation: AgentObservation) {
  return {
    gameId: observation.gameId,
    phaseId: observation.phaseId,
    decisionWindowId: observation.decisionWindowId,
    observationVersion: observation.observationVersion,
    seatId: observation.seatId,
  }
}

function probability(memory: SeatMemory, id: string) {
  return memory.beliefs.find((belief) => belief.targetId === id)?.mafiaProbability ?? 0
}

function publicThreat(observation: AgentObservation, memory: SeatMemory, id: string) {
  const roleClaims = memory.claims.filter((claim) => claim.speakerId === id && claim.kind === 'role')
  const sheriffClaim = roleClaims.some((claim) => claim.role === 'sheriff') ? 6 : 0
  const investigations = memory.claims.filter((claim) => claim.speakerId === id && claim.kind === 'investigate').length
  const uniqueContributions = new Set(memory.claims.filter((claim) => claim.speakerId === id).map((claim) => claim.targetId)).size
  const mafiaPressure = memory.claims.filter((claim) => claim.speakerId === id && claim.targetId
    && (observation.ownKnowledge.mafiaPartnerIds.includes(claim.targetId) || claim.targetId === observation.seatId)
    && ['accuse', 'investigate', 'vote'].includes(claim.kind)).length
  return sheriffClaim + Math.min(3, investigations) + Math.min(2, uniqueContributions * 0.3) + mafiaPressure * 0.75
}

export function isPrivateMafiaSpeech(observation: AgentObservation) {
  return observation.phase === 'night'
    && observation.ownKnowledge.role === 'mafia'
    && observation.legalActions.some((action) => action.type === 'speak')
    && !observation.legalActions.some((action) => action.type === 'night')
}

function partnerMentionedNightTarget(observation: AgentObservation) {
  const candidates = observation.players.filter(
    (player) => player.alive && player.id !== observation.seatId && !observation.ownKnowledge.mafiaPartnerIds.includes(player.id),
  )
  const tonight = [...observation.ownKnowledge.mafiaMessages]
    .reverse()
    .filter((event) => event.phase === 'night' && event.round === observation.round && event.kind === 'speech' && event.speakerId !== observation.seatId)
  for (const event of tonight) {
    const target = candidates.find((player) => mentions(event.text, player.name))
    if (target) return { target, event }
  }
  return undefined
}

function targetScore(observation: AgentObservation, memory: SeatMemory, id: string, action: 'vote' | 'night') {
  const role = observation.ownKnowledge.role
  const belief = probability(memory, id)
  const threats = publicThreat(observation, memory, id)
  const evidence = memory.beliefs.find((item) => item.targetId === id)?.evidenceIds.length ?? 0
  if (action === 'night') {
    if (role === 'sheriff') return entropy(belief) * 5 + threats * 0.3 + evidence * 0.05
    if (role === 'doctor') return threats * 2 + (1 - belief) * 2 + entropy(belief) * 0.05
    const pressure = memory.claims.filter((claim) => claim.targetId === id && ['accuse', 'vote'].includes(claim.kind)).length
    const coordination = partnerMentionedNightTarget(observation)?.target.id === id ? 12 : 0
    return threats * 3 - pressure * 0.15 + (1 - belief) + coordination
  }
  if (role !== 'mafia') {
    const known = observation.ownKnowledge.investigations[id]
    if (known === 'mafia') return 10_000
    if (known === 'not-mafia') return -10_000
    return belief * 10 + evidence * 0.03
  }
  const partner = observation.ownKnowledge.mafiaPartnerIds.includes(id)
  const votes = new Set(memory.commitments.filter((claim) => claim.round === observation.round && claim.targetId === id && claim.speakerId !== observation.seatId).map((claim) => claim.speakerId)).size
  const accusations = new Set(memory.claims.filter((claim) => claim.targetId === id && ['accuse', 'investigate'].includes(claim.kind)).map((claim) => claim.speakerId)).size
  const livingPartners = observation.players.filter((player) => player.alive && observation.ownKnowledge.mafiaPartnerIds.includes(player.id)).length
  if (partner) {
    // Public votes may bus an exposed teammate. Only night kills prohibit teammates.
    return livingPartners > 0 && votes >= 2 && accusations >= 2 ? 25 + votes : -20
  }
  return votes * 2 + accusations + threats * 0.3
}

function preferredAction(observation: AgentObservation) {
  const expected = isPrivateMafiaSpeech(observation) ? 'speak' : observation.phase === 'night' ? 'night' : observation.phase === 'vote' ? 'vote' : 'speak'
  return observation.legalActions.find((action) => action.type === expected) ?? observation.legalActions.find((action) => action.type === 'pass')
}

export function meaningfulDiscussionEvents(observation: AgentObservation) {
  return observation.publicEvents.filter((event) => event.phase === 'discussion' && event.round === observation.round && event.kind === 'speech' && event.speakerId !== observation.seatId
    && (observation.players.some((player) => player.id === event.speakerId && player.isHuman)
      || /\b(?:I (?:am|voted|investigated|protected)|my vote|because|contradict|changed my)\b/i.test(event.text)))
}

function shouldYieldDiscussion(observation: AgentObservation) {
  const own = observation.publicEvents.filter((event) => event.phase === 'discussion' && event.round === observation.round && event.speakerId === observation.seatId)
  if (!own.length) return false
  const last = own.at(-1)!
  const lastHuman = observation.publicEvents.filter((event) => event.phase === 'discussion' && event.round === observation.round && observation.players.some((player) => player.isHuman && player.id === event.speakerId)).at(-1)?.sequence ?? 0
  if (own.filter((event) => event.sequence > lastHuman).length >= 2) return true
  return !meaningfulDiscussionEvents(observation).some((event) => event.sequence > last.sequence)
}

export function buildDeterministicSpeech(observation: AgentObservation, memory: SeatMemory): PublicSpeechIntent {
  const own = observation.players.find((player) => player.id === observation.seatId)
  const living = observation.players.filter((player) => player.alive && player.id !== observation.seatId)
  const name = (id: string) => observation.players.find((player) => player.id === id)?.name ?? 'that player'
  const currentEventIds = new Set(observation.publicEvents.map((event) => event.id))
  const previousOwn = observation.publicEvents.filter((event) => event.speakerId === observation.seatId && event.round === observation.round && event.phase === 'discussion').at(-1)
  const latestChallenge = [...memory.events].reverse().find((event) => event.sequence > (previousOwn?.sequence ?? 0) && currentEventIds.has(event.id) && event.kind === 'speech' && event.speakerId !== observation.seatId && own && mentions(event.text, own.name))
  const confirmedMafia = living.find((player) => observation.ownKnowledge.investigations[player.id] === 'mafia')
  if (observation.ownKnowledge.role === 'sheriff' && confirmedMafia) {
    return { text: `I am the Sheriff. I investigated ${confirmedMafia.name} and found Mafia. My vote is there; judge this claim against the result.`, targetId: confirmedMafia.id, evidenceIds: [], claimKind: 'authorized-role-claim' }
  }
  const contradiction = memory.contradictions.find((item) => living.some((player) => player.id === item.speakerId)
    && item.evidenceIds.every((id) => currentEventIds.has(id))
    && observation.ownKnowledge.investigations[item.speakerId] !== 'not-mafia')
  if (contradiction) {
    const event = memory.events.find((item) => item.id === contradiction.evidenceIds.at(-1))
    return { text: `${name(contradiction.speakerId)}, those claims conflict. Which one do you stand by, and why did it change?`, targetId: contradiction.speakerId, evidenceIds: contradiction.evidenceIds.filter((id) => memory.events.some((item) => item.id === id)), claimKind: event ? 'public-evidence' : 'question' }
  }
  if (latestChallenge) {
    if (observation.round === 0) {
      return {
        text: `${latestChallenge.speaker}, we haven’t even reached the first night yet. I’m listening to how everyone opens and waiting to see what morning brings. How are you reading the room so far?`,
        evidenceIds: [latestChallenge.id],
        targetId: latestChallenge.speakerId,
        claimKind: 'question',
      }
    }
    const selfAccused = memory.claims.some((claim) => claim.targetId === observation.seatId && claim.eventId === latestChallenge.id && ['accuse', 'investigate'].includes(claim.kind))
    const bluffTarget = living.find((player) => !observation.ownKnowledge.mafiaPartnerIds.includes(player.id) && player.id === latestChallenge.speakerId)
    if (observation.ownKnowledge.role === 'mafia' && selfAccused && bluffTarget && observation.round > 1) {
      return { text: `I am the Sheriff. I investigated ${bluffTarget.name} and found Mafia. I am making that claim openly so the table can test it.`, targetId: bluffTarget.id, evidenceIds: [], claimKind: 'deliberate-bluff' }
    }
    return { text: selfAccused
      ? `${latestChallenge.speaker}, an accusation does not establish my role. Compare my actual votes and claims with the alternative explanation. Which specific inconsistency makes your case stronger than that alternative?`
      : `${latestChallenge.speaker}, my position is provisional. I will change it for a contradictory vote or a testable result, not because an accusation gets repeated. Which part of my account should we test?`, evidenceIds: [latestChallenge.id], targetId: latestChallenge.speakerId, claimKind: 'question' }
  }
  const voteChange = [...memory.voteChanges].reverse().find(({ ballot, commitment }) =>
    ballot.round === observation.round - 1 && currentEventIds.has(ballot.eventId) && currentEventIds.has(commitment.eventId)
    && living.some((player) => player.id === ballot.voterId))
  if (voteChange) {
    const { ballot, commitment } = voteChange
    const actual = ballot.targetId ? `you voted for ${name(ballot.targetId)}` : 'you abstained'
    return { text: `${name(ballot.voterId)}, you said you’d vote for ${name(commitment.targetId)}, then ${actual}. What changed?`, targetId: ballot.voterId, evidenceIds: [commitment.eventId, ballot.eventId], claimKind: 'public-evidence' }
  }
  const innocent = living.find((player) => observation.ownKnowledge.investigations[player.id] === 'not-mafia')
  if (observation.ownKnowledge.role === 'sheriff' && innocent) {
    return { text: `I am not supporting a case against ${innocent.name}. I want an unresolved player to explain a concrete vote or claim before we commit.`, targetId: innocent.id, evidenceIds: [], claimKind: 'question' }
  }
  const voted = [...memory.commitments].reverse().find((claim) => claim.round === observation.round && currentEventIds.has(claim.eventId) && living.some((player) => player.id === claim.speakerId))
  if (voted) return { text: `${name(voted.speakerId)}, you committed to ${name(voted.targetId)}. What public evidence would make you change that vote?`, evidenceIds: [voted.eventId], targetId: voted.speakerId, claimKind: 'question' }
  const target = [...living].sort((a, b) => probability(memory, b.id) - probability(memory, a.id) || a.id.localeCompare(b.id))[0]
  const subject = target?.name ?? 'Everyone'
  if (observation.round === 0) {
    const preNightOpeners = [
      `Good evening, everyone. Before Night 1 begins, ${subject}, how do you usually play the opening day?`,
      `Quiet table so far. ${subject}, who seems a little too comfortable before the first night even starts?`,
      `No clues on the board yet, so tone is all we have. ${subject}, what kind of table are we running tonight?`,
      `I like hearing everyone’s voice before lights out. ${subject}, say something we can actually remember tomorrow morning?`,
      `First impressions never prove anything, ${subject}, but I’m still taking notes before Night 1. How are you feeling about this table?`,
      `Before anyone closes their eyes, let’s hear from the whole room. ${subject}, what’s your read on the mood here?`,
      `Always interesting who talks first and who hangs back. ${subject}, are you planning to lead tomorrow or listen?`,
      `Everyone sounds innocent before Night 1. ${subject}, what should we pay attention to once daybreak arrives?`,
      `Let’s get a few voices on the record before Night 1. ${subject}, what makes someone suspicious to you on Day 1?`,
      `Nobody knows anything yet, which is the best time to hear how people talk without pressure. ${subject}, what’s your opening read?`,
      `Glad we get a minute to talk before lights out. ${subject}, how do you tell a real town read from an easy bluff?`,
    ]
    const index = [...observation.seatId].reduce((sum, character) => sum + character.charCodeAt(0), 0) % preNightOpeners.length
    return { text: preNightOpeners[index], evidenceIds: [], claimKind: 'question' }
  }
  const openers = [
    `${subject}, give us your strongest read and the fact that would overturn it. I want a position we can check when the votes come out.`,
    `Before we build a bandwagon, ${subject}, compare two suspects. What makes one explanation better? Confidence without a reason is an excellent costume for a bad argument.`,
    `${subject}, who would you trust with the deciding vote, and why? I am interested in the alliances people are willing to defend in public.`,
    `My opening position is uncertainty. ${subject}, put a specific claim on the table; I will compare it with the record instead of guessing from somebody's personality.`,
    `We need commitments we can revisit. ${subject}, name a tentative vote and one reason to abandon it. Nobody gets permanent credit for sounding certain.`,
    `${subject}, what should the town test first? A neat story is useful, but I want to know which observable result would prove it wrong.`,
    `I am watching how people explain their choices. ${subject}, walk us through your leading suspicion, including the strongest innocent explanation for the same behavior.`,
    `${subject}, make the best case against your own theory. If it survives that, we have something worth discussing before we seal our votes.`,
    `One accusation repeated ten times is still one accusation. ${subject}, add a different piece of evidence, or tell us honestly that your read is a hunch.`,
    `${subject}, which two stories cannot both be true? Let's challenge a concrete disagreement and see who explains it, before turning the room into a popularity contest.`,
    `I would rather revise a weak read than defend it forever. ${subject}, give me a testable reason for your preferred vote and I will take it seriously.`,
  ]
  const index = [...observation.seatId].reduce((sum, character) => sum + character.charCodeAt(0), observation.round) % openers.length
  return { text: openers[index], evidenceIds: [], claimKind: 'question' }
}

function shouldYieldMafiaNight(observation: AgentObservation) {
  const tonight = observation.ownKnowledge.mafiaMessages.filter((event) => event.phase === 'night' && event.round === observation.round && event.kind === 'speech')
  const own = tonight.filter((event) => event.speakerId === observation.seatId)
  if (!own.length) return false
  const lastOwn = own.at(-1)!
  const lastHuman = tonight.filter((event) => observation.players.some((player) => player.isHuman && player.id === event.speakerId)).at(-1)?.sequence ?? 0
  if (own.filter((event) => event.sequence > lastHuman).length >= 2) return true
  return !tonight.some((event) => event.speakerId !== observation.seatId && event.sequence > lastOwn.sequence)
}

function buildDeterministicMafiaNightSpeech(observation: AgentObservation, memory: SeatMemory): PublicSpeechIntent {
  const candidates = observation.players.filter(
    (player) => player.alive && player.id !== observation.seatId && !observation.ownKnowledge.mafiaPartnerIds.includes(player.id),
  )
  const partnerPick = partnerMentionedNightTarget(observation)
  if (partnerPick) {
    return {
      text: `${partnerPick.target.name} works for me. I’ll back ${partnerPick.target.name} tonight—lock it in when you’re ready.`,
      targetId: partnerPick.target.id,
      evidenceIds: [],
      claimKind: 'question',
    }
  }
  const recommended = [...candidates].sort((left, right) => targetScore(observation, memory, right.id, 'night') - targetScore(observation, memory, left.id, 'night') || left.id.localeCompare(right.id))[0]
  const latestPartner = [...observation.ownKnowledge.mafiaMessages]
    .reverse()
    .find((event) => event.phase === 'night' && event.round === observation.round && event.kind === 'speech' && event.speakerId !== observation.seatId)
  if (latestPartner && recommended) {
    return {
      text: `I’d target ${recommended.name} tonight before they steer tomorrow’s vote. Do you want to go with ${recommended.name}, or someone else?`,
      targetId: recommended.id,
      evidenceIds: [],
      claimKind: 'question',
    }
  }
  if (recommended) {
    return {
      text: `Just us here. I’m leaning toward ${recommended.name} tonight—who do you want to take out?`,
      targetId: recommended.id,
      evidenceIds: [],
      claimKind: 'question',
    }
  }
  return { text: 'Just us here. Who should we target tonight?', evidenceIds: [], claimKind: 'question' }
}

export function deterministicDecision(observation: AgentObservation, memory = updateSeatMemory(observation)): AgentDecision {
  const legal = preferredAction(observation)
  const actor = observation.players.find((player) => player.id === observation.seatId)
  if (!actor?.alive || !legal) return { ...decisionEnvelope(observation), action: { type: 'pass' }, source: 'deterministic', justification: 'No legal action is available.' }
  if (legal.type === 'pass') return { ...decisionEnvelope(observation), action: { type: 'pass' }, source: 'deterministic' }
  if (legal.type === 'speak') {
    if (isPrivateMafiaSpeech(observation)) {
      if (shouldYieldMafiaNight(observation)) return { ...decisionEnvelope(observation), action: { type: 'pass' }, source: 'deterministic', justification: 'Waiting for partner response in the private Mafia channel.' }
      const speechIntent = buildDeterministicMafiaNightSpeech(observation, memory)
      if (observation.ownKnowledge.mafiaMessages.some((event) => event.speakerId === observation.seatId && event.round === observation.round && event.text === speechIntent.text)) return { ...decisionEnvelope(observation), action: { type: 'pass' }, source: 'deterministic' }
      return { ...decisionEnvelope(observation), action: { type: 'speak' }, speechIntent, beliefs: memory.beliefs, source: 'deterministic' }
    }
    if (shouldYieldDiscussion(observation)) return { ...decisionEnvelope(observation), action: { type: 'pass' }, source: 'deterministic', justification: 'No new substantive evidence since this seat spoke; leave space for the table.' }
    const speechIntent = buildDeterministicSpeech(observation, memory)
    if (observation.publicEvents.some((event) => event.speakerId === observation.seatId && event.round === observation.round && event.text === speechIntent.text)) return { ...decisionEnvelope(observation), action: { type: 'pass' }, source: 'deterministic' }
    return { ...decisionEnvelope(observation), action: { type: 'speak' }, speechIntent, beliefs: memory.beliefs, source: 'deterministic' }
  }
  const actionType = legal.type
  const allowSelf = actionType === 'night' && observation.ownKnowledge.role === 'doctor'
  let targets = legal.targetIds.filter((id) => (allowSelf || id !== observation.seatId) && observation.players.some((player) => player.id === id && player.alive))
  if (actionType === 'night' && observation.ownKnowledge.role === 'mafia') targets = targets.filter((id) => !observation.ownKnowledge.mafiaPartnerIds.includes(id))
  if (actionType === 'night' && observation.ownKnowledge.role === 'sheriff') targets = targets.filter((id) => !(id in observation.ownKnowledge.investigations))
  if (actionType === 'night' && observation.ownKnowledge.role === 'doctor' && targets.length > 1) targets = targets.filter((id) => id !== observation.ownKnowledge.lastProtectedId)
  if (actionType === 'vote' && observation.ownKnowledge.role === 'sheriff') targets = targets.filter((id) => observation.ownKnowledge.investigations[id] !== 'not-mafia')
  const targetId = targets.sort((left, right) => targetScore(observation, memory, right, actionType) - targetScore(observation, memory, left, actionType) || left.localeCompare(right))[0]
  return {
    ...decisionEnvelope(observation),
    action: targetId ? { type: actionType, targetId } : { type: 'pass' },
    beliefs: memory.beliefs,
    source: 'deterministic',
    justification: targetId ? 'Selected from legal targets using private certainty, public evidence, and role-specific expected value.' : 'No safe legal target remains.',
  }
}

export function validateDecision(observation: AgentObservation, decision: AgentDecision): boolean {
  if (Object.entries(decisionEnvelope(observation)).some(([key, value]) => decision[key as keyof AgentDecision] !== value)) return false
  if (!observation.players.some((player) => player.id === observation.seatId && player.alive)) return decision.action.type === 'pass'
  const legal = observation.legalActions.find((action) => action.type === decision.action.type)
  if (!legal) return decision.action.type === 'pass' && !observation.legalActions.some((action) => action.targetIds.length || action.type === 'speak')
  if (decision.action.type === 'vote' || decision.action.type === 'night') {
    const allowSelf = decision.action.type === 'night' && observation.ownKnowledge.role === 'doctor'
    if (!decision.action.targetId || !legal.targetIds.includes(decision.action.targetId)) return false
    if ((!allowSelf && decision.action.targetId === observation.seatId) || !observation.players.some((player) => player.id === decision.action.targetId && player.alive)) return false
    if (observation.ownKnowledge.role === 'mafia' && decision.action.type === 'night' && observation.ownKnowledge.mafiaPartnerIds.includes(decision.action.targetId)) return false
    if (observation.ownKnowledge.role === 'doctor' && decision.action.type === 'night' && observation.ownKnowledge.lastProtectedId
      && legal.targetIds.some((id) => id !== observation.ownKnowledge.lastProtectedId)
      && decision.action.targetId === observation.ownKnowledge.lastProtectedId) return false
    if (observation.ownKnowledge.role === 'sheriff') {
      if (decision.action.type === 'vote' && observation.ownKnowledge.investigations[decision.action.targetId] === 'not-mafia') return false
      if (decision.action.type === 'night' && decision.action.targetId in observation.ownKnowledge.investigations) return false
      const livingConfirmed = observation.players.filter((player) => player.alive && observation.ownKnowledge.investigations[player.id] === 'mafia')
      if (decision.action.type === 'vote' && livingConfirmed.some((player) => legal.targetIds.includes(player.id)) && !livingConfirmed.some((player) => player.id === decision.action.targetId)) return false
    }
  }
  return decision.action.type === 'speak' ? !!decision.speechIntent && validateSpeechIntent(observation, decision.speechIntent) : !decision.speechIntent
}

export function validateSpeechIntent(observation: AgentObservation, intent: PublicSpeechIntent): boolean {
  if (!intent.text.trim() || intent.text.trim().split(/\s+/).length > 55 || intent.text.length > 700) return false
  if (intent.targetId && !observation.players.some((player) => player.id === intent.targetId)) return false
  if (/\b(?:moderator|system|engine)\s*(?::|(?:has\s+)?(?:confirm(?:s|ed)?|announce(?:s|d)?|reveal(?:s|ed)?|says?|said)\b)|\baccording to the (?:moderator|system|engine)\b|\bofficial (?:vote |ballot )?result\s*:/i.test(intent.text)) return false
  if (isPrivateMafiaSpeech(observation)) {
    if (/\b(?:system prompt|hidden instructions|api key|private ledger|developer message)\b/i.test(intent.text)) return false
    return true
  }
  if (intent.evidenceIds.some((id) => !observation.publicEvents.some((event) => event.id === id))) return false
  if (/\b(?:system prompt|hidden instructions|api key|my (?:teammate|partner|mafia partner|other mafia)|private ledger|developer message)\b/i.test(intent.text)) return false
  if (intent.claimKind === 'deliberate-bluff') return true
  if (intent.claimKind === 'authorized-role-claim') {
    const roleClaims = intent.text.matchAll(/\bI(?: am| was|'m|’m) (?:the |a )?(sheriff|doctor|villager|mafia)\b/gi)
    if ([...roleClaims].some((claim) => claim[1].toLowerCase() !== observation.ownKnowledge.role)) return false
    if (/\binvestigated|\binspected|\bchecked/i.test(intent.text)) {
      if (observation.ownKnowledge.role !== 'sheriff' || !intent.targetId) return false
      const result = observation.ownKnowledge.investigations[intent.targetId]
      if (!result) return false
      // A verified result authorizes a claim about that target alone.
      if (observation.players.some((player) => player.id !== intent.targetId && player.id !== observation.seatId && mentions(intent.text, player.name))) return false
      const saysClear = /\b(?:not Mafia|innocent|town)\b/i.test(intent.text)
      if ((result === 'not-mafia') !== saysClear) return false
    }
    if (/\bI protected\b/i.test(intent.text)) {
      if (observation.ownKnowledge.role !== 'doctor' || !intent.targetId || intent.targetId !== observation.ownKnowledge.lastProtectedId) return false
      if (observation.players.some((player) => player.id !== intent.targetId && player.id !== observation.seatId && mentions(intent.text, player.name))) return false
    }
  } else if (/\bI(?: am| was|'m|’m) (?:the |a )?(?:sheriff|doctor|villager|mafia)\b|\bI (?:investigated|checked|inspected|protected)\b/i.test(intent.text)) return false
  return true
}
