import { describe, expect, it, vi } from 'vitest'
import { createOpenAIProvider, inputTokenUpperBound, ProviderGenerationError, readResponseStream, reservationCostMicros, responseBody, responseUsage, usageCostMicros, type GenerationRequest } from './openai.js'

const request: GenerationRequest = { model: 'gpt-5.6-luna', effort: 'none', instructions: 'Use only public facts.', input: { text: 'Hello' }, maxOutputTokens: 128 }
const output = (text: string, status = 'completed') => ({ id: 'r1', status, output: [{ type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 100, output_tokens: 25, input_tokens_details: { cached_tokens: 20 } } })
function streamResponse(events: unknown[], width = 1) {
  const bytes = new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join(''))
  let cursor = 0
  return new Response(new ReadableStream<Uint8Array>({ pull(controller) { if (cursor >= bytes.length) { controller.close(); return }; controller.enqueue(bytes.slice(cursor, cursor + width)); cursor += width } }))
}

describe('OpenAI Responses adapter without live requests', () => {
  it('uses direct API models, Responses structured outputs, no storage, and bounded output', () => {
    const body = responseBody({ ...request, schema: { type: 'object', additionalProperties: false, properties: {}, required: [] } })
    expect(body).toMatchObject({ model: 'gpt-5.6-luna', reasoning: { effort: 'none' }, max_output_tokens: 128, store: false, service_tier: 'default', text: { format: { type: 'json_schema', strict: true } } })
    expect(body.input.map((message) => message.role)).toEqual(['developer', 'user'])
    expect(() => responseBody({ ...request, model: 'gpt-6-astra', effort: 'none' })).toThrow()
  })
  it('reserves a conservative input-byte bound, including schema and model output reasoning', () => {
    const bound = inputTokenUpperBound({ ...request, input: { text: '😀秘密' } })
    expect(bound).toBeGreaterThan(new TextEncoder().encode('😀秘密').length)
    expect(reservationCostMicros('gpt-6-astra', 4_000, 4_000)).toBe(250_000)
    expect(reservationCostMicros('gpt-5.6-terra', 4_000, 1_024)).toBe(22_288)
  })
  it('counts billed reasoning in output and conservatively accounts for unreported cache writes', () => {
    expect(usageCostMicros('gpt-5.6-terra', { inputTokens: 100, outputTokens: 50, cachedInputTokens: 20 })).toBe(804)
    expect(usageCostMicros('gpt-5.6-terra', { inputTokens: 100, outputTokens: 50, cachedInputTokens: 20, cacheWriteTokens: 0 })).toBe(764)
    expect(responseUsage({ input_tokens: 1, output_tokens: 2, input_tokens_details: { cached_tokens: 100 } })?.cachedInputTokens).toBe(1)
    expect(responseUsage({ input_tokens: -1, output_tokens: 2 })).toBeUndefined()
  })
  it('parses streaming Unicode at arbitrary byte boundaries and delivers terminal usage', async () => {
    const deltas: string[] = []
    const result = await readResponseStream(streamResponse([
      { type: 'response.output_text.delta', delta: 'Hello 😀' },
      { type: 'response.output_text.delta', delta: ' town.' },
      { type: 'response.completed', response: output('Hello 😀 town.') },
    ]), (delta) => deltas.push(delta))
    expect(deltas).toEqual(['Hello 😀', ' town.'])
    expect(result).toMatchObject({ text: 'Hello 😀 town.', status: 'completed', usage: { inputTokens: 100, outputTokens: 25, cachedInputTokens: 20 } })
  })
  it('preserves confirmed usage on incomplete responses instead of silently retrying', async () => {
    const result = await readResponseStream(streamResponse([{ type: 'response.incomplete', response: output('', 'incomplete') }], 19))
    expect(result.status).toBe('incomplete')
    expect(result.usage?.outputTokens).toBe(25)
  })
  it('rejects a stream that ends with plausible text but without completion', async () => {
    await expect(readResponseStream(streamResponse([{ type: 'response.output_text.delta', delta: 'Vote Blair.' }], 10))).rejects.toThrow('without confirmed completion')
  })
  it('detects refusals without publishing them as game speech', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ ...output(''), output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] }] })))
    const result = await createOpenAIProvider({ apiKey: 'test-only', fetch: fetcher }).generate(request)
    expect(result.status).toBe('refused')
    expect(fetcher).toHaveBeenCalledOnce()
  })
  it('does not echo sensitive provider error bodies or perform automatic retries', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('SECRET-PRIVATE-PROMPT', { status: 429 }))
    const provider = createOpenAIProvider({ apiKey: 'test-only', fetch: fetcher })
    await expect(provider.generate(request)).rejects.toThrow('HTTP 429')
    expect(fetcher).toHaveBeenCalledOnce()
  })
  it('flags fatal billing or auth errors (credit_balance_exhausted) without echoing provider body text', async () => {
    const body = JSON.stringify({ error: { code: 'credit_balance_exhausted', type: 'insufficient_quota', message: 'PRIVATE-BILLING-MSG' } })
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status: 429 }))
    const provider = createOpenAIProvider({ apiKey: 'test-only', fetch: fetcher })
    let caught: unknown
    try { await provider.generate(request) } catch (err) { caught = err }
    expect(caught).toBeInstanceOf(ProviderGenerationError)
    expect((caught as ProviderGenerationError).fatalBillingOrAuth).toBe(true)
    expect((caught as Error).message).not.toContain('PRIVATE-BILLING-MSG')
  })
  it('does not dispatch an already cancelled request', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const controller = new AbortController(); controller.abort()
    await expect(createOpenAIProvider({ apiKey: 'test-only', fetch: fetcher }).generate({ ...request, signal: controller.signal })).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('threads cancellation into the actual HTTP request', async () => {
    const controller = new AbortController()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(output('Hi'))))
    await createOpenAIProvider({ apiKey: 'test-only', fetch: fetcher }).generate({ ...request, signal: controller.signal })
    expect(fetcher.mock.calls[0][1]?.signal).toBe(controller.signal)
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).store).toBe(false)
  })
})
