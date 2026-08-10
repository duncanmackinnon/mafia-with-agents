import { BookOpenText, LockKeyhole, MessageCircleMore } from 'lucide-react'
import type { GameState } from '../domain/types'

export function TranscriptPanel({ game }: { game: GameState }) {
  const visible = game.transcript.slice(-18)
  return (
    <aside className="transcript-panel" aria-label="Town record">
      <div className="panel-heading">
        <div><BookOpenText size={17} /><span>Town record</span></div>
        <small>{game.transcript.length} entries</small>
      </div>
      <div className="transcript-scroll" aria-live="polite" aria-relevant="additions text">
        {visible.map((item) => (
          <article className={`transcript-entry entry-${item.kind}`} key={item.id}>
            <div className="transcript-byline">
              {item.kind === 'private' ? <LockKeyhole size={12} /> : item.kind === 'speech' ? <MessageCircleMore size={12} /> : null}
              <strong>{item.speaker}</strong>
              <span>{item.kind === 'private' ? 'only you' : item.round === 0 ? 'prologue' : `day ${item.round}`}</span>
            </div>
            <p>{item.text}</p>
          </article>
        ))}
      </div>
    </aside>
  )
}
