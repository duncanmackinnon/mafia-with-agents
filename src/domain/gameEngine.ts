import { assignSeededAgentNames, DEFAULT_PERSONAS } from './roster'
import { HUMAN_PERSONALITY, rotatePersonaProfiles } from './personalities'
import { agentTemperature } from './agentRouting'
import type {
  GameConfig,
  GamePhase,
  GameState,
  Player,
  Role,
  TranscriptItem,
  VoteRecord,
  Winner,
} from './types'

let eventCounter = 0

function eventId(prefix = 'event') {
  eventCounter += 1
  return `${prefix}-${Date.now()}-${eventCounter}`
}

function seeded(seed: number) {
  let value = seed % 2147483647
  if (value <= 0) value += 2147483646
  return () => {
    value = (value * 16807) % 2147483647
    return (value - 1) / 2147483646
  }
}

function hashText(value: string) {
  return value.split('').reduce((hash, character, index) => hash + character.charCodeAt(0) * (index + 11), 0)
}

function deterministicNoise(salt: number, value: string) {
  let mixed = (salt ^ Math.imul(hashText(value), 0x45d9f3b)) >>> 0
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b) >>> 0
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b) >>> 0
  mixed ^= mixed >>> 16
  return (mixed >>> 0) / 4294967295
}

function shuffled<T>(items: T[], seed: number) {
  const result = [...items]
  const random = seeded(seed)
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1))
    ;[result[index], result[target]] = [result[target], result[index]]
  }
  return result
}

function roleDeck(playerCount: number): Role[] {
  const mafiaCount = playerCount >= 12 ? 3 : playerCount >= 6 ? 2 : 1
  const roles: Role[] = [
    ...Array.from({ length: mafiaCount }, () => 'mafia' as const),
    'sheriff',
    'doctor',
  ]
  while (roles.length < playerCount) roles.push('villager')
  return roles.slice(0, playerCount)
}

function makeTranscript(
  round: number,
  phase: GamePhase,
  speaker: string,
  text: string,
  kind: TranscriptItem['kind'] = 'system',
  speakerId?: string,
): TranscriptItem {
  return { id: eventId('line'), round, phase, speaker, text, kind, speakerId }
}

export function createGame(config: GameConfig): GameState {
  const seed = config.seed ?? Math.floor(Math.random() * 999_999) + 1
  const basePersonas = config.personas.length ? config.personas : DEFAULT_PERSONAS
  const personas = rotatePersonaProfiles(assignSeededAgentNames(basePersonas, seed), seed)
  const userPersona = {
    id: 'you',
    name: config.userName.trim() || 'You',
    monogram: (config.userName.trim() || 'You')
      .split(/\s+/)
      .map((part) => part[0])
      .join('')
      .slice(0, 2)
      .toUpperCase(),
    title: 'At the Table',
    color: '#f1e5ce',
    bio: 'Your reads. Your alibi. Your vote.',
    temperament: 'Human-controlled',
    negotiationStyle: 'Human-controlled',
    signature: 'Human-controlled',
    personality: HUMAN_PERSONALITY,
    voice: {
      voiceId: '',
      voiceName: 'Your microphone',
      browserHint: 'human',
    },
  }

  const cast = [userPersona, ...personas]
  const roles = shuffled(roleDeck(cast.length), seed)
  const seededPlayers: Player[] = cast.map((persona, index) => ({
    ...persona,
    agentRuntime: {
      temperature: index === 0 ? 0.5 : agentTemperature(persona.personality),
    },
    isHuman: index === 0,
    alive: true,
    role: roles[index],
    suspicion: Object.fromEntries(
      cast
        .filter((candidate) => candidate.id !== persona.id)
        .map((candidate) => {
          const instinct = deterministicNoise(seed + hashText(persona.id), candidate.id)
          const trustOffset = (50 - persona.personality.traits.socialTrust) * 0.12
          const variance = 18 + persona.personality.traits.volatility * 0.12
          return [candidate.id, Math.round(41 + trustOffset + instinct * variance)]
        }),
    ),
    knowledge: {},
  }))
  const players = seededPlayers.map((player) => {
    if (player.role !== 'mafia') return player
    const suspicion = { ...player.suspicion }
    seededPlayers.forEach((candidate) => {
      if (candidate.role === 'mafia' && candidate.id !== player.id) suspicion[candidate.id] = 0
    })
    return { ...player, suspicion }
  })

  return {
    id: `game-${seed}`,
    seed,
    round: 0,
    phase: 'role-reveal',
    players,
    userId: 'you',
    transcript: [],
    revealedIds: [],
    dawnProtected: false,
    votes: [],
  }
}

export function appendTranscript(
  state: GameState,
  speaker: string,
  text: string,
  kind: TranscriptItem['kind'] = 'speech',
  speakerId?: string,
) {
  const next = {
    ...state,
    transcript: [...state.transcript, makeTranscript(state.round, state.phase, speaker, text, kind, speakerId)],
  }
  return kind === 'speech' ? updateBeliefsFromPublicSpeech(next, text, speakerId) : next
}

export function setPhase(state: GameState, phase: GamePhase, systemText?: string): GameState {
  const next = { ...state, phase, activeSpeakerId: undefined }
  return systemText ? appendTranscript(next, 'Moderator', systemText, 'system') : next
}

function alivePlayers(state: GameState) {
  return state.players.filter((player) => player.alive)
}

const ACCUSATION_WORDS = /\b(mafia|suspect|suspicious|vote|voting|lying|liar|dishonest|evasive|evading|contradiction|concern|pressure|case against|do not trust|don't trust)\b/i
const SUPPORT_WORDS = /\b(trust|trusted|safe|innocent|believe|believable|defend|defending|town|not mafia|clear)\b/i
const UNCERTAINTY_WORDS = /\b(maybe|perhaps|possibly|tentative|lean|unsure|uncertain|could be)\b/i
const EXPLICIT_DISTRUST = /\b(do not trust|don't trust|cannot trust|can't trust|do not believe|don't believe)\b/i
const EXPLICIT_CLEAR = /\b(not mafia|isn't mafia|is not mafia|not suspicious|do not suspect|don't suspect)\b/i

function targetAliases(player: Player) {
  return [player.name, player.name.split(/\s+/)[0]]
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
}

function textMentionsPlayer(text: string, player: Player) {
  const normalized = text.toLowerCase()
  return targetAliases(player).some((alias) => normalized.includes(alias))
}

function speechSignalForTarget(text: string, target: Player) {
  const clauses = text
    .split(/[.!?;\n]+|\bbut\b|\bhowever\b|\bwhile\b/i)
    .map((clause) => clause.trim())
    .filter(Boolean)
  let signal = 0
  clauses.forEach((clause) => {
    if (!textMentionsPlayer(clause, target)) return
    const uncertain = UNCERTAINTY_WORDS.test(clause) ? 0.6 : 1
    if (EXPLICIT_CLEAR.test(clause)) {
      signal -= 12 * uncertain
    } else if (EXPLICIT_DISTRUST.test(clause)) {
      signal += 12 * uncertain
    } else {
      if (ACCUSATION_WORDS.test(clause)) signal += 11 * uncertain
      if (SUPPORT_WORDS.test(clause)) signal -= 9 * uncertain
    }
  })
  return Math.max(-18, Math.min(18, signal))
}

function updateBeliefsFromPublicSpeech(state: GameState, text: string, speakerId?: string): GameState {
  const speaker = speakerId ? state.players.find((player) => player.id === speakerId) : undefined
  return {
    ...state,
    players: state.players.map((listener) => {
      if (listener.isHuman || !listener.alive) return listener
      const suspicion = { ...listener.suspicion }
      let changed = false

      state.players.forEach((target) => {
        if (target.id === listener.id || !target.alive) return
        if (listener.role === 'mafia' && target.role === 'mafia') {
          if (suspicion[target.id] !== 0) {
            suspicion[target.id] = 0
            changed = true
          }
          return
        }
        const confirmed = listener.knowledge[target.id]
        if (confirmed) {
          const authoritative = confirmed === 'mafia' ? 100 : 0
          if (suspicion[target.id] !== authoritative) {
            suspicion[target.id] = authoritative
            changed = true
          }
          return
        }

        const signal = speechSignalForTarget(text, target)
        if (!signal) return
        const traits = listener.personality.traits
        const responsiveness = Math.max(
          0.35,
          Math.min(
            1.45,
            0.42 + traits.socialTrust * 0.006 + traits.volatility * 0.005 - traits.independence * 0.003,
          ),
        )
        const speakerCredibility = !speaker || speaker.id === listener.id
          ? 1
          : Math.max(0.25, Math.min(0.9, (100 - (listener.suspicion[speaker.id] ?? 50)) / 100))
        const delta = Math.round(signal * responsiveness * speakerCredibility)
        if (!delta) return
        suspicion[target.id] = Math.max(0, Math.min(100, (suspicion[target.id] ?? 50) + delta))
        changed = true
      })

      return changed ? { ...listener, suspicion } : listener
    }),
  }
}

function otherAlive(state: GameState, player: Player, includeMafia = true) {
  return alivePlayers(state).filter(
    (candidate) => candidate.id !== player.id && (includeMafia || candidate.role !== 'mafia'),
  )
}

type TargetPurpose = 'discussion' | 'vote' | 'mafia-night' | 'doctor-night' | 'sheriff-night'

function publicPressure(state: GameState, target: Player) {
  const firstName = target.name.split(' ')[0].toLowerCase()
  return state.transcript.slice(-16).reduce((pressure, item) => {
    if (item.kind !== 'speech' || item.speakerId === target.id) return pressure
    const text = item.text.toLowerCase()
    if (!text.includes(firstName)) return pressure
    if (/\b(suspect|suspicious|mafia|vote|lying|liar|concern|pressure|case)\b/.test(text)) return pressure + 2
    if (/\b(trust|safe|innocent|believe|defend)\b/.test(text)) return pressure - 1
    return pressure + 0.5
  }, 0)
}

function playerInfluence(player: Player) {
  if (player.isHuman) return 55
  const traits = player.personality.traits
  return traits.assertiveness * 0.42 + traits.evidenceFocus * 0.33 + traits.influenceSeeking * 0.25
}

function scoreTarget(
  state: GameState,
  player: Player,
  target: Player,
  salt: number,
  purpose: TargetPurpose,
) {
  const traits = player.personality.traits
  const confirmed = player.knowledge[target.id]
  if ((purpose === 'discussion' || purpose === 'vote') && confirmed === 'mafia') return 10_000
  if ((purpose === 'discussion' || purpose === 'vote') && confirmed === 'not-mafia') return -10_000
  const suspicion = player.suspicion[target.id] ?? 42
  const noise = deterministicNoise(salt + hashText(player.id), target.id) - 0.5
  const instinctSpread = 3 + traits.riskTolerance * 0.09 + traits.volatility * 0.04
  const influence = playerInfluence(target)
  const pressure = publicPressure(state, target)
  const publicCommitment = state.transcript
    .filter((item) => item.kind === 'speech' && item.speakerId === player.id)
    .slice(-3)
    .reduce((total, item) => total + speechSignalForTarget(item.text, target), 0)

  if (purpose === 'mafia-night') {
    const threatValue = influence * (0.65 + traits.influenceSeeking / 180)
    const socialCover = (60 - pressure * 3) * (traits.riskTolerance / 250)
    return threatValue + socialCover + noise * instinctSpread
  }

  if (purpose === 'doctor-night') {
    const trusted = target.id === player.id ? 100 : 100 - suspicion
    const likelyAttack = influence * (0.6 + traits.evidenceFocus / 250)
    return likelyAttack + trusted * (traits.socialTrust / 220) + noise * instinctSpread
  }

  if (purpose === 'sheriff-night') {
    const informationValue = influence * (traits.influenceSeeking / 300)
    return suspicion * (0.8 + traits.evidenceFocus / 240) + informationValue + noise * instinctSpread
  }

  const evidenceScore = 50 + (suspicion - 50) * (0.72 + traits.evidenceFocus / 180)
  const roomAlignment = pressure * ((traits.consensusSeeking - traits.independence) / 18)
  const challengeValue = (influence - 50) * (traits.influenceSeeking / 420)
  const commitmentBoost = purpose === 'vote' ? traits.assertiveness / 45 : 0
  const consistencyValue = publicCommitment * (purpose === 'vote' ? 1.6 : 0.45)
  return evidenceScore + roomAlignment + challengeValue + commitmentBoost + consistencyValue + noise * instinctSpread
}

function highestScored(
  state: GameState,
  player: Player,
  targets: Player[],
  salt: number,
  purpose: TargetPurpose,
) {
  return [...targets].sort(
    (left, right) => scoreTarget(state, player, right, salt, purpose) - scoreTarget(state, player, left, salt, purpose),
  )[0]
}

function speakerTarget(state: GameState, player: Player) {
  const knownMafiaId = Object.entries(player.knowledge).find(([, result]) => result === 'mafia')?.[0]
  const knownMafia = knownMafiaId
    ? state.players.find((candidate) => candidate.id === knownMafiaId && candidate.alive)
    : undefined
  if (knownMafia) return knownMafia

  const pool = otherAlive(state, player, player.role !== 'mafia')
  return highestScored(
    state,
    player,
    pool,
    state.seed + state.round * 113 + hashText(player.id),
    'discussion',
  )
}

function alternateTarget(state: GameState, player: Player, exceptId?: string) {
  const possibleTargets = otherAlive(state, player, player.role !== 'mafia')
    .filter((candidate) => candidate.id !== exceptId)
  const unconfirmedTargets = possibleTargets.filter(
    (candidate) => player.knowledge[candidate.id] !== 'not-mafia',
  )
  return (unconfirmedTargets.length ? unconfirmedTargets : possibleTargets)[0]
}

function fillFrame(frame: string, values: Record<string, string>) {
  return Object.entries(values).reduce(
    (line, [token, value]) => line.replaceAll(`{${token}}`, value),
    frame,
  )
}

function statementStance(player: Player, target: Player) {
  const traits = player.personality.traits
  const confidence = (player.suspicion[target.id] ?? 42) + traits.assertiveness * 0.24
  if (confidence >= 80) return 'I am committing to'
  if (confidence >= 64) return 'My strongest concern is'
  if (traits.assertiveness <= 42) return 'My tentative lean is'
  return 'I am leaning toward'
}

export function generateAgentStatement(state: GameState, player: Player) {
  const publicPlayerSpeechCount = state.transcript.filter(
    (item) => item.kind === 'speech' && item.phase === 'discussion',
  ).length
  const hasConfirmedMafia = Object.values(player.knowledge).includes('mafia')
  if (state.round === 1 && publicPlayerSpeechCount < 3 && !hasConfirmedMafia) {
    const frames = player.personality.openingFrames
    const index = Math.floor(
      deterministicNoise(
        state.seed + hashText(player.id),
        `${player.personality.id}:opening:${publicPlayerSpeechCount}`,
      ) * Math.max(1, frames.length),
    )
    const frame = frames[index] ?? 'I want every player to make one testable claim before I settle on a suspect. {signature}'
    const opening = fillFrame(frame, { signature: player.personality.signature })
      .replace(/^Keep me because\s+/i, 'I do not have a real suspect yet. My approach is simple: ')
    return opening
  }

  const target = speakerTarget(state, player)
  const alternate = alternateTarget(state, player, target?.id)
  if (!target) return 'There is not enough left of the table for a clever theory. I will vote from the record.'

  const known = player.knowledge[target.id]
  if (player.role === 'sheriff' && known === 'mafia') {
    return player.personality.traits.assertiveness >= 58
      ? `I am done hedging: my information says ${target.name} is Mafia. Test me against the result, but vote ${target.name} today.`
      : `I need to reveal this now: my information says ${target.name} is Mafia. Please test the claim and vote there today.`
  }

  const frames = player.personality.discussionFrames
  const index = Math.floor(
    deterministicNoise(
      state.seed + state.round * 719 + hashText(player.id),
      `${player.personality.id}:${target.id}`,
    ) * frames.length,
  )
  const frame = frames[index] ?? '{stance} {target}. I will test that read against the public record.'
  return fillFrame(frame, {
    target: target.name,
    alternate: alternate?.name ?? 'the room',
    stance: statementStance(player, target),
    lens: player.personality.reasoningLens,
    signature: player.personality.signature,
  })
}

export function addDiscussionRound(state: GameState) {
  const speakers = state.players.filter((player) => player.alive && !player.isHuman)
  return speakers.reduce(
    (current, speaker) => appendTranscript(current, speaker.name, generateAgentStatement(current, speaker), 'speech', speaker.id),
    state,
  )
}

export function addHumanStatement(state: GameState, text: string) {
  const clean = text.trim()
  if (!clean) return state
  const human = state.players.find((player) => player.id === state.userId)!
  return appendTranscript(state, human.name, clean, 'speech', state.userId)
}

export function beginNight(state: GameState) {
  return setPhase(
    { ...state, round: state.round + 1, votes: [], dawnVictimId: undefined, dawnProtected: false, privateNotice: undefined },
    'night',
    `Night ${state.round + 1}. The town closes its eyes.`,
  )
}

export function legalNightTargets(state: GameState) {
  if (state.phase !== 'night') return []
  const human = state.players.find((player) => player.id === state.userId)
  if (!human?.alive || human.role === 'villager') return []

  let targets = human.role === 'doctor'
    ? alivePlayers(state)
    : alivePlayers(state).filter((player) => player.id !== human.id)
  if (human.role === 'mafia') {
    return targets.filter((player) => player.role !== 'mafia')
  }
  if (human.role === 'sheriff') {
    const uninvestigated = targets.filter((player) => !(player.id in human.knowledge))
    return uninvestigated.length ? uninvestigated : targets
  }
  if (human.lastProtectedId) {
    const alternatives = targets.filter((player) => player.id !== human.lastProtectedId)
    if (alternatives.length) targets = alternatives
  }
  return targets
}

export function canResolveNight(state: GameState, targetId?: string) {
  if (state.phase !== 'night') return false
  const human = state.players.find((player) => player.id === state.userId)
  if (!human) return false
  if (!human.alive || human.role === 'villager') return !targetId
  return Boolean(targetId && legalNightTargets(state).some((target) => target.id === targetId))
}

function aiMafiaTarget(state: GameState) {
  const mafia = alivePlayers(state).find((player) => player.role === 'mafia' && !player.isHuman)
  if (!mafia) return undefined
  const townTargets = alivePlayers(state).filter((player) => player.role !== 'mafia')
  const targets = state.round === 1
    ? townTargets.filter((player) => player.id !== state.userId)
    : townTargets
  return highestScored(state, mafia, targets, state.seed + state.round * 401, 'mafia-night')
}

function aiRoleTarget(state: GameState, role: 'doctor' | 'sheriff') {
  const actor = alivePlayers(state).find((player) => player.role === role && !player.isHuman)
  if (!actor) return { actor: undefined, target: undefined }
  let targets = role === 'doctor'
    ? alivePlayers(state)
    : alivePlayers(state).filter((player) => player.id !== actor.id)
  if (role === 'sheriff') {
    targets = targets.filter((player) => !(player.id in actor.knowledge))
  } else if (actor.lastProtectedId && targets.length > 1) {
    targets = targets.filter((player) => player.id !== actor.lastProtectedId)
  }
  return {
    actor,
    target: highestScored(
      state,
      actor,
      targets,
      state.seed + state.round * (role === 'doctor' ? 503 : 607),
      role === 'doctor' ? 'doctor-night' : 'sheriff-night',
    ),
  }
}

export function resolveNight(state: GameState, humanTargetId?: string) {
  if (!canResolveNight(state, humanTargetId)) return state
  const human = state.players.find((player) => player.id === state.userId)!
  const legalHumanTarget = legalNightTargets(state).find((player) => player.id === humanTargetId)

  const mafiaTarget =
    human.alive && human.role === 'mafia' && legalHumanTarget
      ? legalHumanTarget
      : aiMafiaTarget(state)
  const doctorChoice = aiRoleTarget(state, 'doctor')
  const doctorTarget = human.alive && human.role === 'doctor' ? legalHumanTarget : doctorChoice.target
  const sheriffChoice = aiRoleTarget(state, 'sheriff')
  const sheriffTarget = human.alive && human.role === 'sheriff' ? legalHumanTarget : sheriffChoice.target

  const protectedFromKill = Boolean(mafiaTarget && doctorTarget && mafiaTarget.id === doctorTarget.id)
  const killedId = protectedFromKill ? undefined : mafiaTarget?.id
  let privateNotice = human.alive ? 'You heard only the old house settling.' : 'The dead hear the night in silence.'

  if (human.alive && human.role === 'mafia' && mafiaTarget) {
    privateNotice = `${mafiaTarget.name} was selected as the Mafia target.`
  }
  if (human.alive && human.role === 'doctor' && doctorTarget) {
    const guarded = doctorTarget.id === human.id ? 'yourself' : doctorTarget.name
    const savedLine = protectedFromKill ? ` Someone came for ${doctorTarget.id === human.id ? 'you' : 'them'}. Your protection held.` : ''
    privateNotice = `You guarded ${guarded}.${savedLine}`
  }
  if (human.alive && human.role === 'sheriff' && sheriffTarget) {
    privateNotice = `Your investigation: ${sheriffTarget.name} is ${sheriffTarget.role === 'mafia' ? 'MAFIA' : 'not Mafia'}.`
  }

  const nextPlayers = state.players.map((player) => {
    let nextPlayer: Player = player.id === killedId ? { ...player, alive: false } : { ...player }
    if (
      (doctorChoice.actor && player.id === doctorChoice.actor.id) ||
      (human.role === 'doctor' && player.id === human.id)
    ) {
      nextPlayer = { ...nextPlayer, lastProtectedId: doctorTarget?.id }
    }
    if (sheriffChoice.actor && player.id === sheriffChoice.actor.id && sheriffTarget) {
      const result = sheriffTarget.role === 'mafia' ? ('mafia' as const) : ('not-mafia' as const)
      nextPlayer = {
        ...nextPlayer,
        knowledge: {
          ...nextPlayer.knowledge,
          [sheriffTarget.id]: result,
        },
        suspicion: { ...nextPlayer.suspicion, [sheriffTarget.id]: result === 'mafia' ? 100 : 0 },
      }
    }
    if (human.role === 'sheriff' && player.id === human.id && sheriffTarget) {
      const result = sheriffTarget.role === 'mafia' ? ('mafia' as const) : ('not-mafia' as const)
      nextPlayer = {
        ...nextPlayer,
        knowledge: {
          ...nextPlayer.knowledge,
          [sheriffTarget.id]: result,
        },
        suspicion: { ...nextPlayer.suspicion, [sheriffTarget.id]: result === 'mafia' ? 100 : 0 },
      }
    }
    return nextPlayer
  })

  let next: GameState = {
    ...state,
    players: nextPlayers,
    dawnVictimId: killedId,
    dawnProtected: protectedFromKill,
    privateNotice,
    revealedIds: killedId ? [...state.revealedIds, killedId] : state.revealedIds,
  }

  const result = checkWinner(next)
  if (result) return finishGame(next, result)

  next = setPhase(
    next,
    'dawn',
    killedId
      ? `${state.players.find((player) => player.id === killedId)?.name} did not survive the night.`
      : 'Dawn arrives with every chair still occupied. Someone was protected.',
  )
  return next
}

export function beginDiscussion(state: GameState) {
  return setPhase(state, 'discussion', `Day ${state.round}. The floor is open. Listen carefully; then make your case.`)
}

function chooseAiVote(state: GameState, voter: Player) {
  const knownMafiaId = Object.entries(voter.knowledge).find(([, result]) => result === 'mafia')?.[0]
  const knownMafia = knownMafiaId
    ? state.players.find((candidate) => candidate.id === knownMafiaId && candidate.alive)
    : undefined
  if (knownMafia) return knownMafia

  const possibleTargets = otherAlive(state, voter, voter.role !== 'mafia')
  const unconfirmedTargets = possibleTargets.filter((target) => voter.knowledge[target.id] !== 'not-mafia')
  const targets = unconfirmedTargets.length ? unconfirmedTargets : possibleTargets
  return highestScored(
    state,
    voter,
    targets,
    state.seed + state.round * 809 + hashText(voter.id),
    'vote',
  )
}

export function legalVoteTargets(state: GameState) {
  if (state.phase !== 'vote') return []
  const human = state.players.find((player) => player.id === state.userId)
  if (!human?.alive) return []
  return alivePlayers(state).filter((player) => player.id !== human.id)
}

export function canResolveVote(state: GameState, targetId?: string) {
  if (state.phase !== 'vote') return false
  const human = state.players.find((player) => player.id === state.userId)
  if (!human) return false
  if (!human.alive) return !targetId
  return Boolean(targetId && legalVoteTargets(state).some((target) => target.id === targetId))
}

export function resolveVote(state: GameState, humanTargetId?: string) {
  if (!canResolveVote(state, humanTargetId)) return state
  const human = state.players.find((player) => player.id === state.userId)!
  const votes: VoteRecord[] = []
  if (human.alive && humanTargetId && humanTargetId !== human.id) {
    votes.push({ voterId: human.id, targetId: humanTargetId })
  }
  alivePlayers(state)
    .filter((player) => !player.isHuman)
    .forEach((voter) => {
      const target = chooseAiVote(state, voter)
      if (target) votes.push({ voterId: voter.id, targetId: target.id })
    })

  const totals = votes.reduce<Record<string, number>>((record, vote) => {
    record[vote.targetId] = (record[vote.targetId] ?? 0) + 1
    return record
  }, {})
  const highest = Math.max(0, ...Object.values(totals))
  const leaders = Object.entries(totals).filter(([, count]) => count === highest)
  const eliminatedId = leaders.length === 1 ? leaders[0][0] : undefined
  const eliminated = state.players.find((player) => player.id === eliminatedId)

  let next: GameState = {
    ...state,
    phase: 'verdict',
    votes,
    players: state.players.map((player) =>
      player.id === eliminatedId ? { ...player, alive: false } : player,
    ),
    revealedIds: eliminatedId ? [...state.revealedIds, eliminatedId] : state.revealedIds,
  }

  const voteLedger = votes
    .map((vote) => {
      const voter = state.players.find((player) => player.id === vote.voterId)?.name ?? 'Unknown'
      const target = state.players.find((player) => player.id === vote.targetId)?.name ?? 'Unknown'
      return `${voter} voted for ${target}`
    })
    .join('; ')
  next = appendTranscript(next, 'Moderator', `Vote ledger: ${voteLedger}.`, 'system')
  next = appendTranscript(
    next,
    'Moderator',
    eliminated
      ? `${eliminated.name} leaves the table with ${highest} vote${highest === 1 ? '' : 's'}—and is revealed as ${eliminated.role === 'mafia' ? 'Mafia' : `the ${eliminated.role}`}.`
      : 'The vote is tied. No one leaves the table.',
    'system',
  )

  const winner = checkWinner(next)
  return winner ? finishGame(next, winner) : next
}

export function checkWinner(state: GameState): Winner | undefined {
  const living = alivePlayers(state)
  const mafia = living.filter((player) => player.role === 'mafia').length
  const town = living.length - mafia
  if (mafia === 0) return 'town'
  if (mafia >= town) return 'mafia'
  return undefined
}

function finishGame(state: GameState, winner: Winner): GameState {
  const next = { ...state, winner, phase: 'game-over' as const, revealedIds: state.players.map((player) => player.id) }
  return appendTranscript(
    next,
    'Moderator',
    winner === 'town' ? 'The final lie collapses. The town survives.' : 'The vote belongs to the shadows. The Mafia controls the town.',
    'system',
  )
}

export function voteSummary(state: GameState) {
  return state.votes.map((vote) => ({
    voter: state.players.find((player) => player.id === vote.voterId)?.name ?? 'Unknown',
    target: state.players.find((player) => player.id === vote.targetId)?.name ?? 'Unknown',
  }))
}
