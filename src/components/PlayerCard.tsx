import { AudioLines, Bot, Crown, Skull, UserRound } from 'lucide-react'
import { ROLE_LABELS } from '../domain/roster'
import type { Player } from '../domain/types'

interface PlayerCardProps {
  player: Player
  active: boolean
  selected: boolean
  selectable: boolean
  revealed: boolean
  voteCount?: number
  onSelect?: (id: string) => void
}

export function PlayerCard({ player, active, selected, selectable, revealed, voteCount, onSelect }: PlayerCardProps) {
  const content = (
    <>
      <div className="player-portrait" style={{ '--agent-color': player.color } as React.CSSProperties}>
        <span>{player.monogram}</span>
        <div className="portrait-status" aria-hidden="true">
          {player.alive ? (player.isHuman ? <UserRound size={12} /> : <Bot size={12} />) : <Skull size={12} />}
        </div>
        {active && <span className="voice-rings"><i /><i /><i /></span>}
      </div>
      <div className="player-copy">
        <strong>{player.name}</strong>
        {!player.alive && <span>Left the table</span>}
      </div>
      <div className="player-meta">
        {active && <AudioLines size={15} aria-label="Speaking" />}
        {player.isHuman && player.alive && <Crown size={14} aria-label="You" />}
        {revealed && <span className={`role-stamp role-${player.role}`}>{ROLE_LABELS[player.role]}</span>}
        {typeof voteCount === 'number' && voteCount > 0 && <span className="vote-count" aria-label={`${voteCount} votes`}>{voteCount}</span>}
      </div>
    </>
  )

  if (selectable) {
    return (
      <button
        type="button"
        className={`player-card is-selectable ${active ? 'is-speaking' : ''} ${selected ? 'is-selected' : ''} ${!player.alive ? 'is-dead' : ''}`}
        onClick={() => onSelect?.(player.id)}
        aria-pressed={selected}
      >
        {content}
      </button>
    )
  }

  return <article className={`player-card ${active ? 'is-speaking' : ''} ${!player.alive ? 'is-dead' : ''}`}>{content}</article>
}
