import type { Mode, Status, VoiceConversation } from '@elevenlabs/react'

let conversationRuntimePromise: Promise<typeof import('@elevenlabs/react')> | undefined

export function preloadLiveAgentRuntime() {
  conversationRuntimePromise ??= import('@elevenlabs/react')
  return conversationRuntimePromise
}

export interface LiveAgentConversationOptions {
  conversationToken: string
  systemPrompt: string
  firstMessage: string
  llmModel?: string
  voiceId: string
  inputDeviceId?: string
  keywords: string[]
  dynamicVariables: Record<string, string | number | boolean>
  muted: boolean
  signal?: AbortSignal
  onAgentMessage: (message: string) => void
  onUserMessage: (message: string) => void
  onAgentCorrection?: (original: string, corrected: string) => void
  onModeChange?: (mode: Mode) => void
  onStatusChange?: (status: Status) => void
  onInterruption?: () => void
}

export interface LiveAgentConversationResult {
  humanSpoke: boolean
  agentResponses: number
}

const QUIET_HANDOFF_MS = 3_400
export const AGENT_SEAT_SAFETY_LIMIT_SECONDS = 55
export const AGENT_SEAT_SAFETY_LIMIT_MS = AGENT_SEAT_SAFETY_LIMIT_SECONDS * 1_000

export function agentSeatSecondsRemaining(startedAt: number, now = Date.now()) {
  return Math.max(0, Math.ceil((AGENT_SEAT_SAFETY_LIMIT_MS - (now - startedAt)) / 1_000))
}

/**
 * Runs one live seat at the table. The browser microphone streams directly to
 * ElevenLabs over WebRTC, so user speech can interrupt the Agent mid-response.
 */
export function runLiveAgentConversation(
  options: LiveAgentConversationOptions,
): Promise<LiveAgentConversationResult> {
  return new Promise((resolve, reject) => {
    let conversation: VoiceConversation | undefined
    let quietTimer = 0
    let hardTimer = 0
    let currentMode: Mode = 'listening'
    let agentResponses = 0
    let humanSpoke = false
    let ending = false
    let settled = false

    const clearTimers = () => {
      window.clearTimeout(quietTimer)
      window.clearTimeout(hardTimer)
      quietTimer = 0
      hardTimer = 0
    }

    const settle = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimers()
      options.signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve({ humanSpoke, agentResponses })
    }

    const end = async () => {
      if (ending) return
      ending = true
      clearTimers()
      try {
        await conversation?.endSession()
        settle()
      } catch (error) {
        settle(error instanceof Error ? error : new Error('The live Agent session could not close cleanly.'))
      }
    }

    const fail = (error: Error) => {
      if (ending) {
        settle(error)
        return
      }
      ending = true
      clearTimers()
      if (!conversation) {
        settle(error)
        return
      }
      void conversation.endSession().catch(() => undefined).finally(() => settle(error))
    }

    const abort = () => {
      void end()
    }

    const scheduleQuietHandoff = () => {
      window.clearTimeout(quietTimer)
      if (!agentResponses || currentMode !== 'listening' || ending) return
      quietTimer = window.setTimeout(() => void end(), QUIET_HANDOFF_MS)
    }

    options.signal?.addEventListener('abort', abort, { once: true })
    if (options.signal?.aborted) {
      abort()
      return
    }

    void preloadLiveAgentRuntime().then(({ Conversation }) => Conversation.startSession({
      conversationToken: options.conversationToken,
      connectionType: 'webrtc',
      textOnly: false,
      inputDeviceId: options.inputDeviceId || undefined,
      overrides: {
        agent: {
          prompt: {
            prompt: options.systemPrompt,
            ...(options.llmModel ? { llm: options.llmModel } : {}),
          },
          firstMessage: options.firstMessage,
        },
        tts: { voiceId: options.voiceId },
        asr: { keywords: options.keywords },
        conversation: { textOnly: false },
      },
      dynamicVariables: options.dynamicVariables,
      onConnect: () => {
        options.onStatusChange?.('connected')
      },
      onDisconnect: (details) => {
        if (ending || details.reason === 'user' || details.reason === 'agent') {
          settle()
          return
        }
        fail(new Error(details.message || 'The live ElevenLabs Agent disconnected unexpectedly.'))
      },
      onError: (message) => {
        fail(new Error(message || 'The live ElevenLabs Agent reported an error.'))
      },
      onMessage: ({ message, role }) => {
        const clean = message.trim()
        if (!clean) return
        if (role === 'user') {
          humanSpoke = true
          window.clearTimeout(quietTimer)
          options.onUserMessage(clean)
          return
        }
        agentResponses += 1
        options.onAgentMessage(clean)
        scheduleQuietHandoff()
      },
      onModeChange: ({ mode }) => {
        currentMode = mode
        options.onModeChange?.(mode)
        if (mode === 'speaking') window.clearTimeout(quietTimer)
        else scheduleQuietHandoff()
      },
      onVadScore: ({ vadScore }) => {
        if (vadScore >= 0.35) window.clearTimeout(quietTimer)
      },
      onInterruption: () => {
        window.clearTimeout(quietTimer)
        options.onInterruption?.()
      },
      onAgentResponseCorrection: ({ original_agent_response, corrected_agent_response }) => {
        options.onAgentCorrection?.(original_agent_response, corrected_agent_response)
      },
      onStatusChange: ({ status }) => options.onStatusChange?.(status),
    })).then((session) => {
      conversation = session
      conversation.setVolume({ volume: options.muted ? 0 : 1 })
      if (ending || settled) {
        void conversation.endSession().finally(clearTimers)
        return
      }
      hardTimer = window.setTimeout(() => {
        void end()
      }, AGENT_SEAT_SAFETY_LIMIT_MS)
    }).catch((error) => {
      fail(error instanceof Error ? error : new Error('The browser could not start the live Agent session.'))
    })
  })
}
