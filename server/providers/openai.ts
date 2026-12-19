export type AgentModel = 'gpt-6-astra' | 'gpt-5.6-terra' | 'gpt-5.6-luna'
export type ReasoningEffort = 'none' | 'medium' | 'high'

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  cacheWriteTokens?: number
}

export interface GenerationRequest {
  model: AgentModel
  effort: ReasoningEffort
  instructions: string
  input: unknown
  maxOutputTokens: number
  schema?: Record<string, unknown>
  signal?: AbortSignal
  stream?: boolean
  onText?: (text: string) => void
}

export interface GenerationResult {
  text: string
  status: 'completed' | 'incomplete' | 'refused'
  usage?: TokenUsage
  responseId?: string
}

export interface LanguageModelProvider {
  generate(request: GenerationRequest): Promise<GenerationResult>
}

export class ProviderGenerationError extends Error {
  constructor(message: string, readonly usage?: TokenUsage, readonly fatalBillingOrAuth = false) { super(message); this.name = 'ProviderGenerationError' }
}

const FATAL_PROVIDER_ERROR_CODES = new Set([
  'credit_balance_exhausted',
  'insufficient_quota',
  'billing_hard_limit_reached',
  'invalid_api_key',
  'account_deactivated',
])

function isFatalBillingOrAuthPayload(payload: unknown): boolean {
  const root = record(payload)
  const err = record(root.error)
  const codes = [root.code, root.type, err.code, err.type].filter((v): v is string => typeof v === 'string')
  return codes.some((code) => FATAL_PROVIDER_ERROR_CODES.has(code))
}

/** Checked 2026-09-13, standard short-context USD rates; no cache hit assumed. */
export const MODEL_RATES = {
  'gpt-6-astra': { input: 10, cacheRead: 1, cacheWrite: 12.5, output: 50 },
  'gpt-5.6-terra': { input: 2, cacheRead: 0.2, cacheWrite: 2.5, output: 12 },
  'gpt-5.6-luna': { input: 0.2, cacheRead: 0.02, cacheWrite: 0.25, output: 1.2 },
} satisfies Record<AgentModel, { input: number; cacheRead: number; cacheWrite: number; output: number }>

export function reservationCostMicros(model: AgentModel, inputTokenUpperBound: number, maxOutputTokens: number) {
  return Math.ceil(inputTokenUpperBound * MODEL_RATES[model].cacheWrite + maxOutputTokens * MODEL_RATES[model].output)
}

/** Conservative accounting when a provider omits cache-write counters. */
export function usageCostMicros(model: AgentModel, usage: TokenUsage) {
  const rate = MODEL_RATES[model]
  const read = Math.min(usage.inputTokens, usage.cachedInputTokens)
  const remainder = Math.max(0, usage.inputTokens - read)
  const write = usage.cacheWriteTokens === undefined ? remainder : Math.min(remainder, usage.cacheWriteTokens)
  return Math.ceil(read * rate.cacheRead + write * rate.cacheWrite + (remainder - write) * rate.input + usage.outputTokens * rate.output)
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function integer(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

export function responseUsage(value: unknown): TokenUsage | undefined {
  const usage = record(value)
  const inputTokens = integer(usage.input_tokens)
  const outputTokens = integer(usage.output_tokens)
  if (inputTokens === undefined || outputTokens === undefined) return undefined
  const details = record(usage.input_tokens_details)
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens: Math.min(inputTokens, integer(details.cached_tokens) ?? 0),
    cacheWriteTokens: integer(details.cache_write_tokens) ?? integer(details.cache_creation_tokens),
  }
}

export function responseBody(request: GenerationRequest) {
  if (request.model === 'gpt-6-astra' && request.effort === 'none') throw new Error('Astra requires reasoning.')
  return {
    model: request.model,
    input: [
      { role: 'developer', content: request.instructions },
      { role: 'user', content: JSON.stringify(request.input) },
    ],
    reasoning: { effort: request.effort },
    max_output_tokens: request.maxOutputTokens,
    store: false,
    service_tier: 'default',
    stream: request.stream === true,
    ...(request.schema ? { text: { format: { type: 'json_schema', name: 'mafia_decision', strict: true, schema: request.schema } } } : {}),
  }
}

/** Conservative token upper bound (~1.3-1.6x real tokens) without the 5x raw-byte over-reservation penalty. */
export function inputTokenUpperBound(request: GenerationRequest) {
  const body = responseBody(request)
  const utf8Bytes = new TextEncoder().encode(JSON.stringify({ input: body.input, text: 'text' in body ? body.text : undefined })).length
  return Math.ceil(utf8Bytes / 3) + 256
}

function parseResponse(value: unknown): GenerationResult {
  const body = record(value)
  const messages = Array.isArray(body.output) ? body.output.map(record) : []
  const content = messages.flatMap((message) => Array.isArray(message.content) ? message.content.map(record) : [])
  const refusal = content.some((item) => item.type === 'refusal')
  const text = content.filter((item) => item.type === 'output_text' && typeof item.text === 'string').map((item) => item.text).join('')
  return {
    text,
    status: refusal ? 'refused' : body.status === 'completed' ? 'completed' : 'incomplete',
    usage: responseUsage(body.usage),
    responseId: typeof body.id === 'string' ? body.id : undefined,
  }
}

/** Incremental SSE parser handles arbitrary byte boundaries and CRLF streams. */
export async function readResponseStream(response: Response, onText?: (text: string) => void): Promise<GenerationResult> {
  if (!response.body) throw new ProviderGenerationError('Provider returned no response stream.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  let final: GenerationResult | undefined
  const process = (frame: string) => {
    const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n')
    if (!data || data === '[DONE]') return
    let event: Record<string, unknown>
    try { event = record(JSON.parse(data)) } catch { throw new ProviderGenerationError('Provider returned malformed stream data.') }
    if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
      text += event.delta
      if (text.length > 32_000) throw new ProviderGenerationError('Provider response exceeded the text limit.')
      onText?.(event.delta)
    }
    if (event.type === 'response.completed' || event.type === 'response.incomplete' || event.type === 'response.failed') {
      final = parseResponse(event.response)
      if (!final.text) final.text = text
    }
    if (event.type === 'error') {
      throw new ProviderGenerationError('Provider reported a generation error.', undefined, isFatalBillingOrAuthPayload(event))
    }
  }
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer += decoder.decode(chunk.value, { stream: true })
      if (buffer.length > 128_000) throw new ProviderGenerationError('Provider stream frame exceeded the limit.')
      let boundary = buffer.search(/\r?\n\r?\n/)
      while (boundary >= 0) {
        const match = buffer.slice(boundary).match(/^\r?\n\r?\n/)![0]
        process(buffer.slice(0, boundary))
        buffer = buffer.slice(boundary + match.length)
        boundary = buffer.search(/\r?\n\r?\n/)
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) process(buffer)
  } finally { reader.releaseLock() }
  if (!final) throw new ProviderGenerationError('Provider stream ended without confirmed completion.')
  return final
}

export function createOpenAIProvider(options: { apiKey: string; fetch?: typeof fetch; baseUrl?: string }): LanguageModelProvider {
  if (!options.apiKey.trim()) throw new Error('An OpenAI API key is required.')
  const fetcher = options.fetch ?? fetch
  const baseUrl = (options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')
  return {
    async generate(request) {
      request.signal?.throwIfAborted()
      const response = await fetcher(`${baseUrl}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(responseBody(request)),
        signal: request.signal,
      })
      if (!response.ok) {
        // Inspect only allowlisted billing/auth error codes; never echo provider error bodies.
        let fatal = response.status === 401 || response.status === 403
        if (!fatal && response.status === 429) {
          try { fatal = isFatalBillingOrAuthPayload(JSON.parse(await response.text())) } catch { /* ignore non-JSON body */ }
        }
        throw new ProviderGenerationError(`The model service returned HTTP ${response.status}.`, undefined, fatal)
      }
      if (request.stream) return readResponseStream(response, request.onText)
      return parseResponse(await response.json())
    },
  }
}
