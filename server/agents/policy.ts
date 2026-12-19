import type { AgentDecision, AgentObservation, PublicSpeechIntent } from '../../src/shared/rooms.js'
import { entropy, mentions, updateSeatMemory, type SeatMemory } from './memory.js'
import { checkRepetition, stableHash } from './repetition.js'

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

export function meaningfulDiscussionEvents(observation: AgentObservation, memory?: SeatMemory) {
  const livingIds = new Set(observation.players.filter((player) => player.alive).map((player) => player.id))
  const own = observation.players.find((player) => player.id === observation.seatId)
  const majorClaimEventIds = new Set(
    (memory?.claims ?? [])
      .filter((claim) => ['role', 'investigate', 'accuse', 'retract', 'vote', 'abstain'].includes(claim.kind))
      .map((claim) => claim.eventId),
  )
  const openQuestionEventIds = new Set(
    (memory?.openQuestions ?? [])
      .filter((q) => !q.answered && q.round === observation.round && q.toId === observation.seatId && livingIds.has(q.fromId))
      .map((q) => q.eventId),
  )
  return observation.publicEvents.filter((event) => {
    if (event.phase !== 'discussion' || event.round !== observation.round || event.kind !== 'speech') return false
    if (!event.speakerId || event.speakerId === observation.seatId || !livingIds.has(event.speakerId)) return false
    if (observation.players.some((player) => player.id === event.speakerId && player.isHuman)) return true
    if (openQuestionEventIds.has(event.id) || majorClaimEventIds.has(event.id)) return true
    if (own && mentions(event.text, own.name) && (event.text.includes('?') || /\b(?:suspect|mafia|lying|vote|explain)\b/i.test(event.text))) return true
    return /\b(?:I (?:investigated|protected|voted)|contradict|changed my|abstain)\b/i.test(event.text)
  })
}

/**
 * Computes pairs (seatId <-> otherId) that have already traded >= 2 exchanges
 * in the current discussion round without any intervening role/investigation/contradiction claim (R4).
 */
export function pairExchangeBlockedIds(observation: AgentObservation, memory: SeatMemory): string[] {
  const roundSpeeches = observation.publicEvents.filter(
    (event) => event.phase === 'discussion' && event.round === observation.round && event.kind === 'speech' && event.speakerId,
  )
  const newFactEventIds = new Set<string>([
    ...memory.claims.filter((c) => c.kind === 'role' || c.kind === 'investigate').map((c) => c.eventId),
    ...memory.contradictions.flatMap((c) => c.evidenceIds),
  ])
  const lastFactSeq = roundSpeeches.filter((e) => newFactEventIds.has(e.id)).at(-1)?.sequence ?? 0
  const postFact = roundSpeeches.filter((e) => e.sequence > lastFactSeq)
  const own = observation.players.find((p) => p.id === observation.seatId)
  if (!own) return []

  const blocked: string[] = []
  for (const other of observation.players) {
    if (!other.alive || other.id === observation.seatId || other.isHuman) continue
    let ownToOther = 0
    let otherToOwn = 0
    for (const ev of postFact) {
      if (ev.speakerId === observation.seatId && mentions(ev.text, other.name)) ownToOther++
      else if (ev.speakerId === other.id && mentions(ev.text, own.name)) otherToOwn++
    }
    if (Math.min(ownToOther, otherToOwn) >= 2) blocked.push(other.id)
  }
  return blocked
}

export interface DiscussionEligibility {
  eligible: boolean
  reason: string
  blockedPairIds: string[]
}

/** Deterministic eligibility pass-gate replacing the legacy regex gate (C3-2 Option B). */
export function evaluateDiscussionEligibility(observation: AgentObservation, memory: SeatMemory): DiscussionEligibility {
  const blockedPairIds = pairExchangeBlockedIds(observation, memory)
  const own = observation.publicEvents.filter((event) => event.phase === 'discussion' && event.round === observation.round && event.speakerId === observation.seatId)
  if (!own.length) return { eligible: true, reason: 'opening', blockedPairIds }

  const last = own.at(-1)!
  const livingIds = new Set(observation.players.filter((player) => player.alive).map((player) => player.id))
  const unansweredForSelf = (memory.openQuestions ?? []).filter(
    (q) => !q.answered && q.round === observation.round && q.toId === observation.seatId && livingIds.has(q.fromId) && !blockedPairIds.includes(q.fromId),
  )

  const maxPerDay = observation.round === 0 ? 1 : memory.ledger?.rules.noInfoDayOne ? 2 : 3
  if (own.length >= maxPerDay && unansweredForSelf.length === 0) {
    return { eligible: false, reason: 'per-day-cap', blockedPairIds }
  }

  const lastHuman = observation.publicEvents
    .filter((event) => event.phase === 'discussion' && event.round === observation.round && observation.players.some((player) => player.isHuman && player.alive && player.id === event.speakerId))
    .at(-1)?.sequence ?? 0
  if (own.filter((event) => event.sequence > lastHuman).length >= 2 && unansweredForSelf.length === 0) {
    return { eligible: false, reason: 'waiting-for-table', blockedPairIds }
  }

  if (unansweredForSelf.length > 0) return { eligible: true, reason: 'direct-question', blockedPairIds }

  // Once a seat has already spoken >= 2 times and publicly committed to a vote/abstain today,
  // only wake it again for a living human speaking, a role/investigation claim, or a contradiction — not generic vote echoes.
  const committedAlready = own.length >= 2 && hasPublicVoteCommitment(observation, memory)
  const highPriorityIds = new Set(
    memory.claims.filter((c) => c.kind === 'role' || c.kind === 'investigate' || c.kind === 'retract').map((c) => c.eventId),
  )
  const relevant = meaningfulDiscussionEvents(observation, memory).filter((event) => {
    if (event.sequence <= last.sequence) return false
    if (event.speakerId && blockedPairIds.includes(event.speakerId)) return false
    if (!committedAlready) return true
    const isHuman = observation.players.some((player) => player.id === event.speakerId && player.isHuman)
    return isHuman || highPriorityIds.has(event.id)
  })
  if (relevant.length > 0) return { eligible: true, reason: 'new-evidence', blockedPairIds }

  return { eligible: false, reason: 'nothing-new', blockedPairIds }
}

const COMMITMENT_TEXT_RE = /\b(?:I(?:'m|’m| am) (?:voting|staying on|locking(?: in)?(?: on)?|committing to|moving my vote to|on|abstaining)|I (?:will |plan to |am going to )?(?:vote|abstain)|my vote (?:is|stays|remains)|I (?:support|favor) (?:eliminating|abstaining))\b/i

export function hasPublicVoteCommitment(
  observation: AgentObservation,
  memory: SeatMemory,
  extraStatement?: string,
): boolean {
  if (memory.commitments.some((c) => c.speakerId === observation.seatId && c.round === observation.round)) return true
  const ownToday = observation.publicEvents.filter(
    (event) => event.phase === 'discussion' && event.round === observation.round && event.kind === 'speech' && event.speakerId === observation.seatId,
  )
  const ownIds = new Set(ownToday.map((e) => e.id))
  if (memory.claims.some((c) => c.speakerId === observation.seatId && (c.kind === 'vote' || c.kind === 'abstain') && ownIds.has(c.eventId))) return true
  if (ownToday.some((e) => COMMITMENT_TEXT_RE.test(e.text))) return true
  if (extraStatement && COMMITMENT_TEXT_RE.test(extraStatement)) return true
  return false
}

function shouldYieldDiscussion(observation: AgentObservation, memory: SeatMemory) {
  return !evaluateDiscussionEligibility(observation, memory).eligible
}

/**
 * Deterministic belief-readiness check (P2-3 Option A):
 * Returns true once this seat has enough converged belief state (public vote/abstain commitment,
 * confirmed Sheriff check, belief separation, Round 0 greeting complete, or yielded saturation)
 * to add its vote toward the majority Call-the-Vote / Begin-Night-1 quorum.
 */
export function isBeliefReadyToVote(
  observation: AgentObservation,
  memory: SeatMemory,
  yielded = false,
  pendingStatement?: string,
): boolean {
  if (observation.phase !== 'discussion' || isPrivateMafiaSpeech(observation)) return false
  const living = observation.players.filter((player) => player.alive)
  const livingIds = new Set(living.map((player) => player.id))
  if (!livingIds.has(observation.seatId)) return false

  const speechesToday = observation.publicEvents.filter(
    (event) => event.phase === 'discussion' && event.round === observation.round && event.kind === 'speech' && event.speakerId,
  )
  const ownSpeechesToday = speechesToday.filter((event) => event.speakerId === observation.seatId).length + (pendingStatement ? 1 : 0)
  const speakers = new Set(speechesToday.map((event) => event.speakerId))
  if (pendingStatement) speakers.add(observation.seatId)
  const distinctSpeakersToday = speakers.size
  const totalSpeeches = speechesToday.length + (pendingStatement ? 1 : 0)
  if (ownSpeechesToday < 1) return false

  const unansweredForSelf = (memory.openQuestions ?? []).filter(
    (q) => !q.answered && q.round === observation.round && q.toId === observation.seatId && livingIds.has(q.fromId),
  )
  if (unansweredForSelf.length > 0 && !pendingStatement) return false

  const minSpeakers = Math.max(2, Math.ceil(living.length * 0.5))
  const minSpeeches = Math.max(3, Math.ceil(living.length * 0.6))

  // Round 0 (opening talk before Night 1): ready once this seat has greeted and at least half the living table has spoken.
  if (observation.round === 0) {
    return distinctSpeakersToday >= minSpeakers || totalSpeeches >= living.length
  }

  if (totalSpeeches < minSpeeches && distinctSpeakersToday < minSpeakers) return false

  // 1. Sheriff holding a living confirmed Mafia (and already spoke today to present it).
  if (observation.ownKnowledge.role === 'sheriff'
    && living.some((p) => p.id !== observation.seatId && observation.ownKnowledge.investigations[p.id] === 'mafia')) {
    return true
  }

  // 2. Public vote or abstain commitment stated today once the table has had a round of discussion.
  if (hasPublicVoteCommitment(observation, memory, pendingStatement) && distinctSpeakersToday >= minSpeakers) {
    return true
  }

  // 3. Even-parity no-kill Day 1 with no contradictions once the table has chimed in.
  if (memory.ledger?.rules.abstainRecommendedIfNoInfo
    && !memory.contradictions.some((c) => livingIds.has(c.speakerId))
    && distinctSpeakersToday >= minSpeakers) {
    return true
  }

  // 4. Belief convergence: top suspect stands clearly above prior or average belief entropy has tightened.
  const livingOthers = living.filter((p) => p.id !== observation.seatId)
  const probs = livingOthers.map((p) => probability(memory, p.id))
  if (probs.length >= 2) {
    const maxP = Math.max(...probs)
    const minP = Math.min(...probs)
    const spread = maxP - minP
    const prior = (memory.ledger?.counts.remainingMafia ?? 2) / Math.max(1, livingOthers.length)
    const avgEntropy = probs.reduce((sum, p) => sum + entropy(p), 0) / probs.length
    if ((maxP >= Math.max(0.55, prior + 0.16) && spread >= 0.22) || (avgEntropy <= 0.62 && spread >= 0.25)) {
      return true
    }
  }

  // 5. Information saturation: seat has yielded (nothing new / hit per-day cap) after a round of table talk.
  if (yielded && (totalSpeeches >= living.length || distinctSpeakersToday >= minSpeakers)) {
    return true
  }

  return false
}

/** Guards model-emitted readyToVote so a single early turn can't call the vote before the table speaks. */
export function allowModelVoteCall(observation: AgentObservation, memory: SeatMemory, pendingStatement?: string): boolean {
  if (observation.phase !== 'discussion' || isPrivateMafiaSpeech(observation)) return false
  const living = observation.players.filter((player) => player.alive)
  const livingIds = new Set(living.map((player) => player.id))
  const speechesToday = observation.publicEvents.filter(
    (event) => event.phase === 'discussion' && event.round === observation.round && event.kind === 'speech' && event.speakerId,
  )
  const unansweredForSelf = (memory.openQuestions ?? []).filter(
    (q) => !q.answered && q.round === observation.round && q.toId === observation.seatId && livingIds.has(q.fromId),
  )
  if (unansweredForSelf.length > 0 && !pendingStatement) return false
  const speakers = new Set(speechesToday.map((event) => event.speakerId))
  if (pendingStatement) speakers.add(observation.seatId)
  const minSpeakers = Math.max(2, Math.floor(living.length * 0.5))
  return speakers.size >= minSpeakers || speechesToday.length + (pendingStatement ? 1 : 0) >= Math.max(2, Math.ceil(living.length * 0.5))
}

function pickNonRepeating(
  candidates: readonly string[],
  priorLines: readonly string[],
  seed: number,
): string {
  for (let offset = 0; offset < candidates.length; offset += 1) {
    const line = candidates[(seed + offset) % candidates.length]
    if (checkRepetition(line, priorLines).ok) return line
  }
  return candidates[seed % candidates.length]
}

export function addressesDeadPlayer(
  observation: AgentObservation,
  text: string,
  targetId?: string,
  claimKind?: PublicSpeechIntent['claimKind'],
): boolean {
  const dead = observation.players.filter((player) => !player.alive)
  if (!dead.length) return false
  if (targetId && claimKind === 'question' && dead.some((player) => player.id === targetId)) return true
  const clauses = text.match(/[^.!?\n]+[.!?\n]?/g) ?? [text]
  for (const player of dead) {
    const aliases = [player.name, player.name.split(/\s+/)[0]].filter(Boolean)
    for (const clause of clauses) {
      const trimmed = clause.trim()
      if (!trimmed) continue
      const talksAboutDeath = /\b(?:died|killed|eliminated|flipped|was\s+(?:the\s+)?(?:sheriff|doctor|villager|mafia)|didn't\s+survive|did\s+not\s+survive)\b/i.test(trimmed)
      for (const alias of aliases) {
        const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const startsWithDirectAddress = new RegExp(`^(?:hey\\s+|look,\\s+|wait,\\s+)?${escaped}\\s*[,:]`, 'i').test(trimmed)
        const secondPerson = /\b(?:you|your|you're|you’re|give us|explain|answer|tell us|name a|share your)\b/i.test(trimmed) || trimmed.endsWith('?')
        if (startsWithDirectAddress && !talksAboutDeath) return true
        const trailingVocative = new RegExp(`,\\s*${escaped}\\s*[?!.]?$`, 'i').test(trimmed)
        if (trailingVocative && secondPerson && !talksAboutDeath) return true
      }
    }
  }
  return false
}

export function buildDeterministicSpeech(observation: AgentObservation, memory: SeatMemory): PublicSpeechIntent {
  const own = observation.players.find((player) => player.id === observation.seatId)
  const living = observation.players.filter((player) => player.alive && player.id !== observation.seatId)
  const name = (id: string) => observation.players.find((player) => player.id === id)?.name ?? 'that player'
  const currentEventIds = new Set(observation.publicEvents.map((event) => event.id))
  const priorPublicLines = observation.publicEvents.filter((event) => event.kind === 'speech').map((event) => event.text)
  const seed = stableHash(`${observation.gameId}:${observation.seatId}:${observation.round}:${priorPublicLines.length}`)
  const previousOwn = observation.publicEvents.filter((event) => event.speakerId === observation.seatId && event.round === observation.round && event.phase === 'discussion').at(-1)
  // Live challenges must come from a living speaker in the current discussion round (fixes M0 & M5).
  const latestChallenge = [...memory.events].reverse().find((event) =>
    event.sequence > (previousOwn?.sequence ?? 0)
    && event.round === observation.round
    && event.phase === 'discussion'
    && currentEventIds.has(event.id)
    && event.kind === 'speech'
    && event.speakerId !== observation.seatId
    && living.some((player) => player.id === event.speakerId)
    && own && mentions(event.text, own.name))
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
    if (selfAccused) {
      const hasOwnRecord = memory.ballots.length > 0 || memory.claims.some((claim) => claim.speakerId === observation.seatId)
      const defenseText = hasOwnRecord
        ? `${latestChallenge.speaker}, an accusation does not establish my role. Look at my recorded votes and claims alongside the alternative—what specific inconsistency actually holds up?`
        : `${latestChallenge.speaker}, an accusation does not establish my role. No ballots exist yet—what concrete behavior here actually points to me over anyone else?`
      return { text: defenseText, evidenceIds: [latestChallenge.id], targetId: latestChallenge.speakerId, claimKind: 'question' }
    }
    const leadSuspect = [...living]
      .filter((player) => player.id !== latestChallenge.speakerId)
      .sort((a, b) => probability(memory, b.id) - probability(memory, a.id) || a.id.localeCompare(b.id))[0]
    const otherName = leadSuspect?.name ?? latestChallenge.speaker
    // Varied replies with no "because" / "I am" loop triggers and no legacy "provisional" cliché.
    const replyPool = [
      `${latestChallenge.speaker}, fair question—right now I'm keeping an eye on ${otherName}, though we still need clearer signals. Who tops your list?`,
      `${latestChallenge.speaker}, I don't have a firm suspect yet; ${otherName} is my closest watch so far. What stood out to you?`,
      `${latestChallenge.speaker}, I'm leaning lightly toward checking ${otherName} first, pending more answers. Who looks shakiest from your seat?`,
      `${latestChallenge.speaker}, still sorting reads here—${otherName} hasn't given us much to go on. Where would your vote land right now?`,
      `${latestChallenge.speaker}, nothing locks anyone in for me yet, though ${otherName} is worth pressing. What's your strongest read so far?`,
      `${latestChallenge.speaker}, I'd rather hear from ${otherName} before committing to a target. Who do you think is dodging scrutiny?`,
    ]
    return {
      text: pickNonRepeating(replyPool, priorPublicLines, seed),
      evidenceIds: [latestChallenge.id],
      targetId: latestChallenge.speakerId,
      claimKind: 'question',
    }
  }
  const voteChange = [...memory.voteChanges].reverse().find(({ ballot, commitment }) =>
    ballot.round === observation.round - 1 && currentEventIds.has(ballot.eventId) && currentEventIds.has(commitment.eventId)
    && living.some((player) => player.id === ballot.voterId))
  if (voteChange) {
    const { ballot, commitment } = voteChange
    const actual = ballot.targetId ? `you voted for ${name(ballot.targetId)}` : 'you abstained'
    return { text: `${name(ballot.voterId)}, you said you’d vote for ${name(commitment.targetId)}, then ${actual}. What changed?`, targetId: ballot.voterId, evidenceIds: [commitment.eventId, ballot.eventId], claimKind: 'public-evidence' }
  }
  // Only push back for a Sheriff-cleared innocent if someone has actually accused or voted for them (fixes B1-R2).
  const pressuredInnocent = living.find((player) =>
    observation.ownKnowledge.investigations[player.id] === 'not-mafia'
    && (memory.claims.some((claim) => claim.targetId === player.id && claim.speakerId !== observation.seatId && ['accuse', 'vote', 'investigate'].includes(claim.kind))
      || memory.ballots.some((ballot) => ballot.targetId === player.id && ballot.round === observation.round - 1)))
  if (observation.ownKnowledge.role === 'sheriff' && pressuredInnocent) {
    const defensePool = [
      `The case against ${pressuredInnocent.name} looks thin right now. Who else at this table deserves real scrutiny before we vote?`,
      `I don't buy the push on ${pressuredInnocent.name} yet. Can we press one of the quieter seats before locking anything in?`,
      `Going after ${pressuredInnocent.name} feels premature to me. What's the strongest case on someone else here?`,
    ]
    return { text: pickNonRepeating(defensePool, priorPublicLines, seed), targetId: pressuredInnocent.id, evidenceIds: [], claimKind: 'question' }
  }
  const voted = [...memory.commitments].reverse().find((claim) => claim.round === observation.round && currentEventIds.has(claim.eventId) && living.some((player) => player.id === claim.speakerId))
  if (voted) return { text: `${name(voted.speakerId)}, you committed to ${name(voted.targetId)}. What public evidence would make you change that vote?`, evidenceIds: [voted.eventId], targetId: voted.speakerId, claimKind: 'question' }
  const target = [...living].sort((a, b) => probability(memory, b.id) - probability(memory, a.id) || a.id.localeCompare(b.id))[0]
  const subject = target?.name ?? 'Everyone'
  // If a player flipped today/recently and a living voter is still at the table, press that flip-voter connection!
  const recentFlip = [...(memory.ledger?.flipVoterLinks ?? [])].reverse().find(
    (link) => link.deathRound >= observation.round - 1 && link.votedForVictim.some((v) => v.alive && v.voterId !== observation.seatId),
  )
  if (recentFlip && observation.round >= 2) {
    const voter = recentFlip.votedForVictim.find((v) => v.alive && v.voterId !== observation.seatId)!
    const flipLines = [
      `${voter.voterName}, ${recentFlip.victimName} flipped ${recentFlip.revealedRole} after your Day ${voter.round} vote on them—what made you push that way?`,
      `With ${recentFlip.victimName} revealed as ${recentFlip.revealedRole}, ${voter.voterName}, walk us through why you voted there on Day ${voter.round}?`,
      `${recentFlip.victimName} turned out ${recentFlip.revealedRole}. ${voter.voterName}, how does your Day ${voter.round} vote look to you now?`,
    ]
    return { text: pickNonRepeating(flipLines, priorPublicLines, seed), targetId: voter.voterId, evidenceIds: [voter.ballotEventId], claimKind: 'public-evidence' }
  }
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
    return { text: pickNonRepeating(preNightOpeners, priorPublicLines, seed), evidenceIds: [], claimKind: 'question' }
  }
  // Combinatorial short-clause opener pool (each clause <= 6 words -> zero 8-word overlap unless BOTH lead & question collide: 1 in 1,024!).
  const openerLeads = memory.ledger?.rules.noInfoDayOne
    ? [
        'Quiet night—', 'Empty morning—', 'No body at dawn—', 'Zero clues yet—',
        'Clean slate today—', 'Everyone survived—', 'Still no flips—', 'Blank board so far—',
        'Calm start—', 'No death last night—', 'All six still here—', 'Nothing proven yet—',
        'Doctor save or skip—', 'Fresh morning—', 'Slow opening—', 'No hard facts yet—',
        'No kill overnight—', 'Early start—', 'Unusual quiet night—', 'Still zero info—',
        'Tough to guess blind—', 'No night clues—', 'Peaceful dawn—', 'Even table so far—',
        'Light start today—', 'No leads yet—', 'First morning—', 'No casualties overnight—',
        'Quiet table—', 'Hardly any info—', 'Cold open—', 'Zero flips so far—',
      ]
    : [
        'Taking stock—', 'Before we rush—', 'Looking around—', 'Stepping back—',
        'Sorting the noise—', 'Checking in—', 'Not locking in yet—', 'Pausing here—',
        'Reading the room—', 'Weighing options—', 'Watching closely—', 'Checking reactions—',
        'Before votes close—', 'Quick check—', 'Looking at quiet seats—', 'Comparing reads—',
        'Sizing things up—', 'Hold on—', 'Fair point aside—', 'Thinking out loud—',
        'Before a wagon forms—', 'Checking footing—', 'Still undecided—', 'Keeping eyes open—',
        'Fresh look—', 'Going off behavior—', 'Listening closely—', 'Starting fresh—',
        'Checking the board—', 'Looking for leads—', 'Quick pulse check—', 'Before we commit—',
      ]
  const openerQuestions = [
    `${subject}, who stands out?`,
    `${subject}, vote or abstain?`,
    `${subject}, who looks shakiest?`,
    `${subject}, any early lean?`,
    `${subject}, who feels off?`,
    `${subject}, what caught you?`,
    `${subject}, who seems careful?`,
    `${subject}, any town read?`,
    `${subject}, who's too quiet?`,
    `${subject}, what's your gut?`,
    `${subject}, who's dodging scrutiny?`,
    `${subject}, seeing any pair?`,
    `${subject}, who should talk next?`,
    `${subject}, ready to vote?`,
    `${subject}, worth skipping today?`,
    `${subject}, who felt rehearsed?`,
    `${subject}, anyone look clean?`,
    `${subject}, what's your angle?`,
    `${subject}, who pushed hardest?`,
    `${subject}, any real suspect?`,
    `${subject}, who's hiding back?`,
    `${subject}, what's your read?`,
    `${subject}, who'd you press?`,
    `${subject}, anything feel forced?`,
    `${subject}, who's steering things?`,
    `${subject}, leaning anywhere yet?`,
    `${subject}, who's staying safe?`,
    `${subject}, who'd you clear?`,
    `${subject}, hearing any slip?`,
    `${subject}, where's your head?`,
    `${subject}, any hunch yet?`,
    `${subject}, who needs testing?`,
  ]
  const seed2 = stableHash(`${observation.gameId}:opener-q:${observation.round}:${observation.seatId}`) ^ Math.imul(seed, 2654435761)
  const leadCount = openerLeads.length - 1 // 31 (coprime with 32 questions -> 992 distinct pairs, zero lockstep)
  const combinedPool: string[] = []
  for (let i = 0; i < 32; i += 1) {
    const lead = openerLeads[(seed + i) % leadCount]
    const question = openerQuestions[((seed2 >>> 0) + i * 7) % openerQuestions.length]
    combinedPool.push(`${lead} ${question}`)
  }
  return { text: pickNonRepeating(combinedPool, priorPublicLines, 0), evidenceIds: [], claimKind: 'question' }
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
    if (shouldYieldDiscussion(observation, memory)) {
      return {
        ...decisionEnvelope(observation),
        action: { type: 'pass' },
        ...(isBeliefReadyToVote(observation, memory, true) ? { readyToVote: true } : {}),
        source: 'deterministic',
        justification: 'No new substantive evidence since this seat spoke; leave space for the table.',
      }
    }
    const speechIntent = buildDeterministicSpeech(observation, memory)
    const priorSpeech = observation.publicEvents.filter((event) => event.kind === 'speech').map((event) => event.text)
    if (!checkRepetition(speechIntent.text, priorSpeech).ok) {
      return {
        ...decisionEnvelope(observation),
        action: { type: 'pass' },
        ...(isBeliefReadyToVote(observation, memory, true) ? { readyToVote: true } : {}),
        source: 'deterministic',
        justification: 'Avoided repeating an earlier line in this game.',
      }
    }
    return {
      ...decisionEnvelope(observation),
      action: { type: 'speak' },
      speechIntent,
      ...(isBeliefReadyToVote(observation, memory, false) ? { readyToVote: true } : {}),
      beliefs: memory.beliefs,
      source: 'deterministic',
    }
  }
  const actionType = legal.type
  const allowSelf = actionType === 'night' && observation.ownKnowledge.role === 'doctor'
  let targets = legal.targetIds.filter((id) => (allowSelf || id !== observation.seatId) && observation.players.some((player) => player.id === id && player.alive))
  if (actionType === 'night' && observation.ownKnowledge.role === 'mafia') targets = targets.filter((id) => !observation.ownKnowledge.mafiaPartnerIds.includes(id))
  if (actionType === 'night' && observation.ownKnowledge.role === 'sheriff') targets = targets.filter((id) => !(id in observation.ownKnowledge.investigations))
  if (actionType === 'night' && observation.ownKnowledge.role === 'doctor' && targets.length > 1) targets = targets.filter((id) => id !== observation.ownKnowledge.lastProtectedId)
  if (actionType === 'vote' && observation.ownKnowledge.role === 'sheriff') targets = targets.filter((id) => observation.ownKnowledge.investigations[id] !== 'not-mafia')
  // On even-parity no-kill Day 1 with no actionable suspicion, Town abstains instead of blind-voting (M6).
  if (actionType === 'vote' && observation.ownKnowledge.role !== 'mafia' && memory.ledger?.rules.abstainRecommendedIfNoInfo) {
    const hasConfirmedMafia = targets.some((id) => observation.ownKnowledge.investigations[id] === 'mafia')
    const hasLivingContradiction = memory.contradictions.some((item) => targets.includes(item.speakerId))
    const probs = targets.map((id) => probability(memory, id))
    const spread = probs.length ? Math.max(...probs) - Math.min(...probs) : 0
    if (!hasConfirmedMafia && !hasLivingContradiction && spread < 0.08) {
      return {
        ...decisionEnvelope(observation),
        action: { type: 'pass' },
        beliefs: memory.beliefs,
        source: 'deterministic',
        justification: 'Even-parity no-kill Day 1 with no actionable evidence; abstaining preserves parity and buys another night of information.',
      }
    }
  }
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
  // Never allow internal event IDs (e.g. public:33, game-1:public:18) or internal seat IDs (agent-june, seat-0) in spoken dialogue.
  if (/\b(?:public|private):\d+\b/i.test(intent.text) || /\b(?:agent-[a-z0-9-]+|seat-\d+)\b/i.test(intent.text)) return false
  if (observation.gameId.length >= 6 && intent.text.includes(observation.gameId)) return false
  // Catch legacy persona slugs leaked from opaque seatIds (e.g. saying "June" when agent-june's display name is "Olivia Bennett").
  const displayTokens = new Set(
    observation.players.flatMap((player) => player.name.toLowerCase().split(/\s+/).filter(Boolean)),
  )
  for (const player of observation.players) {
    const slugMatch = player.id.match(/^agent-([a-z]{3,})$/i)
    if (!slugMatch) continue
    const slug = slugMatch[1].toLowerCase()
    if (displayTokens.has(slug)) continue
    const cap = slug[0].toUpperCase() + slug.slice(1)
    if (new RegExp(`\\b${cap}\\b`).test(intent.text)) return false
  }
  if (!isPrivateMafiaSpeech(observation) && addressesDeadPlayer(observation, intent.text, intent.targetId, intent.claimKind)) return false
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
