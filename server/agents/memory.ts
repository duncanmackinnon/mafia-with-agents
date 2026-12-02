import type { AgentObservation, PublicEvent } from '../../src/shared/rooms.js'
import type { Role } from '../../src/domain/types.js'
import { MATCH_MAFIA_COUNT } from '../../src/domain/multiplayerEngine.js'

export interface Claim {
  eventId: string
  speakerId: string
  targetId?: string
  kind: 'accuse' | 'support' | 'role' | 'investigate' | 'retract' | 'vote'
  role?: Role
  result?: 'mafia' | 'not-mafia'
  commitment?: boolean
  strength: number
}

interface VoteCommitment { speakerId: string; targetId: string; eventId: string; round: number }
interface BallotRecord { voterId: string; targetId: string | null; eventId: string; round: number }
interface VoteChange { commitment: VoteCommitment; ballot: BallotRecord }

export interface SeatMemory {
  gameId: string
  seatId: string
  observationVersion: number
  events: PublicEvent[]
  claims: Claim[]
  beliefs: { targetId: string; mafiaProbability: number; evidenceIds: string[] }[]
  contradictions: { speakerId: string; evidenceIds: string[] }[]
  commitments: VoteCommitment[]
  ballots: BallotRecord[]
  voteChanges: VoteChange[]
  worlds: { mafiaIds: string[]; weight: number }[]
  modelPosterior?: { phaseId: string; observationVersion: number; beliefs: SeatMemory['beliefs'] }
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export function mentions(text: string, name: string) {
  return [name, name.split(/\s+/)[0]].filter(Boolean).some((alias) => new RegExp(`(?:^|\\W)${escape(alias)}(?:$|\\W)`, 'i').test(text))
}

function stripQuoted(text: string) {
  return text.replace(/["“][^"”]*["”]/g, '').replace(/`[^`]*`/g, '')
}

/** Conservative offline parser: claims stay claims, quoted questions are not facts. */
export function extractPublicClaims(observation: AgentObservation, events = observation.publicEvents): Claim[] {
  const claims: Claim[] = []
  for (const event of events) {
    if (!event.speakerId || event.kind !== 'speech') continue
    const text = stripQuoted(event.text)
    const clauses = text.match(/[^.!?;\n]+[.!?;\n]?/g) ?? []
    for (const clause of clauses) {
      const role = clause.trim().match(/^I(?: am| was|'m|’m) (?:the |a )?(mafia|sheriff|doctor|villager)\b/i)?.[1]?.toLowerCase() as Role | undefined
      if (role && !clause.trim().endsWith('?') && !/\b(?:if|unless)\b/i.test(clause)) claims.push({ eventId: event.id, speakerId: event.speakerId, kind: 'role', role, strength: 0 })
    }
    for (const target of observation.players) {
      if (target.id === event.speakerId) continue
      for (const clause of clauses) {
        if (!mentions(clause, target.name) || clause.trim().endsWith('?')) continue
        // A report about someone else's words is not an assertion by this speaker.
        if (/\b(?:said|says|asked|quoted|claims that|heard that)\b/i.test(clause)) continue
        if (/\b(?:retract|withdraw|take back|changed my mind|no longer suspect|won't vote for|won’t vote for|will not vote for)\b/i.test(clause)) {
          claims.push({ eventId: event.id, speakerId: event.speakerId, targetId: target.id, kind: 'retract', strength: 0 })
          continue
        }
        const clear = /\b(?:not mafia|isn't mafia|is not mafia|innocent|confirmed town|not suspicious|don't suspect|do not suspect)\b/i.test(clause)
        if (/\bI (?:investigated|checked|inspected)\b/i.test(clause) && /\b(?:mafia|town|innocent|clear)\b/i.test(clause)) {
          claims.push({ eventId: event.id, speakerId: event.speakerId, targetId: target.id, kind: 'investigate', result: clear || /\b(?:town|clear)\b/i.test(clause) ? 'not-mafia' : 'mafia', strength: 1.1 })
          continue
        }
        const vote = clause.match(/\bI(?: ((?:(?:will|am going to|plan to) )?vote|voted)|(?:'m|’m| am) (voting))(?: for)?\b(.*)/i)
        if (vote) {
          const named = observation.players.filter((player) => player.id !== event.speakerId && mentions(vote[3], player.name))
          if (named.length === 1 && named[0].id === target.id) {
            const commitment = !event.interrupted && vote[1]?.toLowerCase() !== 'voted'
              && !/\b(?:if|unless|might|maybe|probably|or)\b/i.test(clause)
            claims.push({ eventId: event.id, speakerId: event.speakerId, targetId: target.id, kind: 'vote', commitment, strength: 0.15 })
          }
          continue
        }
        if (clear || /\b(?:I trust|I believe|I defend|I support)\b/i.test(clause)) {
          claims.push({ eventId: event.id, speakerId: event.speakerId, targetId: target.id, kind: 'support', strength: 0.12 })
          continue
        }
        if (/\b(?:mafia|suspect|suspicious|lying|liar|evasive|don't trust|do not trust)\b/i.test(clause)) {
          const uncertain = /\b(?:maybe|perhaps|could|tentative|unsure)\b/i.test(clause)
          claims.push({ eventId: event.id, speakerId: event.speakerId, targetId: target.id, kind: 'accuse', strength: uncertain ? 0.06 : 0.18 })
        }
      }
    }
  }
  return claims
}

function combinations(values: string[], count: number) {
  const result: string[][] = []
  const visit = (start: number, current: string[]) => {
    if (current.length === count) { result.push([...current]); return }
    for (let index = start; index <= values.length - (count - current.length); index += 1) {
      current.push(values[index]); visit(index + 1, current); current.pop()
    }
  }
  if (count >= 0 && count <= values.length) visit(0, [])
  return result
}

/** Pure rebuild makes corrected/interrupted event text remove its old influence. */
function voteHistory(events: PublicEvent[], claims: Claim[]) {
  const byId = new Map(events.map((event) => [event.id, event]))
  const latestBySeatAndRound = new Map<string, VoteCommitment>()
  for (const claim of claims) {
    if (!claim.targetId || (!claim.commitment && claim.kind !== 'retract')) continue
    const event = byId.get(claim.eventId)!
    if (event.phase !== 'discussion') continue
    const key = `${event.round}:${claim.speakerId}`
    if (claim.kind === 'retract') {
      if (latestBySeatAndRound.get(key)?.targetId === claim.targetId) latestBySeatAndRound.delete(key)
    } else latestBySeatAndRound.set(key, { speakerId: claim.speakerId, targetId: claim.targetId, eventId: event.id, round: event.round })
  }
  const ballots = events.flatMap((event) => event.kind === 'system' && event.phase === 'vote' && !event.speakerId
    ? (event.revealedBallots ?? []).map((ballot) => ({ ...ballot, eventId: event.id, round: event.round })) : [])
  const voteChanges = ballots.flatMap((ballot): VoteChange[] => {
    const commitment = latestBySeatAndRound.get(`${ballot.round}:${ballot.voterId}`)
    return commitment && commitment.targetId !== ballot.targetId ? [{ commitment, ballot }] : []
  })
  return { commitments: [...latestBySeatAndRound.values()], ballots, voteChanges }
}

export function updateSeatMemory(observation: AgentObservation, previous?: SeatMemory, suggestions: SeatMemory['beliefs'] = []): SeatMemory {
  if (previous && (previous.gameId !== observation.gameId || previous.seatId !== observation.seatId)) {
    throw new Error('Private memory belongs to a different seat or game.')
  }
  const merged = new Map((previous?.events ?? []).map((event) => [event.id, event]))
  for (const event of observation.publicEvents) merged.set(event.id, structuredClone(event))
  const ordered = [...merged.values()].sort((a, b) => a.sequence - b.sequence)
  const recent = ordered.slice(-256)
  const olderBallots = ordered.slice(0, -256).filter((event) => event.revealedBallots).slice(-12)
  const events = [...olderBallots, ...recent]
  const allClaims = extractPublicClaims(observation, events)
  const claims: Claim[] = []
  // Retractions invalidate the same speaker's old accusations/results, not other speakers.
  for (const claim of allClaims) {
    if (claim.kind === 'retract') {
      for (let index = claims.length - 1; index >= 0; index -= 1) {
        if (claims[index].speakerId === claim.speakerId && claims[index].targetId === claim.targetId) claims.splice(index, 1)
      }
    }
    claims.push(claim)
  }
  const contradictions: SeatMemory['contradictions'] = []
  for (const player of observation.players) {
    const own = claims.filter((claim) => claim.speakerId === player.id)
    const roles = own.filter((claim) => claim.kind === 'role')
    if (new Set(roles.map((claim) => claim.role)).size > 1) contradictions.push({ speakerId: player.id, evidenceIds: roles.map((claim) => claim.eventId) })
    for (const target of observation.players) {
      const investigations = own.filter((claim) => claim.kind === 'investigate' && claim.targetId === target.id)
      if (new Set(investigations.map((claim) => claim.result)).size > 1) {
        contradictions.push({ speakerId: player.id, evidenceIds: investigations.map((claim) => claim.eventId) })
      }
    }
  }

  const certain = new Map<string, boolean>()
  for (const player of observation.players) if (player.revealedRole) certain.set(player.id, player.revealedRole === 'mafia')
  certain.set(observation.seatId, observation.ownKnowledge.role === 'mafia')
  for (const [id, result] of Object.entries(observation.ownKnowledge.investigations)) certain.set(id, result === 'mafia')
  if (observation.ownKnowledge.role === 'mafia') {
    for (const player of observation.players) certain.set(player.id, player.id === observation.seatId || observation.ownKnowledge.mafiaPartnerIds.includes(player.id))
  }
  const evidence = new Map<string, Set<string>>()
  const scores = new Map(observation.players.map((player) => [player.id, 0]))
  const add = (id: string, weight: number, eventIds: string[]) => {
    scores.set(id, (scores.get(id) ?? 0) + weight)
    const refs = evidence.get(id) ?? new Set<string>()
    eventIds.forEach((eventId) => refs.add(eventId))
    evidence.set(id, refs)
  }
  contradictions.forEach((contradiction) => add(contradiction.speakerId, 2, contradiction.evidenceIds))
  const dedupe = new Set<string>()
  for (const claim of claims) {
    if (!claim.targetId || claim.kind === 'retract' || claim.speakerId === observation.seatId) continue
    const signature = `${claim.speakerId}:${claim.targetId}:${claim.kind}:${claim.result ?? ''}`
    if (dedupe.has(signature)) continue
    dedupe.add(signature)
    const speakerKnown = certain.get(claim.speakerId)
    const credibility = speakerKnown === true ? 0.15 : speakerKnown === false ? 1 : 0.6
    const direction = claim.kind === 'support' || claim.result === 'not-mafia' ? -1 : 1
    add(claim.targetId, claim.strength * direction * credibility, [claim.eventId])
    if (certain.get(claim.targetId) === true && claim.kind === 'support') add(claim.speakerId, 0.65, [claim.eventId])
    if (certain.get(claim.targetId) === true && claim.kind === 'vote') add(claim.speakerId, -0.3, [claim.eventId])
    if (claim.kind === 'investigate' && certain.has(claim.targetId) && (claim.result === 'mafia') !== certain.get(claim.targetId)) {
      // This observer knows the claim is false; other seats do not share that knowledge.
      add(claim.speakerId, 2.5, [claim.eventId])
    }
  }
  const totalMafia = observation.players.length >= 12 ? MATCH_MAFIA_COUNT[12] : observation.players.length >= 6 ? MATCH_MAFIA_COUNT[6] : 1
  const knownMafia = [...certain].filter(([, mafia]) => mafia).map(([id]) => id)
  const unknown = observation.players.map((player) => player.id).filter((id) => !certain.has(id)).sort()
  const choices = combinations(unknown, totalMafia - knownMafia.length)
  let worlds = choices.map((ids) => {
    const mafiaIds = [...knownMafia, ...ids]
    const score = ids.reduce((sum, id) => sum + (scores.get(id) ?? 0), 0)
    return { mafiaIds, weight: Math.exp(Math.max(-30, Math.min(30, score))) }
  })
  // Inconsistent external observations must never erase hard private certainty.
  if (!worlds.length) worlds = [{ mafiaIds: knownMafia, weight: 1 }]
  const normalization = worlds.reduce((sum, world) => sum + world.weight, 0)
  worlds.forEach((world) => { world.weight /= normalization })
  const beliefs = observation.players.filter((player) => player.id !== observation.seatId).map((player) => ({
    targetId: player.id,
    mafiaProbability: certain.has(player.id)
      ? Number(certain.get(player.id))
      : worlds.reduce((sum, world) => sum + (world.mafiaIds.includes(player.id) ? world.weight : 0), 0),
    evidenceIds: [...(evidence.get(player.id) ?? [])],
  }))
  const memory: SeatMemory = { gameId: observation.gameId, seatId: observation.seatId, observationVersion: observation.observationVersion, events, claims, beliefs, contradictions, ...voteHistory(events, allClaims), worlds }
  const retained = new Map<string, SeatMemory['beliefs'][number]>()
  if (previous?.modelPosterior) {
    const eventsById = new Map(events.map((event) => [event.id, event]))
    const previousEvents = new Map(previous.events.map((event) => [event.id, event]))
    const activeClaimCounts = (claims: Claim[]) => {
      const counts = new Map<string, number>()
      for (const claim of claims) if (claim.kind !== 'retract') counts.set(claim.eventId, (counts.get(claim.eventId) ?? 0) + 1)
      return counts
    }
    const active = activeClaimCounts(claims), priorActive = activeClaimCounts(previous.claims)
    for (const belief of previous.modelPosterior.beliefs) {
      if (belief.evidenceIds.every((id) => {
        const event = eventsById.get(id), before = previousEvents.get(id)
        return event && before && event.text === before.text && event.interrupted === before.interrupted
          && (active.get(id) ?? 0) >= (priorActive.get(id) ?? 0)
      })) retained.set(belief.targetId, belief)
    }
  }
  for (const belief of suggestions) retained.set(belief.targetId, belief)
  if (retained.size) applyModelBeliefs(memory, [...retained.values()], observation.phaseId)
  return memory
}

/** Update whole role assignments, so model confidence cannot violate role counts. */
export function applyModelBeliefs(memory: SeatMemory, suggestions: SeatMemory['beliefs'], phaseId: string) {
  const influences = suggestions.flatMap((suggestion) => {
    const prior = memory.beliefs.find((belief) => belief.targetId === suggestion.targetId)
    if (!prior || prior.mafiaProbability <= 0 || prior.mafiaProbability >= 1 || !suggestion.evidenceIds.length) return []
    if (suggestion.evidenceIds.some((id) => !memory.events.some((event) => event.id === id && event.speakerId !== memory.seatId))) return []
    const bounded = Math.max(0.02, Math.min(0.98, suggestion.mafiaProbability))
    const priorOdds = Math.log(prior.mafiaProbability / (1 - prior.mafiaProbability))
    const change = Math.log(bounded / (1 - bounded)) - priorOdds
    return [{ ...suggestion, change: Math.max(-2, Math.min(2, change)) * 0.35 }]
  })
  if (!influences.length) return
  for (const world of memory.worlds) world.weight *= Math.exp(influences.reduce((sum, item) => sum + (world.mafiaIds.includes(item.targetId) ? item.change : 0), 0))
  const total = memory.worlds.reduce((sum, world) => sum + world.weight, 0)
  for (const world of memory.worlds) world.weight /= total
  memory.beliefs = memory.beliefs.map((belief) => belief.mafiaProbability === 0 || belief.mafiaProbability === 1 ? belief : ({
    ...belief,
    mafiaProbability: memory.worlds.reduce((sum, world) => sum + (world.mafiaIds.includes(belief.targetId) ? world.weight : 0), 0),
    evidenceIds: [...new Set([...belief.evidenceIds, ...(influences.find((item) => item.targetId === belief.targetId)?.evidenceIds ?? [])])],
  }))
  memory.modelPosterior = { phaseId, observationVersion: memory.observationVersion, beliefs: influences.map(({ targetId, mafiaProbability, evidenceIds }) => ({ targetId, mafiaProbability, evidenceIds: [...evidenceIds] })) }
}

export function entropy(probability: number) {
  return probability <= 0 || probability >= 1 ? 0 : -probability * Math.log2(probability) - (1 - probability) * Math.log2(1 - probability)
}
