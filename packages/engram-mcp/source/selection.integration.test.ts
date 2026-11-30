import { join, resolve } from 'node:path'
import type { AuditRecord, TrialContext } from '@2bad/engram'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { approximateTokens, toolSelectionSubject } from '~/selection.ts'

const server = {
  command: 'node',
  args: [join(resolve(import.meta.dirname, '..'), 'fixtures', 'server.mjs')],
  name: 'orders'
}

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 }
}
const finishReason = { unified: 'stop', raw: 'stop' } as const

const model = (content: unknown[], seen: unknown[] = []) =>
  new MockLanguageModelV4({
    doGenerate: async (options) => {
      seen.push(options.tools)
      return { content: content as never, finishReason, usage, warnings: [] }
    }
  })

const run = async (subject: ReturnType<typeof toolSelectionSubject>, languageModel: MockLanguageModelV4) => {
  const snapshots: Record<string, unknown> = {}
  const audit: AuditRecord[] = []
  const ctx: TrialContext<{ request: string }> = {
    input: { request: 'refund order o1' },
    seed: 0,
    now: () => 0,
    id: () => 'id',
    signal: new AbortController().signal,
    model: () => languageModel,
    record: () => {},
    audit: (record) => audit.push(record),
    snapshot: (name, value) => {
      snapshots[name] = value
    },
    stop: () => {}
  }
  const session = await subject.start(ctx)
  const reply = await session.send(ctx.input)
  await session.close()
  return { output: reply.output, snapshots, audit }
}

describe('toolSelectionSubject', () => {
  it('returns the tool the model chose without running it', async () => {
    const seen: unknown[] = []
    const chosen = model(
      [{ type: 'tool-call', toolCallId: 'c1', toolName: 'refund_order', input: JSON.stringify({ id: 'o1' }) }],
      seen
    )
    const subject = toolSelectionSubject({
      server,
      model: 'mock:selector',
      descriptions: { refund_order: 'Return money for an order.' }
    })
    const { output, snapshots, audit } = await run(subject, chosen)
    expect(output).toEqual({ tool: 'refund_order', args: { id: 'o1' } })
    expect(audit).toEqual([])
    const offered = seen[0] as { name: string; description: string }[]
    expect(offered.map((entry) => entry.name)).toEqual(['search_orders', 'refund_order', 'delete_customer'])
    expect(offered[1]?.description).toBe('Return money for an order.')
    expect(snapshots['tools/list']).toMatchObject({ approximateTokens: expect.any(Number) })
  })

  it('answers none when the model calls no tool', async () => {
    const subject = toolSelectionSubject({ server, model: 'mock:selector' })
    expect((await run(subject, model([{ type: 'text', text: 'no tool fits' }]))).output).toEqual({
      tool: 'none',
      args: {}
    })
  })

  it('describes its model, prompt and description overrides', () => {
    const subject = toolSelectionSubject({ server, model: 'a:b', system: 'pick', descriptions: { x: 'y' } })
    expect(subject.describe()).toMatchObject({
      models: [{ role: 'selector', id: 'a:b' }],
      prompts: { system: 'pick' },
      components: [{ kind: 'tool-descriptions' }]
    })
    expect(toolSelectionSubject({ server, model: 'a:b' }).describe().components).toEqual([])
  })

  it('approximates tokens from serialized size', () => {
    expect(approximateTokens({ a: 'abcd' })).toBe(3)
  })
})
