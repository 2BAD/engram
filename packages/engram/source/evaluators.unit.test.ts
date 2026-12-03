import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { caseSchema } from '~/case.ts'
import { classifier, ensemble, judge } from '~/evaluators.ts'
import type { Score } from '~/score.ts'
import type { Check, ScoreContext, TypedTrial } from '~/task.ts'

const usage = {
  inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 100, text: 100, reasoning: 0 }
}
const finishReason = { unified: 'stop', raw: 'stop' } as const

const judgeModel = (verdict: string, calls: { prompt: unknown }[] = []) =>
  new MockLanguageModelV4({
    doGenerate: async (options) => {
      calls.push({ prompt: options.prompt })
      return {
        content: [{ type: 'text' as const, text: JSON.stringify({ reasoning: 'because', verdict }) }],
        finishReason,
        usage,
        warnings: []
      }
    }
  })

const decisionModel = (choice: string, probabilities: Record<string, number>) => ({
  specificationVersion: 'v4' as const,
  provider: 'mock',
  modelId: 'decider',
  supportedQuestionTypes: ['choice' as const],
  doDecide: async () => ({
    answers: { verdict: { type: 'choice' as const, choice, probabilities } },
    usage: { inputTokens: 500, outputTokens: 1 },
    warnings: []
  })
})

const context = (
  models: Record<string, ReturnType<typeof judgeModel>>,
  decider = decisionModel('polite', { polite: 0.95, rude: 0.05 })
) => {
  const store = new Map<string, unknown>()
  const ctx: ScoreContext = {
    model: (id) => {
      const model = models[id]
      if (model === undefined) {
        throw new Error(`no model ${id}`)
      }
      return model
    },
    decisionModel: () => decider,
    cost: (id, tokens) => (id === 'mock:judge' ? (tokens.input * 1 + tokens.output * 5) / 1e6 : undefined),
    cache: {
      get: async (key) => store.get(key),
      set: async (key, value) => {
        store.set(key, value)
      }
    }
  }
  return { ctx, store }
}

const testCase = caseSchema.parse({ id: 'c', input: 'refund please', rubric: 'Reply is polite.' })
const trial = {
  output: 'Sure, refunded.',
  trace: [
    { id: 's1', kind: 'tool', name: 'refund', startMs: 0, endMs: 1 },
    { id: 's2', kind: 'tool', name: 'lookup', startMs: 0, endMs: 1 }
  ]
} as unknown as TypedTrial<unknown>

describe('judge', () => {
  it('returns a binary verdict with reasoning and cost, then serves repeats from the cache', async () => {
    const calls: { prompt: unknown }[] = []
    const { ctx } = context({ 'mock:judge': judgeModel('pass', calls) })
    const check = judge({ name: 'polite', model: 'mock:judge', rubric: 'Reply is polite.' })
    const [first] = await check.run(trial, testCase, ctx)
    expect(first).toEqual({
      name: 'polite',
      label: 'pass',
      pass: true,
      reasoning: 'because',
      source: { kind: 'judge', model: 'mock:judge', cached: false, costUsd: 0.0015 }
    })
    const [second] = await check.run(trial, testCase, ctx)
    expect(second?.source).toEqual({ kind: 'judge', model: 'mock:judge', cached: true, costUsd: 0.0015 })
    expect(calls).toHaveLength(1)
    expect(JSON.stringify(calls[0]?.prompt)).toContain('Reply is polite.')
  })

  it('takes the rubric from the case and skips cases without one', async () => {
    const { ctx } = context({ 'mock:judge': judgeModel('fail') })
    const check = judge({
      name: 'rubric',
      model: 'mock:judge',
      rubric: (entry) => (typeof entry.rubric === 'string' ? entry.rubric : undefined)
    })
    expect((await check.run(trial, testCase, ctx))[0]).toMatchObject({ pass: false, label: 'fail' })
    const bare = caseSchema.parse({ id: 'd', input: 'x' })
    expect((await check.run(trial, bare, ctx))[0]).toMatchObject({ skipped: true })
  })

  it('returns a label from a closed set and passes only on pass labels', async () => {
    const { ctx } = context({ 'mock:judge': judgeModel('partial') })
    const labelled = judge({ name: 'quality', model: 'mock:judge', rubric: 'r', labels: ['good', 'partial', 'bad'] })
    expect((await labelled.run(trial, testCase, ctx))[0]).toMatchObject({ label: 'partial' })
    expect((await labelled.run(trial, testCase, ctx))[0]?.pass).toBeUndefined()
    const gated = judge({
      name: 'quality',
      model: 'mock:judge',
      rubric: 'r',
      labels: ['good', 'partial', 'bad'],
      passLabels: ['good', 'partial']
    })
    expect((await gated.run(trial, testCase, ctx))[0]?.pass).toBe(true)
  })

  it('scores a verdict outside the label set as an error, not a failure', async () => {
    const { ctx } = context({ 'mock:judge': judgeModel('maybe') })
    const [score] = await judge({ name: 'polite', model: 'mock:judge', rubric: 'r' }).run(trial, testCase, ctx)
    expect(score?.error).toBeDefined()
    expect(score?.pass).toBeUndefined()
  })

  it('judges each turn with its own target', async () => {
    const { ctx } = context({ 'mock:judge': judgeModel('pass') })
    const conversation = {
      ...trial,
      turns: [
        { index: 0, user: 'hi', reply: 'hello' },
        { index: 1, user: 'refund', reply: 'done' }
      ]
    } as unknown as TypedTrial<unknown>
    const check = judge({ name: 'polite', model: 'mock:judge', rubric: 'r', turns: {} })
    expect(check.target).toBeUndefined()
    expect(await check.run(conversation, testCase, ctx)).toMatchObject([
      { pass: true, target: { turn: 0 } },
      { pass: true, target: { turn: 1 } }
    ])
  })

  it('judges each matching span and marks itself diagnostic', async () => {
    const { ctx } = context({ 'mock:judge': judgeModel('pass') })
    const check = judge({
      name: 'tool-use',
      model: 'mock:judge',
      rubric: 'r',
      spans: { filter: (span) => span.name === 'refund' }
    })
    expect(typeof check.target).toBe('object')
    expect(await check.run(trial, testCase, ctx)).toMatchObject([
      { target: { spanId: 's1' }, evidence: { spanIds: ['s1'] } }
    ])
  })
})

describe('classifier', () => {
  it('returns the label with probabilities and confidence', async () => {
    const { ctx } = context({})
    const check = classifier({
      name: 'tone',
      model: 'mock:decider',
      labels: { polite: null, rude: null },
      passLabels: ['polite']
    })
    expect((await check.run(trial, testCase, ctx))[0]).toEqual({
      name: 'tone',
      label: 'polite',
      probs: { polite: 0.95, rude: 0.05 },
      confidence: 0.95,
      pass: true,
      source: { kind: 'classifier', model: 'mock:decider', cached: false }
    })
    expect((await check.run(trial, testCase, ctx))[0]?.source.cached).toBe(true)
  })

  it('reports a failing decision model as an error', async () => {
    const { ctx } = context({})
    const broken: ScoreContext = {
      ...ctx,
      decisionModel: () => {
        throw new Error('classifiers need models')
      }
    }
    const [score] = await classifier({ name: 'tone', model: 'x', labels: { a: null } }).run(trial, testCase, broken)
    expect(score).toMatchObject({ error: 'classifiers need models' })
  })
})

const fixed = (score: Partial<Score>): Check<typeof testCase, unknown> => ({
  name: 'fixed',
  run: () => [{ name: 'fixed', source: { kind: 'code' }, ...score }]
})

describe('ensemble', () => {
  const { ctx } = context({})
  const members = [fixed({ pass: true }), fixed({ pass: false }), fixed({ pass: true })]

  it('combines member verdicts by rule', async () => {
    expect((await ensemble({ name: 'vote', rule: 'majority' }, members).run(trial, testCase, ctx))[0]).toMatchObject({
      pass: true,
      value: 2 / 3
    })
    expect((await ensemble({ name: 'vote', rule: 'all' }, members).run(trial, testCase, ctx))[0]?.pass).toBe(false)
    expect((await ensemble({ name: 'vote', rule: 'any' }, members).run(trial, testCase, ctx))[0]?.pass).toBe(true)
  })

  it('decides pass or fail only when every member does or when asked to', () => {
    const polite = judge({ name: 'polite', model: 'mock:judge', rubric: 'Reply is polite.' })
    const tone = classifier({ name: 'tone', model: 'mock:decider', labels: { polite: null, rude: null } })
    expect([polite.required, tone.required]).toEqual([false, false])
    expect(judge({ name: 'polite', model: 'mock:judge', rubric: 'x', required: true }).required).toBe(true)
    expect(ensemble({ name: 'vote', rule: 'all' }, members).required).toBe(true)
    expect(ensemble({ name: 'vote', rule: 'all' }, [...members, polite]).required).toBe(false)
    expect(ensemble({ name: 'vote', rule: 'all', required: true }, [polite]).required).toBe(true)
  })

  it('skips when no member decided', async () => {
    const [score] = await ensemble({ name: 'vote', rule: 'majority' }, [
      fixed({ skipped: true }),
      fixed({ error: 'x' })
    ]).run(trial, testCase, ctx)
    expect(score).toMatchObject({ skipped: true })
  })
})
