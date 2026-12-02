import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Span } from '~/trial.ts'
import { decodeOtlp, genAiSpans, type OtlpBatch, observedConfig, parseOtlpJson } from '~/otel.ts'

const fixtures = resolve(import.meta.dirname, '../fixtures/otel')

const load = (name: string, extension = '.pb'): OtlpBatch => {
  const dir = join(fixtures, name)
  const batches = readdirSync(dir)
    .filter((file) => file.endsWith(extension))
    .toSorted()
    .map((file) =>
      decodeOtlp(
        readFileSync(join(dir, file)),
        extension === '.json' ? 'application/json' : 'application/x-protobuf',
        file.startsWith('logs') ? 'logs' : 'traces'
      )
    )
  return { spans: batches.flatMap((batch) => batch.spans), events: batches.flatMap((batch) => batch.events) }
}

const models = (name: string) => genAiSpans(load(name)).filter((span) => span.kind === 'model')

describe('parseOtlpJson', () => {
  it('decodes attributes, times, parents and errors', () => {
    const batch = parseOtlpJson({
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'shop' } }] },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: 't1',
                  spanId: 's1',
                  parentSpanId: '',
                  name: 'chat',
                  startTimeUnixNano: '1700000000123456789',
                  endTimeUnixNano: 1_700_000_000_500_000_000,
                  attributes: [
                    { key: 'text', value: { stringValue: 'hi' } },
                    { key: 'tokens', value: { intValue: '42' } },
                    { key: 'ratio', value: { doubleValue: 0.5 } },
                    { key: 'flag', value: { boolValue: true } },
                    { key: 'list', value: { arrayValue: { values: [{ stringValue: 'a' }, { intValue: '1' }] } } },
                    { key: 'map', value: { kvlistValue: { values: [{ key: 'k', value: { stringValue: 'v' } }] } } },
                    { key: 'empty', value: {} },
                    { key: 'bytes', value: { bytesValue: 'AQID' } },
                    { key: 'missing' }
                  ],
                  status: { code: 2, message: 'boom' }
                }
              ]
            }
          ]
        }
      ]
    })
    expect(batch).toEqual({
      spans: [
        {
          traceId: 't1',
          spanId: 's1',
          name: 'chat',
          startMs: 1_700_000_000_123,
          endMs: 1_700_000_000_500,
          attributes: {
            text: 'hi',
            tokens: 42,
            ratio: 0.5,
            flag: true,
            list: ['a', 1],
            map: { k: 'v' },
            empty: undefined,
            bytes: 'AQID',
            missing: undefined
          },
          resource: { 'service.name': 'shop' },
          error: 'boom'
        }
      ],
      events: []
    })
  })

  it('rejects documents that are neither traces nor logs', () => {
    expect(() => parseOtlpJson({ spans: [] })).toThrow('not an OTLP traces or logs request')
  })
})

describe('decodeOtlp', () => {
  it('decodes protobuf and JSON requests of the same exporter to the same span tree', () => {
    const shape = (extension: string) =>
      genAiSpans(load('ai-sdk', extension)).map((span) => [span.kind, span.name, span.parentId?.length])
    expect(shape('.pb')).toEqual(shape('.json'))
    expect(genAiSpans(load('ai-sdk'))[0]?.id).toMatch(/^[0-9a-f]{16}$/)
  })

  it('decodes log records with their span ids and bodies', () => {
    const { events } = load('python-openai-v2')
    expect(events.map((event) => event.name)).toContain('gen_ai.choice')
    expect(events.every((event) => event.spanId !== undefined && /^[0-9a-f]{16}$/.test(event.spanId))).toBe(true)
  })
})

describe('genAiSpans', () => {
  it('maps model, tool, agent and component spans and counts usage only on model calls', () => {
    const spans = genAiSpans(load('ai-sdk'))
    expect(spans.map((span) => [span.kind, span.name])).toEqual([
      ['component', 'chat turn'],
      ['agent', 'invoke_agent claude-haiku-5-5'],
      ['component', 'step 1'],
      ['model', 'anthropic:claude-haiku-5-5'],
      ['tool', 'get_order'],
      ['component', 'step 2'],
      ['model', 'anthropic:claude-haiku-5-5']
    ])
    expect(spans.filter((span) => span.usage !== undefined).map((span) => span.usage)).toEqual([
      { input: 420, output: 49, cacheRead: 0, cacheWrite: 0 },
      { input: 484, output: 14, cacheRead: 0, cacheWrite: 0 }
    ])
    expect(spans[4]).toMatchObject({ input: { id: 'A-1' }, output: { status: 'shipped' } })
    expect(spans[3]?.attributes).toMatchObject({
      'gen_ai.request.temperature': 0,
      'gen_ai.system_instructions': [{ type: 'text', content: 'You are a support agent. Use tools.' }]
    })
  })

  it('attaches message events to their model span', () => {
    const [first, second] = models('python-openai-v2')
    expect(first).toMatchObject({
      name: 'openai:gpt-5-mini',
      input: [{ role: 'user', parts: [{ type: 'text', content: 'What is the status of order A-1?' }] }],
      output: [{ role: 'assistant', parts: [{ type: 'tool_call', name: 'get_order', arguments: { id: 'A-1' } }] }],
      attributes: { 'gen_ai.system_instructions': [{ type: 'text', content: 'You are a support agent. Use tools.' }] }
    })
    expect(second?.input).toContainEqual({
      role: 'tool',
      parts: [{ type: 'tool_call_response', id: expect.any(String), response: { status: 'shipped' } }]
    })
    expect(second?.output).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'Order A-1 has been shipped.' }], finish_reason: 'stop' }
    ])
  })

  it('merges two spans of one model call and keeps the one with content', () => {
    const spans = models('python-anthropic-openllmetry')
    expect(spans).toHaveLength(2)
    expect(spans.every((span) => Array.isArray(span.input))).toBe(true)
    expect(spans.map((span) => span.usage)).toEqual([
      { input: 386, output: 49, cacheRead: 0, cacheWrite: 0 },
      { input: 450, output: 14, cacheRead: 0, cacheWrite: 0 }
    ])
  })

  it('keeps the MCP attributes of a tool call', () => {
    const [tool] = genAiSpans({
      spans: [
        {
          traceId: 't',
          spanId: 's',
          name: 'tools/call get_order',
          startMs: 0,
          endMs: 1,
          resource: {},
          attributes: {
            'gen_ai.operation.name': 'execute_tool',
            'gen_ai.tool.name': 'get_order',
            'mcp.method.name': 'tools/call',
            'mcp.session.id': 'session-1',
            'network.transport': 'pipe'
          }
        }
      ],
      events: []
    })
    expect(tool).toMatchObject({
      kind: 'tool',
      name: 'get_order',
      attributes: { 'mcp.method.name': 'tools/call', 'mcp.session.id': 'session-1' }
    })
    expect(tool?.attributes).not.toHaveProperty('network.transport')
  })

  it('reads the cache write attribute under either name', () => {
    expect(models('claude-agent-sdk').map((span) => span.usage)).toContainEqual({
      input: 2,
      output: 115,
      cacheRead: 0,
      cacheWrite: 22_860
    })
  })
})

describe('observedConfig', () => {
  it('lists tools that were called without a definition, sorted by name', () => {
    const tool = (name: string): Span => ({ id: name, kind: 'tool', name, startMs: 0, endMs: 1 })
    expect(observedConfig([tool('refund'), tool('lookup')]).tools).toEqual([
      { name: 'lookup', definition: {} },
      { name: 'refund', definition: {} }
    ])
  })

  it('collects models, the system prompt and tool definitions', () => {
    expect(observedConfig(genAiSpans(load('ai-sdk')))).toEqual({
      models: [{ id: 'anthropic:claude-haiku-5-5', params: { temperature: 0 } }],
      prompts: { system: 'You are a support agent. Use tools.' },
      tools: [
        {
          name: 'get_order',
          definition: expect.objectContaining({ name: 'get_order', description: 'Look up an order by id.' })
        }
      ]
    })
  })
})
