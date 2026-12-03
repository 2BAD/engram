import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { commandVariant } from '~/command-variant.ts'
import type { TrialContext } from '~/variant.ts'
import type { Span } from '~/trial.ts'

const fixtures = join(resolve(import.meta.dirname, '..'), 'fixtures', 'command')

const context = (spans: Span[] = [], extra: Partial<TrialContext<unknown>> = {}): TrialContext<unknown> => ({
  input: { name: 'Ada' },
  seed: 7,
  now: () => 0,
  id: () => 'id',
  signal: new AbortController().signal,
  model: () => {
    throw new Error('unused')
  },
  record: (span) => spans.push(span),
  audit: () => {},
  snapshot: () => {},
  stop: () => {},
  ...extra
})

const node = (mode: string) => commandVariant({ cmd: ['node', join(fixtures, 'variant.mjs'), mode] })

const once = async (variant: ReturnType<typeof commandVariant>, ctx: TrialContext<unknown>) => {
  const session = await variant.start(ctx)
  try {
    return await session.send(ctx.input)
  } finally {
    await session.close()
  }
}

describe('commandVariant', () => {
  it('sends later turns the history and the new message', async () => {
    const session = await node('turns').start(context())
    expect(await session.send({ name: 'Ada' })).toEqual({ output: { turn: '0', stdin: { name: 'Ada' } } })
    expect(await session.send('and now?')).toEqual({
      output: {
        turn: '1',
        stdin: {
          history: [{ user: { name: 'Ada' }, reply: { turn: '0', stdin: { name: 'Ada' } } }],
          message: 'and now?'
        }
      }
    })
  })

  it('sends the input on stdin and reads the output and the OTLP trace', async () => {
    const spans: Span[] = []
    expect(await once(node('greet'), context(spans))).toEqual({
      output: { greeting: 'Hello, Ada', seed: '7' }
    })
    expect(spans.filter((span) => span.kind === 'model').map((span) => span.name)).toEqual([
      'anthropic:claude-haiku-5-5',
      'anthropic:claude-haiku-5-5'
    ])
    expect(spans.find((span) => span.kind === 'tool')?.name).toBe('get_order')
  })

  it('reads compressed protobuf traces and attaches message events to their spans', async () => {
    const spans: Span[] = []
    await once(node('python'), context(spans))
    const models = spans.filter((span) => span.kind === 'model')
    expect(models.map((span) => [span.name, span.usage?.output])).toEqual([
      ['openai:gpt-5-mini', 25],
      ['openai:gpt-5-mini', 11]
    ])
    expect(models[1]?.output).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'Order A-1 has been shipped.' }], finish_reason: 'stop' }
    ])
  })

  it('tells the variant where to send traces and logs, and to record message content', async () => {
    const env = commandVariant({ cmd: ['node', '-e', 'console.log(JSON.stringify(process.env))'] })
    const { output } = (await once(env, context())) as { output: Record<string, string> }
    expect(output['OTEL_EXPORTER_OTLP_TRACES_ENDPOINT']).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]+\/v1\/traces$/)
    expect(output['OTEL_EXPORTER_OTLP_LOGS_ENDPOINT']).toMatch(/\/v1\/logs$/)
    expect(output['OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT']).toBe('true')
  })

  it('passes fixtures as a file', async () => {
    const reply = await once(node('fixtures'), context([], { fixtures: { orders: [1, 2] } }))
    expect(reply.output).toEqual({ orders: [1, 2] })
  })

  it('keeps the partial trace and stderr of a variant that exits with an error', async () => {
    const spans: Span[] = []
    await expect(once(node('crash'), context(spans))).rejects.toThrow('variant exited with code 4\ncannot greet')
    expect(spans.filter((span) => span.kind === 'model')).toHaveLength(2)
  })

  it('rejects stdout that is not one JSON document', async () => {
    await expect(once(node('not-json'), context())).rejects.toThrow(
      'variant stdout is not one JSON document: hello there'
    )
    await expect(once(node('silent'), context())).rejects.toThrow('variant wrote nothing to stdout')
  })

  it('fails a trial whose variant sends OTLP that cannot be read', async () => {
    await expect(once(node('bad-otlp'), context())).rejects.toThrow('the variant sent OTLP that engram cannot read')
  })

  it('reports a command that cannot start', async () => {
    await expect(once(commandVariant({ cmd: ['engram-no-such-command'] }), context())).rejects.toThrow('ENOENT')
  })

  it('describes itself by its command unless told otherwise', () => {
    expect(node('x').describe?.().runtime?.name).toContain('variant.mjs x')
    const described = commandVariant({ cmd: ['agent'], describe: () => ({ runtime: { name: 'custom' } }) })
    expect(described.describe?.().runtime?.name).toBe('custom')
  })
})
