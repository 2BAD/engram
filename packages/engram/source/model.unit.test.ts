import { APICallError, generateText, RetryError, streamText, wrapLanguageModel } from 'ai'
import { convertArrayToReadableStream, MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { createRecorder, isInfraError, normalizeUsage } from '~/model.ts'
import type { Span } from '~/trial.ts'

const usage = {
  inputTokens: { total: 120, noCache: 20, cacheRead: 80, cacheWrite: 20 },
  outputTokens: { total: 15, text: 10, reasoning: 5 }
}

const finishReason = { unified: 'stop', raw: 'stop' } as const

const apiError = (statusCode: number) =>
  new APICallError({
    message: `status ${statusCode}`,
    url: 'https://api.example.com',
    requestBodyValues: {},
    statusCode,
    isRetryable: statusCode === 429 || statusCode >= 500
  })

describe('normalizeUsage', () => {
  it('maps provider usage to engram usage', () => {
    expect(normalizeUsage(usage)).toEqual({ input: 20, output: 15, cacheRead: 80, cacheWrite: 20 })
  })

  it('derives uncached input when the provider omits it', () => {
    expect(normalizeUsage({ inputTokens: { total: 100, cacheRead: 30 }, outputTokens: {} })).toEqual({
      input: 70,
      output: 0,
      cacheRead: 30,
      cacheWrite: 0
    })
  })
})

describe('isInfraError', () => {
  it('treats retryable provider errors as infrastructure errors', () => {
    expect(isInfraError(apiError(429))).toBe(true)
    expect(isInfraError(apiError(503))).toBe(true)
    expect(isInfraError(apiError(400))).toBe(false)
    expect(isInfraError(new Error('bug'))).toBe(false)
  })

  it('looks inside exhausted retries', () => {
    const exhausted = new RetryError({
      message: 'gave up',
      reason: 'maxRetriesExceeded',
      errors: [apiError(429), apiError(429)]
    })
    expect(isInfraError(exhausted)).toBe(true)
  })
})

describe('createRecorder', () => {
  it('records one model span per call with new messages only', async () => {
    const spans: Span[] = []
    const recorder = createRecorder((span) => spans.push(span))
    const base = new MockLanguageModelV4({
      modelId: 'mock-model',
      doGenerate: { content: [{ type: 'text', text: 'hi' }], finishReason, usage, warnings: [] }
    })
    const model = wrapLanguageModel({ model: base, middleware: recorder.middlewareFor('mock:model') })
    await generateText({ model, prompt: 'first' })
    await generateText({
      model,
      messages: [
        { role: 'user', content: 'first' },
        { role: 'user', content: 'second' }
      ]
    })
    expect(spans).toHaveLength(2)
    expect(spans[0]).toMatchObject({ kind: 'model', name: 'mock:model', usage: { input: 20, cacheRead: 80 } })
    expect(spans[1]?.input).toMatchObject({ keep: 1, messages: [{ role: 'user' }] })
  })

  it('records streamed calls when the stream finishes', async () => {
    const spans: Span[] = []
    const recorder = createRecorder((span) => spans.push(span))
    const base = new MockLanguageModelV4({
      doStream: {
        stream: convertArrayToReadableStream([
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: 'hello' },
          { type: 'text-end', id: 't' },
          { type: 'finish', finishReason, usage }
        ])
      }
    })
    const result = streamText({
      model: wrapLanguageModel({ model: base, middleware: recorder.middlewareFor('mock:model') }),
      prompt: 'x'
    })
    expect(await result.text).toBe('hello')
    expect(spans).toHaveLength(1)
    expect(spans[0]?.usage).toEqual({ input: 20, output: 15, cacheRead: 80, cacheWrite: 20 })
    expect(spans[0]?.output).toHaveLength(3)
  })

  it('counts retries and records failed calls', async () => {
    const spans: Span[] = []
    const recorder = createRecorder((span) => spans.push(span))
    let calls = 0
    const base = new MockLanguageModelV4({
      doGenerate: async () => {
        calls++
        if (calls < 3) {
          throw apiError(429)
        }
        return { content: [{ type: 'text', text: 'ok' }], finishReason, usage, warnings: [] }
      }
    })
    const model = wrapLanguageModel({ model: base, middleware: recorder.middlewareFor('mock:model') })
    await generateText({ model, prompt: 'x', maxRetries: 2 })
    expect(recorder.retries()).toBe(2)
    expect(spans.map((span) => span.error)).toEqual(['status 429', 'status 429', undefined])
  })

  it('records a stream that fails to start', async () => {
    const spans: Span[] = []
    const recorder = createRecorder((span) => spans.push(span))
    const base = new MockLanguageModelV4({
      doStream: async () => {
        throw apiError(400)
      }
    })
    const result = streamText({
      model: wrapLanguageModel({ model: base, middleware: recorder.middlewareFor('mock:model') }),
      prompt: 'x',
      maxRetries: 0,
      onError: () => {}
    })
    await expect(result.text).rejects.toThrow('No output generated')
    expect(recorder.retries()).toBe(0)
    expect(spans[0]?.error).toBe('status 400')
  })
})
