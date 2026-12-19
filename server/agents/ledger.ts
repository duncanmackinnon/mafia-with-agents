/**
 * Segment 1 of agent memory: deterministic Fact Ledger built solely from
 * authoritative moderator events and public seat state.
 * Never depends on an LLM; always 100% consistent with the rules engine (M1).
 */
import type { AgentObservation, PublicEvent } from '../../src/shared/rooms.js'
import type { GamePhase, Role } from '../../src/domain/types.js'
import { MATCH_MAFIA_COUNT } from '../../src/domain/multiplayerEngine.js'

export interface DeadPlayerRecord {
  id: string
  name: string
  round: number
  cause: 'night-kill' | 'vote-elimination' | 'unknown'
  revealedRole?: Role
  eventId?: string
}

export interface NightOutcomeRecord {
  round: number
  killedId: string | null
  killedName: string | null
  revealedRole?: Role
  eventId: string
}

export interface RoundBallotRecord {
  round: number
  eventId: string
  eliminatedId: string | null
  eliminatedName: string | null
  outcome: 'eliminated' | 'tie-no-elimination' | 'all-abstained'
  ballots: { voterId: string; voterName: string; targetId: string | null; targetName: string | null }[]
}

export interface FlipVoterLink {
  victimId: string
  victimName: string
  revealedRole: Role
  deathRound: number
  deathCause: 'night-kill' | 'vote-elimination' | 'unknown'
  deathEventId?: string
  votedForVictim: {
    round: number
    voterId: string
    voterName: string
    alive: boolean
    ballotEventId: string
  }[]
}

export interface FactLedger {
  round: number
  phase: GamePhase
  living: { id: string; name: string; isHuman: boolean }[]
  dead: DeadPlayerRecord[]
  nightOutcomes: NightOutcomeRecord[]
  ballotsByRound: RoundBallotRecord[]
  flipVoterLinks: FlipVoterLink[]
  counts: {
    totalSeats: number
    livingCount: number
    remainingMafia: number
    livingTown: number
    mistakesTownCanAfford: number
    isLylo: boolean
    isMylo: boolean
  }
  rules: {
    abstainAllowed: boolean
    noInfoDayOne: boolean
    abstainRecommendedIfNoInfo: boolean
  }
}

const NIGHT_DEATH_RE = /^(.+?) did not survive the night\. Their role was (mafia|sheriff|doctor|villager)\.$/i
const VOTE_ELIM_RE = /^(.+?) is eliminated and revealed as (mafia|sheriff|doctor|villager)\.$/i
const NO_KILL_DAWN_RE = /^Dawn arrives\. Nobody died last night\.$/i

export function buildFactLedger(
  observation: AgentObservation,
  events: readonly PublicEvent[] = observation.publicEvents,
): FactLedger {
  const playerById = new Map(observation.players.map((player) => [player.id, player]))
  const playerByName = new Map(observation.players.map((player) => [player.name.toLowerCase(), player]))
  const nameOf = (id: string | null) => (id ? playerById.get(id)?.name ?? id : null)

  const deadById = new Map<string, DeadPlayerRecord>()
  const nightOutcomesByRound = new Map<number, NightOutcomeRecord>()
  const ballotsByRound: RoundBallotRecord[] = []
  const eliminatedByRound = new Map<number, { id: string; name: string }>()

  const ordered = [...events].sort((a, b) => a.sequence - b.sequence)
  for (const event of ordered) {
    if (event.kind !== 'system' || event.speakerId) continue

    const nightDeath = event.text.trim().match(NIGHT_DEATH_RE)
    if (nightDeath) {
      const player = playerByName.get(nightDeath[1].trim().toLowerCase())
      const role = nightDeath[2].toLowerCase() as Role
      if (player) {
        deadById.set(player.id, {
          id: player.id,
          name: player.name,
          round: event.round,
          cause: 'night-kill',
          revealedRole: role,
          eventId: event.id,
        })
        nightOutcomesByRound.set(event.round, {
          round: event.round,
          killedId: player.id,
          killedName: player.name,
          revealedRole: role,
          eventId: event.id,
        })
      }
      continue
    }

    if (NO_KILL_DAWN_RE.test(event.text.trim())) {
      if (!nightOutcomesByRound.has(event.round)) {
        nightOutcomesByRound.set(event.round, {
          round: event.round,
          killedId: null,
          killedName: null,
          eventId: event.id,
        })
      }
      continue
    }

    const voteElim = event.text.trim().match(VOTE_ELIM_RE)
    if (voteElim) {
      const player = playerByName.get(voteElim[1].trim().toLowerCase())
      const role = voteElim[2].toLowerCase() as Role
      if (player) {
        deadById.set(player.id, {
          id: player.id,
          name: player.name,
          round: event.round,
          cause: 'vote-elimination',
          revealedRole: role,
          eventId: event.id,
        })
        eliminatedByRound.set(event.round, { id: player.id, name: player.name })
      }
      continue
    }

    if (event.phase === 'vote' && event.revealedBallots) {
      ballotsByRound.push({
        round: event.round,
        eventId: event.id,
        eliminatedId: null,
        eliminatedName: null,
        outcome: event.revealedBallots.every((b) => !b.targetId) ? 'all-abstained' : 'tie-no-elimination',
        ballots: event.revealedBallots.map((b) => ({
          voterId: b.voterId,
          voterName: nameOf(b.voterId) ?? b.voterId,
          targetId: b.targetId,
          targetName: nameOf(b.targetId),
        })),
      })
    }
  }

  // Attach elimination outcome to each round's ballot record.
  for (const record of ballotsByRound) {
    const elim = eliminatedByRound.get(record.round)
    if (elim) {
      record.eliminatedId = elim.id
      record.eliminatedName = elim.name
      record.outcome = 'eliminated'
    }
  }

  // Ensure every dead player in observation.players is represented even if their death event aged out.
  for (const player of observation.players) {
    if (!player.alive && !deadById.has(player.id)) {
      deadById.set(player.id, {
        id: player.id,
        name: player.name,
        round: Math.max(0, observation.round - 1),
        cause: 'unknown',
        ...(player.revealedRole ? { revealedRole: player.revealedRole } : {}),
      })
    }
  }

  const living = observation.players
    .filter((player) => player.alive)
    .map((player) => ({ id: player.id, name: player.name, isHuman: player.isHuman }))
  const dead = [...deadById.values()].sort((a, b) => a.round - b.round || a.name.localeCompare(b.name))
  const nightOutcomes = [...nightOutcomesByRound.values()].sort((a, b) => a.round - b.round)

  // Deterministic joins connecting every revealed flip back to prior ballots cast on that player.
  const flipVoterLinks: FlipVoterLink[] = dead
    .filter((victim): victim is DeadPlayerRecord & { revealedRole: Role } => Boolean(victim.revealedRole))
    .map((victim) => {
      const votedForVictim: FlipVoterLink['votedForVictim'] = []
      for (const roundRecord of ballotsByRound) {
        for (const ballot of roundRecord.ballots) {
          if (ballot.targetId === victim.id) {
            votedForVictim.push({
              round: roundRecord.round,
              voterId: ballot.voterId,
              voterName: ballot.voterName,
              alive: playerById.get(ballot.voterId)?.alive ?? false,
              ballotEventId: roundRecord.eventId,
            })
          }
        }
      }
      return {
        victimId: victim.id,
        victimName: victim.name,
        revealedRole: victim.revealedRole,
        deathRound: victim.round,
        deathCause: victim.cause,
        ...(victim.eventId ? { deathEventId: victim.eventId } : {}),
        votedForVictim,
      }
    })

  const totalSeats = observation.players.length
  const initialMafia = totalSeats >= 12 ? MATCH_MAFIA_COUNT[12] : totalSeats >= 6 ? MATCH_MAFIA_COUNT[6] : 1
  const deadMafia = observation.players.filter((player) => !player.alive && player.revealedRole === 'mafia').length
  const remainingMafia = Math.max(0, initialMafia - deadMafia)
  const livingCount = living.length
  const livingTown = Math.max(0, livingCount - remainingMafia)
  const isLylo = remainingMafia > 0 && livingTown - remainingMafia <= 1
  const isMylo = !isLylo && remainingMafia > 0 && livingTown - remainingMafia === 2
  const mistakesTownCanAfford = remainingMafia === 0
    ? livingTown
    : Math.max(0, Math.floor((livingTown - remainingMafia - 1) / 2))

  const night1NoKill = nightOutcomes.some((outcome) => outcome.round === 1 && outcome.killedId === null)
  const noInfoDayOne = observation.round === 1 && dead.length === 0 && (night1NoKill || livingCount === totalSeats)
  const abstainAllowed = observation.phase === 'discussion'
    || observation.phase === 'vote'
    || observation.legalActions.some((action) => action.type === 'pass')
  // Proven in scratch/day1-math.ts: even-parity no-kill Day 1 abstaining beats blind elimination across all Doctor+Sheriff regimes.
  const abstainRecommendedIfNoInfo = noInfoDayOne && livingCount % 2 === 0 && !isLylo

  return {
    round: observation.round,
    phase: observation.phase,
    living,
    dead,
    nightOutcomes,
    ballotsByRound,
    flipVoterLinks,
    counts: {
      totalSeats,
      livingCount,
      remainingMafia,
      livingTown,
      mistakesTownCanAfford,
      isLylo,
      isMylo,
    },
    rules: {
      abstainAllowed,
      noInfoDayOne,
      abstainRecommendedIfNoInfo,
    },
  }
}
