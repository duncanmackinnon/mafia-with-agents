import { useId, type ReactNode } from 'react'
import {
  AudioLines,
  BookOpenText,
  LockKeyhole,
  MessageCircleMore,
  Moon,
  MousePointer2,
  Scale,
  Shield,
  UserRound,
  UsersRound,
} from 'lucide-react'
import type { GuideCue, GuideStep } from '../domain/onboarding'
import type { Player } from '../domain/types'

export interface OnboardingGuideProps {
  step: GuideStep
  cue: GuideCue
  human: Player
  mafiaPartners: Player[]
  speaking: boolean
  onSkip?: () => void
}

const GUIDE_STEPS: GuideStep[] = ['game', 'role', 'night', 'discussion', 'vote']

const STEP_ICONS: Record<GuideStep, ReactNode> = {
  game: <BookOpenText size={21} />,
  role: <Shield size={21} />,
  night: <Moon size={21} />,
  discussion: <MessageCircleMore size={21} />,
  vote: <Scale size={21} />,
}

const TARGET_COPY: Record<GuideCue['target'], string> = {
  table: 'Look around the table',
  role: 'This information is private',
  action: 'No choice is needed',
  composer: 'Use the microphone or keyboard',
  players: 'Choose from the player seats',
}

export function OnboardingGuide({
  step,
  cue,
  human,
  mafiaPartners,
  speaking,
  onSkip,
}: OnboardingGuideProps) {
  const titleId = useId()
  const descriptionId = useId()
  const stepNumber = GUIDE_STEPS.indexOf(step) + 1
  const showRoleStyling = step !== 'game'
  const partnerNames = mafiaPartners.map((partner) => partner.name).join(' and ')

  return (
    <section
      className={[
        'onboarding-guide',
        `guide-step-${step}`,
        `guide-target-${cue.target}`,
        showRoleStyling ? `guide-role-${human.role}` : 'guide-role-hidden',
        speaking ? 'is-speaking' : '',
      ].filter(Boolean).join(' ')}
      role="dialog"
      aria-modal="false"
      aria-live="polite"
      aria-atomic="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      data-guide-step={step}
      data-guide-target={cue.target}
    >
      <div className="onboarding-guide-mark" aria-hidden="true">
        <span className="onboarding-guide-icon">{STEP_ICONS[step]}</span>
        <span className="onboarding-guide-bars">
          <i />
          <i />
          <i />
          <i />
        </span>
      </div>

      <div className="onboarding-guide-content">
        <div className="onboarding-guide-topline">
          <span className="onboarding-guide-eyebrow">{cue.eyebrow}</span>
          <span className="onboarding-guide-seat">
            <UserRound size={12} aria-hidden="true" />
            {human.name}
          </span>
          {cue.private && (
            <span className="onboarding-guide-private">
              <LockKeyhole size={11} aria-hidden="true" />
              Private
            </span>
          )}
        </div>

        <h2 id={titleId}>{cue.title}</h2>
        <p id={descriptionId}>{cue.body}</p>

        {step === 'role' && human.role === 'mafia' && partnerNames && (
          <div className="onboarding-guide-partner" aria-hidden="true">
            <UsersRound size={14} />
            <span>Mafia partner</span>
            <strong>{partnerNames}</strong>
          </div>
        )}

        <div className="onboarding-guide-hint">
          {cue.target === 'action'
            ? <AudioLines size={14} aria-hidden="true" />
            : <MousePointer2 size={14} aria-hidden="true" />}
          <span>{TARGET_COPY[cue.target]}</span>
        </div>
      </div>

      <div className="onboarding-guide-rail">
        <span className="onboarding-guide-speaking" aria-label={speaking ? 'The Guide is speaking' : 'The Guide has finished speaking'}>
          <AudioLines size={13} aria-hidden="true" />
          {speaking ? 'Speaking' : 'Ready'}
        </span>

        <div
          className="onboarding-guide-progress"
          role="img"
          aria-label={`Guided introduction, step ${stepNumber} of ${GUIDE_STEPS.length}`}
        >
          {GUIDE_STEPS.map((guideStep, index) => (
            <i
              key={guideStep}
              className={index + 1 === stepNumber ? 'is-current' : index + 1 < stepNumber ? 'is-complete' : ''}
              aria-hidden="true"
            />
          ))}
        </div>

        {onSkip && (
          <button
            type="button"
            className="onboarding-guide-skip"
            onClick={onSkip}
            title="Stops the Guide's voice and hides the remaining coach marks"
          >
            Skip coaching
          </button>
        )}
      </div>
    </section>
  )
}
