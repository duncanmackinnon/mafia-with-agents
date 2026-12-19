/**
 * Coalesces consecutive speech fragments from the same speaker (e.g. human STT bursts)
 * into logical turns while preserving all underlying raw event IDs for citations.
 */
import type { PublicEvent } from '../../src/shared/rooms.js'

export interface CoalescedTurn {
  /** Latest underlying event ID (guaranteed to exist in publicEvents for valid citations). */
  id: string
  eventIds: string[]
  firstSequence: number
  lastSequence: number
  round: number
  phase: PublicEvent['phase']
  speakerId?: string
  speaker: string
  kind: 'speech' | 'system'
  text: string
  interrupted?: boolean
}

function joinFragment(previous: string, next: string): string {
  const a = previous.trim()
  const b = next.trim()
  if (!a) return b
  if (!b) return a
  if (a.endsWith('...') || a.endsWith('…')) return `${a} ${b}`
  return `${a} ${b}`
}

export function coalescePublicTurns(events: readonly PublicEvent[]): CoalescedTurn[] {
  const ordered = [...events].sort((a, b) => a.sequence - b.sequence)
  const turns: CoalescedTurn[] = []

  for (const event of ordered) {
    const previous = turns.at(-1)
    const canMerge = Boolean(
      previous
      && event.kind === 'speech'
      && previous.kind === 'speech'
      && event.speakerId
      && previous.speakerId === event.speakerId
      && previous.round === event.round
      && previous.phase === event.phase,
    )
    if (canMerge && previous) {
      previous.id = event.id
      previous.eventIds.push(event.id)
      previous.lastSequence = event.sequence
      previous.text = joinFragment(previous.text, event.text)
      if (event.interrupted) previous.interrupted = true
    } else {
      turns.push({
        id: event.id,
        eventIds: [event.id],
        firstSequence: event.sequence,
        lastSequence: event.sequence,
        round: event.round,
        phase: event.phase,
        speakerId: event.speakerId,
        speaker: event.speaker,
        kind: event.kind,
        text: event.text,
        ...(event.interrupted ? { interrupted: true } : {}),
      })
    }
  }

  return turns
}
