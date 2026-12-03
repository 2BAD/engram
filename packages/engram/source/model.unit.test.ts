import { APICallError, generateText, RetryError, streamText, tool, wrapLanguageModel } from 'ai'
import { convertArrayToReadableStream, MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createCompactor, createRecorder, expandSpans, isInfraError, normalizeUsage } from '~/model.ts'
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
  it('records each call as GenAI messages with the system prompt, tools and request parameters', async () => {
    const spans: Span[] = []
    const recorder = createRecorder((span) => spans.push(span))
    const base = new MockLanguageModelV4({
      modelId: 'mock-model',
      doGenerate: {
        content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'lookup', input: '{"id":"A-1"}' }],
        finishReason: { unified: 'tool-calls', raw: 'tool_use' },
        usage,
        warnings: []
      }
    })
    const model = wrapLanguageModel({ model: base, middleware: recorder.middlewareFor('mock:model') })
    await generateText({
      model,
      system: 'Be brief.',
      prompt: 'Where is A-1?',
      temperature: 0.2,
      tools: { lookup: tool({ description: 'Look up an order.', inputSchema: z.object({ id: z.string() }) }) }
    })
    expect(spans).toHaveLength(1)
    expect(spans[0]).toMatchObject({
      kind: 'model',
      name: 'mock:model',
      usage: { input: 20, cacheRead: 80 },
      input: [{ role: 'user', parts: [{ type: 'text', content: 'Where is A-1?' }] }],
      output: [
        {
          role: 'assistant',
          parts: [{ type: 'tool_call', id: 'c1', name: 'lookup', arguments: { id: 'A-1' } }],
          finish_reason: 'tool_call'
        }
      ],
      attributes: {
        'gen_ai.request.temperature': 0.2,
        'gen_ai.system_instructions': [{ type: 'text', content: 'Be brief.' }],
        'gen_ai.tool.definitions': [{ type: 'function', name: 'lookup', description: 'Look up an order.' }]
      }
    })
  })

  it('records streamed calls when the stream finishes', async () => {
    const spans: Span[] = []
    const recorder = createRecorder((span) => spans.push(span))
    const base = new MockLanguageModelV4({
      doStream: {
        stream: convertArrayToReadableStream([
          { type: 'stream-start', warnings: [] },
          { type: 'reasoning-start', id: 'r' },
          { type: 'reasoning-delta', id: 'r', delta: '' },
          { type: 'reasoning-end', id: 'r' },
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: 'hel' },
          { type: 'text-delta', id: 't', delta: 'lo' },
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
    expect(spans[0]?.output).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'hello' }], finish_reason: 'stop' }
    ])
  })

  it('converts files, reasoning, tool calls and tool results in the prompt and the output', async () => {
    const spans: Span[] = []
    const recorder = createRecorder((span) => spans.push(span))
    const base = new MockLanguageModelV4({
      supportedUrls: { 'application/pdf': [/^https:\/\//] },
      doGenerate: {
        content: [
          { type: 'reasoning', text: 'The order is open.' },
          { type: 'text', text: 'Refunded.' },
          { type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'AQID' } }
        ],
        finishReason,
        usage,
        warnings: []
      }
    })
    await generateText({
      model: wrapLanguageModel({ model: base, middleware: recorder.middlewareFor('mock:model') }),
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Refund this.' },
            { type: 'file', data: new Uint8Array([1, 2, 3]), mediaType: 'image/png' },
            { type: 'file', data: new URL('https://example.com/receipt.pdf'), mediaType: 'application/pdf' },
            { type: 'file', data: { type: 'text', text: 'order A-1' }, mediaType: 'text/plain' }
          ]
        },
        {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'Look it up first.' },
            { type: 'tool-call', toolCallId: 'c1', toolName: 'lookup', input: { id: 'A-1' } }
          ]
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'c1',
              toolName: 'lookup',
              output: { type: 'json', value: { status: 'open' } }
            }
          ]
        }
      ]
    })
    expect(spans[0]?.input).toEqual([
      {
        role: 'user',
        parts: [
          { type: 'text', content: 'Refund this.' },
          { type: 'blob', mime_type: 'image/png', content: 'AQID' },
          { type: 'uri', mime_type: 'application/pdf', uri: 'https://example.com/receipt.pdf' },
          { type: 'blob', mime_type: 'text/plain', content: 'order A-1' }
        ]
      },
      {
        role: 'assistant',
        parts: [
          { type: 'reasoning', content: 'Look it up first.' },
          { type: 'tool_call', id: 'c1', name: 'lookup', arguments: { id: 'A-1' } }
        ]
      },
      { role: 'tool', parts: [{ type: 'tool_call_response', id: 'c1', response: { status: 'open' } }] }
    ])
    expect(spans[0]?.output).toEqual([
      {
        role: 'assistant',
        parts: [
          { type: 'reasoning', content: 'The order is open.' },
          { type: 'text', content: 'Refunded.' },
          { type: 'blob', mime_type: 'image/png', content: 'AQID' }
        ],
        finish_reason: 'stop'
      }
    ])
  })

  it('records tool calls from a stream', async () => {
    const spans: Span[] = []
    const recorder = createRecorder((span) => spans.push(span))
    const base = new MockLanguageModelV4({
      doStream: {
        stream: convertArrayToReadableStream([
          { type: 'stream-start', warnings: [] },
          { type: 'tool-call', toolCallId: 'c1', toolName: 'lookup', input: '{"id":"A-1"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_use' }, usage }
        ])
      }
    })
    const result = streamText({
      model: wrapLanguageModel({ model: base, middleware: recorder.middlewareFor('mock:model') }),
      prompt: 'x',
      tools: { lookup: tool({ inputSchema: z.object({ id: z.string() }) }) }
    })
    await result.consumeStream()
    expect(spans[0]?.output).toEqual([
      {
        role: 'assistant',
        parts: [{ type: 'tool_call', id: 'c1', name: 'lookup', arguments: { id: 'A-1' } }],
        finish_reason: 'tool_call'
      }
    ])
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

describe('createCompactor', () => {
  const call = (messages: string[], system = 'Be brief.'): Span => ({
    id: messages.join(),
    kind: 'model',
    name: 'mock:model',
    startMs: 0,
    endMs: 1,
    input: messages.map((text) => ({ role: 'user', parts: [{ type: 'text', content: text }] })),
    attributes: { 'gen_ai.system_instructions': [{ type: 'text', content: system }], 'gen_ai.request.seed': 1 }
  })

  it('keeps only new messages and changed instructions of each model', () => {
    const compact = createCompactor()
    const first = compact(call(['a']))
    const second = compact(call(['a', 'b']))
    const third = compact(call(['a', 'b', 'c'], 'Be thorough.'))
    expect(first.input).toEqual({ keep: 0, messages: [{ role: 'user', parts: [{ type: 'text', content: 'a' }] }] })
    expect(second.input).toEqual({ keep: 1, messages: [{ role: 'user', parts: [{ type: 'text', content: 'b' }] }] })
    expect(second.attributes).toEqual({ 'gen_ai.request.seed': 1 })
    expect(third.attributes?.['gen_ai.system_instructions']).toEqual([{ type: 'text', content: 'Be thorough.' }])
  })

  it('expands compacted spans back to full messages and instructions', () => {
    const compact = createCompactor()
    const original = [call(['a']), call(['a', 'b']), call(['a', 'b', 'c'], 'Be thorough.')]
    expect(expandSpans(original.map(compact))).toEqual(original)
  })

  it('leaves other spans and other models alone', () => {
    const compact = createCompactor()
    compact(call(['a']))
    expect(compact({ ...call(['a']), name: 'mock:other' }).input).toMatchObject({ keep: 0 })
    const tool: Span = { id: 't', kind: 'tool', name: 'lookup', startMs: 0, endMs: 1, input: ['x'] }
    expect(compact(tool)).toBe(tool)
  })
})
