import type { Span, TrialContext } from '@2bad/engram'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fromTraces } from '~/from-traces.ts'

const recorded = resolve(import.meta.dirname, '../../../reference/tool-agent/traces')

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'engram-traces-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

type Attributes = Record<string, string | number>

const otlpSpan = (traceId: string, spanId: string, name: string, attributes: Attributes, parent?: string) => ({
  traceId,
  spanId,
  ...(parent === undefined ? {} : { parentSpanId: parent }),
  name,
  startTimeUnixNano: String(
    1_700_000_000_000_000_000 + Number.parseInt(spanId.replace(/\D/g, '') || '0', 10) * 1_000_000
  ),
  endTimeUnixNano: String(1_700_000_000_000_000_000 + 900_000_000),
  attributes: Object.entries(attributes).map(([key, value]) => ({
    key,
    value: typeof value === 'number' ? { intValue: value } : { stringValue: value }
  }))
})

const messages = (role: string, text: string) => JSON.stringify([{ role, parts: [{ type: 'text', content: text }] }])

const turn = (traceId: string, user: string, reply: string, conversation?: string) => [
  otlpSpan(
    traceId,
    `${traceId}-1`,
    'request',
    conversation === undefined ? {} : { 'gen_ai.conversation.id': conversation }
  ),
  otlpSpan(
    traceId,
    `${traceId}-2`,
    'invoke_agent',
    {
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.input.messages': messages('user', user),
      'gen_ai.output.messages': messages('assistant', reply)
    },
    `${traceId}-1`
  ),
  otlpSpan(
    traceId,
    `${traceId}-3`,
    'chat small',
    {
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'acme',
      'gen_ai.request.model': 'small',
      'gen_ai.system_instructions': JSON.stringify([{ type: 'text', content: 'Be helpful.' }]),
      'gen_ai.tool.definitions': JSON.stringify([{ type: 'function', name: 'lookup' }]),
      'gen_ai.input.messages': messages('user', user),
      'gen_ai.output.messages': messages('assistant', reply),
      'gen_ai.usage.input_tokens': 100,
      'gen_ai.usage.output_tokens': 10,
      'gen_ai.usage.cache_read.input_tokens': 30,
      'gen_ai.usage.cache_creation.input_tokens': 20
    },
    `${traceId}-2`
  ),
  otlpSpan(
    traceId,
    `${traceId}-4`,
    'execute_tool lookup',
    {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'lookup',
      'gen_ai.tool.call.arguments': '{"id":"A-1"}',
      'gen_ai.tool.call.result': '{"ok":true}'
    },
    `${traceId}-2`
  )
]

const write = async (spans: unknown[]): Promise<string> => {
  const file = join(root, 'traces.json')
  await writeFile(
    file,
    JSON.stringify({
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: 'shop' } },
              { key: 'service.version', value: { stringValue: '2.0' } }
            ]
          },
          scopeSpans: [{ spans }]
        }
      ]
    })
  )
  return file
}

const context = (fixtures: Record<string, unknown> | undefined, spans: Span[]) =>
  ({
    ...(fixtures === undefined ? {} : { fixtures }),
    record: (span: Span) => {
      spans.push(span)
    }
  }) as unknown as TrialContext<string>

describe('fromTraces', () => {
  it('turns single traces and conversations into cases with a script', async () => {
    const file = await write([
      ...turn('a', 'Where is A-1?', 'It shipped.'),
      ...turn('b', 'Refund please.', 'Which order?', 'conv-1'),
      ...turn('c', "It's B-2.", 'Refunded.', 'conv-1')
    ])
    const { cases, skipped } = await fromTraces({ files: [file], name: 'production' }).suite.load()
    expect(skipped).toBeUndefined()
    const byId = cases.toSorted((left, right) => ((left as { id: string }).id < (right as { id: string }).id ? -1 : 1))
    expect(byId).toEqual([
      expect.objectContaining({ id: 'a', input: 'Where is A-1?', tags: ['traces'], origin: 'imported' }),
      expect.objectContaining({
        id: expect.stringMatching(/^conversation-[0-9a-f]{16}$/),
        input: 'Refund please.',
        scenario: { script: ["It's B-2."], maxTurns: 2 }
      })
    ])
  })

  it('maps GenAI spans to model, tool, agent and component spans', async () => {
    const file = await write(turn('a', 'hi', 'hello'))
    const traces = fromTraces({ files: [file] })
    const [testCase] = (await traces.suite.load()).cases as { fixtures: Record<string, unknown> }[]
    const spans: Span[] = []
    const session = await traces.subject.start(context(testCase?.fixtures, spans))
    expect(await session.send('hi')).toEqual({ output: 'hello', done: true })
    expect(spans.map((span) => [span.kind, span.name, span.parentId])).toEqual([
      ['component', 'request', undefined],
      ['agent', 'invoke_agent', 'a-1'],
      ['model', 'acme:small', 'a-2'],
      ['tool', 'lookup', 'a-2']
    ])
    expect(spans[2]?.usage).toEqual({ input: 50, output: 10, cacheRead: 30, cacheWrite: 20 })
    expect(spans[3]).toMatchObject({ input: { id: 'A-1' }, output: { ok: true } })
    expect(spans[2]?.attributes).toEqual({
      'gen_ai.system_instructions': [{ type: 'text', content: 'Be helpful.' }],
      'gen_ai.tool.definitions': [{ type: 'function', name: 'lookup' }]
    })
    expect(traces.subject.describe?.()).toEqual({ runtime: { name: 'shop', version: '2.0' } })
  })

  it('skips and counts incomplete traces, broken conversations and traces without a GenAI call', async () => {
    const file = await write([
      ...turn('a', 'hi', 'hello'),
      ...turn('b', 'Refund please.', 'Which order?', 'conv-1').filter((span) => span.spanId !== 'b-2'),
      ...turn('c', "It's B-2.", 'Refunded.', 'conv-1'),
      otlpSpan('d', 'd-1', 'health check', {})
    ])
    const { cases, skipped } = await fromTraces({ files: [file] }).suite.load()
    expect(cases.map((testCase) => (testCase as { id: string }).id)).toEqual(['a'])
    expect(skipped).toEqual({
      'incomplete traces': 1,
      'conversations with an incomplete trace': 1,
      'traces without a GenAI call': 1
    })
  })

  it('samples by a hash of the trace id, limits and redacts before anything is stored', async () => {
    const ids = Array.from({ length: 40 }, (_, index) => `t${index}`)
    const file = await write(ids.flatMap((id) => turn(id, `mail me at ${id}@example.com`, 'ok')))
    const sampled = async (sample: number) =>
      (await fromTraces({ files: [file], sample }).suite.load()).cases.map(
        (testCase) => (testCase as { id: string }).id
      )
    const half = await sampled(0.5)
    expect(half.length).toBeGreaterThan(10)
    expect(half.length).toBeLessThan(30)
    expect(await sampled(0.5)).toEqual(half)
    expect((await sampled(0.25)).every((id) => half.includes(id))).toBe(true)
    const limited = await fromTraces({ files: [file], limit: 3 }).suite.load()
    expect(limited.cases).toHaveLength(3)
    const redacted = fromTraces({ files: [file], limit: 1, redact: (text) => text.replaceAll(/\S+@\S+/g, '<email>') })
    expect(JSON.stringify(await redacted.suite.load())).not.toContain('@example.com')
    expect(() => fromTraces({ files: [file], sample: 0 })).toThrow('sample is a fraction between 0 and 1')
  })

  it('replays turn by turn, maps the output and fails like the recorded call', async () => {
    const failing = turn('b', 'Refund please.', '', 'conv-1')
    const file = await write([
      ...turn('a', 'Refund please.', 'Which order?', 'conv-1'),
      ...failing.map((span, index) =>
        index === 0 ? { ...span, status: { code: 2, message: 'provider overloaded' } } : span
      )
    ])
    const traces = fromTraces({ files: [file], output: (reply) => ({ text: reply }) })
    const [testCase] = (await traces.suite.load()).cases as { fixtures: Record<string, unknown> }[]
    const session = await traces.subject.start(context(testCase?.fixtures, []))
    expect(await session.send('Refund please.')).toEqual({ output: { text: 'Which order?' }, done: false })
    await expect(session.send('more')).rejects.toThrow('provider overloaded')
    await expect(session.send('again')).rejects.toThrow('the recorded conversation has no more turns')
    await expect(traces.subject.start(context(undefined, []))).rejects.toThrow(
      'the trace replay subject only runs cases from fromTraces'
    )
  })

  it('reads message events from log files next to the traces', async () => {
    const chat = otlpSpan('e', 'e-1', 'chat small', {
      'gen_ai.operation.name': 'chat',
      'gen_ai.system': 'acme',
      'gen_ai.request.model': 'small'
    })
    const event = (name: string, body: unknown) => ({
      eventName: name,
      traceId: 'e',
      spanId: 'e-1',
      timeUnixNano: '1700000000000000000',
      body: {
        kvlistValue: {
          values: Object.entries(body as object).map(([key, value]) => ({ key, value: { stringValue: value } }))
        }
      }
    })
    const logs = join(root, 'logs.json')
    await writeFile(
      logs,
      JSON.stringify({
        resourceLogs: [
          {
            scopeLogs: [
              {
                logRecords: [
                  event('gen_ai.user.message', { content: 'Where is E-1?' }),
                  {
                    ...event('gen_ai.choice', { finish_reason: 'stop' }),
                    body: {
                      kvlistValue: {
                        values: [
                          {
                            key: 'message',
                            value: {
                              kvlistValue: { values: [{ key: 'content', value: { stringValue: 'It shipped.' } }] }
                            }
                          }
                        ]
                      }
                    }
                  }
                ]
              }
            ]
          }
        ]
      })
    )
    const traces = fromTraces({ files: [await write([chat]), logs] })
    const [testCase] = (await traces.suite.load()).cases as { input: string; fixtures: Record<string, unknown> }[]
    expect(testCase?.input).toBe('Where is E-1?')
    const session = await traces.subject.start(context(testCase?.fixtures, []))
    expect(await session.send('Where is E-1?')).toEqual({ output: 'It shipped.', done: true })
  })

  it('reads traces recorded from AI SDK telemetry', async () => {
    const traces = fromTraces({ files: [recorded] })
    const { cases } = await traces.suite.load()
    expect(cases).toHaveLength(4)
    expect(
      cases.map((testCase) => (testCase as { scenario?: { maxTurns: number } }).scenario?.maxTurns ?? 1).toSorted()
    ).toEqual([1, 2, 2, 2])
    expect(traces.subject.describe?.()).toEqual({ runtime: { name: 'shop-support', version: '1.4.0' } })
  })
})
