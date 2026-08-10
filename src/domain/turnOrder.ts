import type { GameState, Player } from './types'

function mentionsPlayer(text: string, player: Player) {
  const aliases = [player.name, player.name.split(/\s+/)[0]]
    .map((alias) => alias.trim())
    .filter(Boolean)
  return aliases.some((alias) => {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(?:^|\\W)${escaped}(?:$|\\W)`, 'i').test(text)
  })
}

/**
 * Prefer agents the human directly addressed, then rotate toward agents who
 * have spoken least recently. Stable seat order is the deterministic tie-break.
 */
export function selectAgentSpeakers(state: GameState, limit?: number) {
  const candidates = state.players.filter((player) => player.alive && !player.isHuman)
  const lastHumanLine = [...state.transcript].reverse().find((item) => item.speakerId === state.userId)
  const seatOrder = new Map(state.players.map((player, index) => [player.id, index]))

  const lastSpokeAt = (player: Player) => {
    for (let index = state.transcript.length - 1; index >= 0; index -= 1) {
      if (state.transcript[index].speakerId === player.id) return index
    }
    return -1
  }

  const ordered = [...candidates].sort((left, right) => {
    const leftMentioned = lastHumanLine ? Number(mentionsPlayer(lastHumanLine.text, left)) : 0
    const rightMentioned = lastHumanLine ? Number(mentionsPlayer(lastHumanLine.text, right)) : 0
    if (leftMentioned !== rightMentioned) return rightMentioned - leftMentioned

    const recency = lastSpokeAt(left) - lastSpokeAt(right)
    if (recency !== 0) return recency
    return (seatOrder.get(left.id) ?? 0) - (seatOrder.get(right.id) ?? 0)
  })

  return typeof limit === 'number' ? ordered.slice(0, Math.max(0, limit)) : ordered
}
