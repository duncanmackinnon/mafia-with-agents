import { ROLE_BRIEFS, ROLE_LABELS } from './roster.js'
import type { Player } from './types.js'

export type GuideStep = 'game' | 'role' | 'night' | 'discussion' | 'vote'
export type GuideTarget = 'table' | 'role' | 'action' | 'composer' | 'players'

export interface GuideCue {
  eyebrow: string
  title: string
  body: string
  narration: string
  target: GuideTarget
  private: boolean
}

export function gameGuideCue(playerCount = 6): GuideCue {
  const mafiaCount = playerCount >= 12 ? 3 : 2
  const playerCountLabel = playerCount >= 12 ? 'Twelve' : 'Six'
  const mafiaCountLabel = mafiaCount === 3 ? 'three' : 'two'
  return {
    eyebrow: 'The Guide · How to play',
    title: `Find the ${mafiaCount} liars`,
    body: `${playerCountLabel} people sit at the table. ${mafiaCountLabel[0].toUpperCase()}${mafiaCountLabel.slice(1)} are secretly Mafia. By day, everyone talks and votes. By night, hidden roles act.`,
    narration: `Welcome to Mafia. ${playerCountLabel} people sit at the table, and ${mafiaCountLabel} are secretly Mafia. During the day, listen, question the group, and vote. At night, hidden roles act. The town wins by finding every Mafia player; the Mafia wins by taking control of the vote.`,
    target: 'table',
    private: false,
  }
}

function roleNightInstruction(human: Player) {
  if (human.role === 'mafia') {
    return {
      title: 'Choose the first target',
      body: 'Select a town player, then confirm the choice. Your Mafia partner cannot be targeted.',
      narration: 'Night one begins now. Choose a town player for the Mafia to remove. Your partner is protected from selection, and the town will not know who made the choice.',
    }
  }
  if (human.role === 'sheriff') {
    return {
      title: 'Choose an investigation',
      body: 'Select one player, then confirm. The result appears privately at dawn.',
      narration: 'Night one begins now. Choose one player to investigate. At dawn, only you will learn whether that person is Mafia.',
    }
  }
  if (human.role === 'doctor') {
    return {
      title: 'Choose someone to protect',
      body: 'Select one player, then confirm. If the Mafia picks the same person, no one dies.',
      narration: 'Night one begins now. Choose one player to protect. If the Mafia targets the same person, your protection will save them.',
    }
  }
  return {
    title: 'Night one begins',
    body: 'Villagers have no night action. The hidden roles will act, and dawn will arrive automatically.',
    narration: 'Night one begins now. As a Villager, you have no hidden action. Listen carefully when dawn arrives; the first real discussion starts from what happened overnight.',
  }
}

export function guideCue(
  step: GuideStep,
  human: Player,
  mafiaPartners: Player[],
  playerCount = 6,
): GuideCue {
  if (step === 'game') {
    return gameGuideCue(playerCount)
  }

  if (step === 'role') {
    const partner = human.role === 'mafia' && mafiaPartners.length
      ? ` Your partner is ${mafiaPartners.map((player) => player.name).join(' and ')}.`
      : ''
    return {
      eyebrow: 'The Guide · Private role',
      title: `You are the ${ROLE_LABELS[human.role]}`,
      body: `${ROLE_BRIEFS[human.role]}${partner}`,
      narration: `Your private role is ${ROLE_LABELS[human.role]}. ${ROLE_BRIEFS[human.role]}${partner}`,
      target: 'role',
      private: true,
    }
  }

  if (step === 'night') {
    const instruction = roleNightInstruction(human)
    return {
      eyebrow: 'The Guide · Night action',
      ...instruction,
      target: human.role === 'villager' ? 'action' : 'players',
      private: true,
    }
  }

  if (step === 'discussion') {
    return {
      eyebrow: 'The Guide · Discussion',
      title: 'Join the live table',
      body: 'Choose your microphone once, then speak naturally. The Agents listen live, and you can interrupt them just as you would around a real table.',
      narration: 'This is the first real discussion. Choose your microphone and join the live table once. Speak naturally when you have something to add, and interrupt an Agent if you want to challenge them before they finish.',
      target: 'composer',
      private: false,
    }
  }

  return {
    eyebrow: 'The Guide · Voting',
    title: 'Choose who leaves',
    body: 'Select one living player, then seal your vote. Every vote is revealed together.',
    narration: 'Now choose the living player you most suspect, then seal your vote. Everyone’s vote will be revealed together.',
    target: 'players',
    private: false,
  }
}

export function estimatedGuideReadingMs(text: string, pace: 'measured' | 'lively') {
  const words = text.trim().split(/\s+/).filter(Boolean).length
  const millisecondsPerWord = pace === 'lively' ? 92 : 125
  return Math.max(2_200, Math.min(7_000, words * millisecondsPerWord))
}
