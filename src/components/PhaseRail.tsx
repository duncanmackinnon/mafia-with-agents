import { Check, Circle, Moon, Scale, Skull, SunMedium } from 'lucide-react'
import type { GamePhase } from '../domain/types'

const PHASES: Array<{ key: GamePhase; label: string; icon: React.ReactNode }> = [
  { key: 'night', label: 'Night action', icon: <Moon size={14} /> },
  { key: 'dawn', label: 'Dawn report', icon: <SunMedium size={14} /> },
  { key: 'discussion', label: 'Discussion', icon: <Circle size={12} /> },
  { key: 'vote', label: 'Town vote', icon: <Scale size={14} /> },
  { key: 'verdict', label: 'Verdict', icon: <Skull size={14} /> },
]

const phaseOrder: Partial<Record<GamePhase, number>> = {
  night: 0,
  dawn: 1,
  discussion: 2,
  vote: 3,
  verdict: 4,
  'game-over': 5,
}

export function PhaseRail({ phase, round }: { phase: GamePhase; round: number }) {
  const current = phaseOrder[phase] ?? -1
  return (
    <aside className="phase-rail" aria-label="Round progress">
      <div className="rail-round"><span>Round</span><strong>{String(Math.max(round, 1)).padStart(2, '0')}</strong></div>
      <ol>
        {PHASES.map((item, index) => {
          const complete = current > index || phase === 'game-over'
          const active = item.key === phase
          return (
            <li key={item.key} className={active ? 'is-active' : complete ? 'is-complete' : ''}>
              <span className="rail-marker">{complete ? <Check size={12} /> : item.icon}</span>
              <span>{item.label}</span>
            </li>
          )
        })}
      </ol>
      <p>Roles remain private until a player leaves the table.</p>
    </aside>
  )
}
