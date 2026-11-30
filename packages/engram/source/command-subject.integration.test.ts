import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { commandSubject } from '~/command-subject.ts'
import type { TrialContext } from '~/subject.ts'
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

const node = (mode: string) => commandSubject({ cmd: ['node', join(fixtures, 'subject.mjs'), mode] })

const once = async (subject: ReturnType<typeof commandSubject>, ctx: TrialContext<unknown>) => {
  const session = await subject.start(ctx)
  try {
    return await session.send(ctx.input)
  } finally {
    await session.close()
  }
}

describe('commandSubject', () => {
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

  it('sends the input on stdin and reads the output and trace', async () => {
    const spans: Span[] = []
    expect(await once(node('greet'), context(spans))).toEqual({
      output: { greeting: 'Hello, Ada', seed: '7' }
    })
    expect(spans).toMatchObject([{ kind: 'event', name: 'greet' }])
  })

  it('passes fixtures as a file', async () => {
    const reply = await once(node('fixtures'), context([], { fixtures: { orders: [1, 2] } }))
    expect(reply.output).toEqual({ orders: [1, 2] })
  })

  it('keeps the partial trace and stderr of a subject that exits with an error', async () => {
    const spans: Span[] = []
    await expect(once(node('crash'), context(spans))).rejects.toThrow('subject exited with code 4\ncannot greet')
    expect(spans.map((span) => span.name)).toEqual(['before-crash'])
  })

  it('rejects stdout that is not one JSON document', async () => {
    await expect(once(node('not-json'), context())).rejects.toThrow(
      'subject stdout is not one JSON document: hello there'
    )
    await expect(once(node('silent'), context())).rejects.toThrow('subject wrote nothing to stdout')
  })

  it('rejects invalid trace lines', async () => {
    await expect(once(node('bad-span'), context())).rejects.toThrow('ENGRAM_TRACE line 1 is not a valid span')
  })

  it('reports a command that cannot start', async () => {
    await expect(once(commandSubject({ cmd: ['engram-no-such-command'] }), context())).rejects.toThrow('ENOENT')
  })

  it('describes itself by its command unless told otherwise', () => {
    expect(node('x').describe().runtime.name).toContain('subject.mjs x')
    const described = commandSubject({
      cmd: ['agent'],
      describe: () => ({ runtime: { name: 'custom' }, models: [], prompts: {}, tools: [], components: [], limits: {} })
    })
    expect(described.describe().runtime.name).toBe('custom')
  })
})
