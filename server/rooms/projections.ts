import { legalMatchTargets, voteCallQuorum, type MatchEvent } from '../../src/domain/multiplayerEngine.js'
import { ALL_PERSONAS, assignSeededAgentNames, seedFromText } from '../../src/domain/roster.js'
import type { AgentObservation, PublicEvent, PublicSeat, RoomSnapshot, VoiceChannel } from '../../src/shared/rooms.js'
import type { RoomMember, StoredRoom } from './model.js'

export function isPresent(member: RoomMember, now: number) { return !member.leftAt && !member.disconnectedAt && now - member.lastSeenAt < 25_000 }
export function eventView(event: MatchEvent): PublicEvent {
  return {
    id: event.id, sequence: event.sequence, round: event.round, phase: event.phase,
    speakerId: event.speakerId, speaker: event.speaker, text: event.text, kind: event.kind,
    createdAt: event.createdAt, ...(event.interrupted ? { interrupted: true } : {}),
    ...(event.audience === 'public' && event.phase === 'vote' && event.kind === 'system' && event.revealedBallots
      ? { revealedBallots: event.revealedBallots.map((ballot) => ({ ...ballot })) } : {}),
  }
}
export function publicSeats(room: StoredRoom, now: number): PublicSeat[] {
  if (room.game) return room.game.players.map(player => {
    const member = room.members.find(item => item.id === player.id)
    return {
      id: player.id, name: player.name, avatarId: player.avatarId, color: player.color,
      isHuman: player.isHuman, alive: player.alive, connected: member ? isPresent(member, now) : true,
      ready: true, controller: player.isHuman ? member?.proxy ? 'proxy' : 'human' : 'agent',
      ...(room.game!.revealedIds.includes(player.id) ? { revealedRole: player.role } : {}),
    }
  })
  const humans: PublicSeat[] = room.members.filter(member => !member.leftAt).map(member => ({
    id: member.id, name: member.name, avatarId: member.avatarId, color: '#f1e5ce', isHuman: true,
    alive: true, connected: isPresent(member, now), ready: member.ready, controller: 'human',
  }))
  const agentPersonas = assignSeededAgentNames(
    ALL_PERSONAS.slice(0, room.playerCount - humans.length),
    room.agentNameSeed ?? seedFromText(room.id),
    humans.map(human => human.name),
  )
  return [...humans, ...agentPersonas.map(persona => ({
    // Public appearance seed is fixed before dealing roles and survives match creation.
    id: `agent-${persona.id}`, name: persona.name, avatarId: `bot_${room.id.replaceAll('-', '').slice(0, 32)}_${persona.id.slice(0, 26)}`, color: persona.color,
    isHuman: false, alive: true, connected: true, ready: true, controller: 'agent' as const,
  }))]
}
/** Deliberate field allowlists prevent private state entering the wire object. */
export function projectRoom(room: StoredRoom, viewerId: string, now: number, voiceAvailable = false): RoomSnapshot {
  const member = room.members.find(item => item.id === viewerId)
  if (!member) throw new Error('A room projection requires a member.')
  const game = room.game
  const player = game?.players.find(item => item.id === viewerId)
  const phase = game?.phase ?? 'lobby'
  const humanControl = !member.proxy && !member.leftAt && !room.suspendedAt
  const canSpeak = !!player?.alive && phase === 'discussion' && humanControl
  const canVote = !!player?.alive && phase === 'vote' && humanControl && !(viewerId in game!.ballots)
  const canNight = !!player?.alive && player.role !== 'villager' && phase === 'night' && humanControl && !(viewerId in game!.nightActions)
  const isMafia = player?.role === 'mafia'
  const members = room.members.filter(item => !item.leftAt)
  const isHost = viewerId === room.hostId
  const publicEvents = game?.events.filter(event => event.audience === 'public') ?? []
  const mafiaMessages = isMafia && player.alive ? game!.events.filter(event => Array.isArray(event.audience) && event.audience.includes(viewerId) && event.kind === 'speech') : []
  return {
    room: {
      id: room.id, code: room.code, gameId: game?.id ?? null, revision: room.revision,
      phaseId: game?.phaseId ?? `${room.id}:lobby`, phase, round: game?.round ?? 0,
      playerCount: room.playerCount, seats: publicSeats(room, now), hostId: room.hostId,
      deadline: room.suspendedAt ? null : game?.deadline ?? null, serverTime: now,
      transcript: publicEvents.map(eventView), floor: { ...room.floor }, humanSpeakingIds: [...room.humanSpeakingIds],
      humanCaptions: phase === 'discussion' && !room.suspendedAt ? Object.entries(room.humanCaptions ?? {}).map(([seatId, text]) => ({ seatId, text })) : [],
      votes: game?.revealedVotes.map(vote => ({ ...vote })) ?? [],
      voteSubmissionCount: phase === 'vote' ? Object.keys(game!.ballots).length : 0,
      ...(phase === 'discussion' && game && game.round >= 1
        ? {
            voteCallIds: [...(game.voteCalls ?? [])],
            voteCallQuorum: voteCallQuorum(game.players.filter(p => p.alive).length),
          }
        : {}),
      ...(game?.winner ? { winner: game.winner } : {}), suspended: !!room.suspendedAt,
      voice: { enabled: room.voiceEnabled && room.budget.mode === 'enhanced', available: voiceAvailable },
      budget: { ...(phase === 'night' ? room.publicBudget ?? room.budget : room.budget), mode: room.budget.mode, ...(room.budget.reason ? { reason: room.budget.reason } : {}) },
    },
    self: {
      seatId: viewerId, ...(player ? { role: player.role } : {}),
      teammates: isMafia ? game!.players.filter(item => item.role === 'mafia' && item.id !== viewerId).map(item => ({ id: item.id, name: item.name })) : [],
      investigations: player ? Object.entries(player.knowledge).map(([targetId, result]) => ({ targetId, result })) : [],
      ...(player?.role === 'doctor' && player.lastProtectedId ? { lastProtectedId: player.lastProtectedId } : {}),
      ...(phase === 'night' && game?.nightActions[viewerId] ? { nightTargetId: game.nightActions[viewerId]! } : {}),
      ...(game?.privateNotices[viewerId] ? { privateNotice: game.privateNotices[viewerId] } : {}),
      legalTargetIds: canVote ? legalMatchTargets(game!, viewerId, 'vote') : canNight ? legalMatchTargets(game!, viewerId, 'night') : [],
      submitted: phase === 'vote' ? viewerId in game!.ballots : phase === 'night' ? viewerId in game!.nightActions : false,
      roleAcknowledged: !!game?.acknowledged.includes(viewerId), mafiaMessages: mafiaMessages.slice(-60).map(eventView),
      ...(isMafia && player?.alive && phase === 'night' && !room.suspendedAt ? {
        mafiaFloor: room.mafiaFloor ? { ...room.mafiaFloor } : { status: 'idle' as const },
        mafiaSpeakingIds: [...(room.mafiaHumanSpeakingIds ?? [])],
        mafiaCaptions: Object.entries(room.mafiaHumanCaptions ?? {}).map(([seatId, text]) => ({ seatId, text })),
      } : {}),
      capabilities: {
        ready: phase === 'lobby' && !member.leftAt,
        start: phase === 'lobby' && isHost && members.length > 0 && members.every(item => item.ready && isPresent(item, now)),
        acknowledge: phase === 'role-reveal' && !game!.acknowledged.includes(viewerId),
        speak: canSpeak, vote: canVote, night: canNight,
        mafiaChat: !!isMafia && !!player?.alive && phase === 'night' && humanControl,
        rematch: phase === 'game-over' && isHost,
      },
    },
  }
}
export function projectAgentObservation(room: StoredRoom, seatId: string, now: number, options?: { channel?: VoiceChannel }): AgentObservation {
  const game = room.game
  const actor = game?.players.find(player => player.id === seatId)
  if (!game || !actor) throw new Error('Agent observation requires an active seat.')
  const privateEvents = actor.role === 'mafia' && actor.alive ? game.events.filter(event => Array.isArray(event.audience) && event.audience.includes(seatId)) : []
  const privateVersion = privateEvents.length + Object.keys(actor.knowledge).length
  const observationVersion = game.publicSequence * 100_000 + privateVersion
  const publicEvents = game.events.filter(event => event.audience === 'public')
  const recent = publicEvents.slice(-100)
  const oldestRecentSequence = recent[0]?.sequence ?? 0
  const olderBallots = publicEvents.filter(event => event.sequence < oldestRecentSequence && event.revealedBallots).slice(-12)
  const mafiaSpeech = options?.channel === 'mafia' && actor.alive && actor.role === 'mafia' && game.phase === 'night'
  const legalActions: AgentObservation['legalActions'] = [{ type: 'pass', targetIds: [] }]
  if (mafiaSpeech) legalActions.unshift({ type: 'speak', targetIds: [] })
  else {
    if (actor.alive && game.phase === 'discussion') legalActions.unshift({ type: 'speak', targetIds: [] })
    if (actor.alive && game.phase === 'vote' && !(seatId in game.ballots)) legalActions.unshift({ type: 'vote', targetIds: legalMatchTargets(game, seatId, 'vote') })
    if (actor.alive && game.phase === 'night' && actor.role !== 'villager' && !(seatId in game.nightActions)) legalActions.unshift({ type: 'night', targetIds: legalMatchTargets(game, seatId, 'night') })
  }
  return {
    roomId: room.id, gameId: game.id, phaseId: game.phaseId, decisionWindowId: mafiaSpeech ? `${game.phaseId}:${seatId}:mafia-speech` : `${game.phaseId}:${seatId}`,
    observationVersion, seatId, round: game.round, phase: game.phase, deadline: game.deadline,
    players: publicSeats(room, now), publicEvents: [...olderBallots, ...recent].map(eventView),
    ownKnowledge: {
      role: actor.role, investigations: { ...actor.knowledge },
      mafiaPartnerIds: actor.role === 'mafia' ? game.players.filter(player => player.role === 'mafia' && player.id !== seatId).map(player => player.id) : [],
      ...(actor.lastProtectedId ? { lastProtectedId: actor.lastProtectedId } : {}), mafiaMessages: privateEvents.slice(-60).map(eventView),
    }, legalActions, ...(actor.personality ? { personality: structuredClone(actor.personality) } : {}),
  }
}
