import type { AgentObservation, PublicEvent } from '../../src/shared/rooms.js'
import type { Role } from '../../src/domain/types.js'

export interface Claim {
  eventId: string
  speakerId: string
  targetId?: string
  kind: 'accuse' | 'support' | 'role' | 'investigate' | 'retract' | 'vote'
  role?: Role
  result?: 'mafia' | 'not-mafia'
  strength: number
}

export interface SeatMemory {
  gameId: string
  seatId: string
  observationVersion: number
  events: PublicEvent[]
  claims: Claim[]
  beliefs: { targetId: string; mafiaProbability: number; evidenceIds: string[] }[]
  contradictions: { speakerId: string; evidenceIds: string[] }[]
  commitments: { speakerId: string; targetId: string; eventId: string }[]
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
    const role = text.match(/\bI(?: am| was|'m|’m) (?:the |a )?(mafia|sheriff|doctor|villager)\b/i)?.[1]?.toLowerCase() as Role | undefined
    if (role) claims.push({ eventId: event.id, speakerId: event.speakerId, kind: 'role', role, strength: 0 })
    const clauses = text.match(/[^.!?;\n]+[.!?;\n]?/g) ?? []
    for (const target of observation.players) {
      if (target.id === event.speakerId) continue
      for (const clause of clauses) {
        if (!mentions(clause, target.name) || clause.trim().endsWith('?')) continue
        // A report about someone else's words is not an assertion by this speaker.
        if (/\b(?:said|says|asked|quoted|claims that|heard that)\b/i.test(clause)) continue
        if (/\b(?:retract|withdraw|take back|changed my mind|no longer suspect)\b/i.test(clause)) {
          claims.push({ eventId: event.id, speakerId: event.speakerId, targetId: target.id, kind: 'retract', strength: 0 })
          continue
        }
        const clear = /\b(?:not mafia|isn't mafia|is not mafia|innocent|confirmed town|not suspicious|don't suspect|do not suspect)\b/i.test(clause)
        if (/\bI (?:investigated|checked|inspected)\b/i.test(clause) && /\b(?:mafia|town|innocent|clear)\b/i.test(clause)) {
          claims.push({ eventId: event.id, speakerId: event.speakerId, targetId: target.id, kind: 'investigate', result: clear || /\b(?:town|clear)\b/i.test(clause) ? 'not-mafia' : 'mafia', strength: 1.1 })
          continue
        }
        if (/\bI (?:will |am going to )?vote(?:d)?(?: for)?\b/i.test(clause)) {
          claims.push({ eventId: event.id, speakerId: event.speakerId, targetId: target.id, kind: 'vote', strength: 0.15 })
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
export function updateSeatMemory(observation: AgentObservation, previous?: SeatMemory): SeatMemory {
  if (previous && (previous.gameId !== observation.gameId || previous.seatId !== observation.seatId)) {
    throw new Error('Private memory belongs to a different seat or game.')
  }
  const merged = new Map((previous?.events ?? []).map((event) => [event.id, event]))
  for (const event of observation.publicEvents) merged.set(event.id, structuredClone(event))
  const events = [...merged.values()].sort((a, b) => a.sequence - b.sequence).slice(-256)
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
    if (!claim.targetId || claim.kind === 'retract') continue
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
  const totalMafia = observation.players.length >= 12 ? 3 : observation.players.length >= 6 ? 2 : 1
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
  const commitments = claims.filter((claim) => claim.kind === 'vote' && claim.targetId).map((claim) => ({ speakerId: claim.speakerId, targetId: claim.targetId!, eventId: claim.eventId }))
  const memory: SeatMemory = { gameId: observation.gameId, seatId: observation.seatId, observationVersion: observation.observationVersion, events, claims, beliefs, contradictions, commitments, worlds }
  if (previous?.modelPosterior?.phaseId === observation.phaseId && previous.modelPosterior.observationVersion === observation.observationVersion) {
    applyModelBeliefs(memory, previous.modelPosterior.beliefs, observation.phaseId)
  }
  return memory
}

/** Update whole role assignments, so model confidence cannot violate role counts. */
export function applyModelBeliefs(memory: SeatMemory, suggestions: SeatMemory['beliefs'], phaseId: string) {
  const influences = suggestions.flatMap((suggestion) => {
    const prior = memory.beliefs.find((belief) => belief.targetId === suggestion.targetId)
    if (!prior || prior.mafiaProbability <= 0 || prior.mafiaProbability >= 1 || !suggestion.evidenceIds.length) return []
    if (suggestion.evidenceIds.some((id) => !memory.events.some((event) => event.id === id))) return []
    const bounded = Math.max(0.02, Math.min(0.98, suggestion.mafiaProbability))
    const priorOdds = Math.log(prior.mafiaProbability / (1 - prior.mafiaProbability))
    const change = Math.log(bounded / (1 - bounded)) - priorOdds
    return [{ ...suggestion, change: Math.max(-2, Math.min(2, change)) * 0.35 }]
  })
  if (!influences.length) return
  for (const world of memory.worlds) world.weight *= Math.exp(influences.reduce((sum, item) => sum + (world.mafiaIds.includes(item.targetId) ? item.change : 0), 0))
  const total = memory.worlds.reduce((sum, world) => sum + world.weight, 0)
  for (const world of memory.worlds) world.weight /= total
  memory.beliefs = memory.beliefs.map((belief) => ({
    ...belief,
    mafiaProbability: memory.worlds.reduce((sum, world) => sum + (world.mafiaIds.includes(belief.targetId) ? world.weight : 0), 0),
    evidenceIds: [...new Set([...belief.evidenceIds, ...(influences.find((item) => item.targetId === belief.targetId)?.evidenceIds ?? [])])],
  }))
  memory.modelPosterior = { phaseId, observationVersion: memory.observationVersion, beliefs: structuredClone(suggestions) }
}

export function entropy(probability: number) {
  return probability <= 0 || probability >= 1 ? 0 : -probability * Math.log2(probability) - (1 - probability) * Math.log2(1 - probability)
}
