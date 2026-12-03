import { describe, expect, it } from 'vitest'
import { caseSchema } from '~/case.ts'
import { exactMatch, expect as expected, outputContains, outputNotContains, snapshotMatches } from '~/checks.ts'
import type { ScoreContext, TypedTrial } from '~/task.ts'

const ctx = {} as ScoreContext

const labels = (testCase: { expected?: unknown }) => (testCase.expected ?? {}) as Record<string, unknown>

const trial = (output: unknown) => ({ output }) as TypedTrial<unknown>

const testCase = (labels?: unknown) =>
  caseSchema.parse({ id: 'c', input: 'x', ...(labels === undefined ? {} : { expected: labels }) })

describe('exactMatch', () => {
  it('compares values structurally', () => {
    expect(exactMatch({ a: [1, 2] }, { a: [1, 2] })).toBe(true)
    expect(exactMatch({ a: 1 }, { a: '1' })).toBe(false)
  })
})

describe('expect', () => {
  it('passes when the named value matches the label', async () => {
    const scores = await expected('topic').run(trial({ topic: 'billing' }), testCase({ topic: 'billing' }), ctx)
    expect(scores).toEqual([{ name: 'topic', pass: true, source: { kind: 'code' } }])
  })

  it('fails when the named value differs or is missing', async () => {
    const topic = expected('topic')
    expect((await topic.run(trial({ topic: 'other' }), testCase({ topic: 'billing' }), ctx))[0]?.pass).toBe(false)
    expect((await topic.run(trial(undefined), testCase({ topic: 'billing' }), ctx))[0]?.pass).toBe(false)
  })

  it('skips when the label is missing', async () => {
    const topic = expected('topic')
    expect((await topic.run(trial({ topic: 'billing' }), testCase({ sentiment: 'neutral' }), ctx))[0]?.skipped).toBe(
      true
    )
    expect((await topic.run(trial({}), testCase(), ctx))[0]?.skipped).toBe(true)
    expect((await topic.run(trial({ topic: 'Paris' }), testCase('Paris'), ctx))[0]?.skipped).toBe(true)
  })

  it('compares the whole output with the whole expected value without a name', async () => {
    const whole = expected()
    expect(whole.name).toBe('expected')
    expect((await whole.run(trial('Paris'), testCase('Paris'), ctx))[0]?.pass).toBe(true)
    expect((await whole.run(trial('Lyon'), testCase('Paris'), ctx))[0]?.pass).toBe(false)
    expect((await whole.run(trial(['A', 'B']), testCase(['A', 'B']), ctx))[0]?.pass).toBe(true)
    expect((await whole.run(trial('A'), testCase(['A', 'B']), ctx))[0]?.pass).toBe(false)
    expect((await whole.run(trial({ a: 1 }), testCase({ a: 1 }), ctx))[0]?.pass).toBe(true)
    expect((await whole.run(trial('Paris'), testCase(), ctx))[0]?.skipped).toBe(true)
  })

  it('takes a custom scorer and the common options', async () => {
    const caseless = expected('topic', {
      scorer: (actual, wanted) => String(actual).toLowerCase() === String(wanted),
      name: 'topic-any-case',
      group: 'outcome'
    })
    expect(caseless).toMatchObject({ name: 'topic-any-case', group: 'outcome' })
    expect((await caseless.run(trial({ topic: 'BILLING' }), testCase({ topic: 'billing' }), ctx))[0]?.pass).toBe(true)
  })
})

describe('output text checks', () => {
  it('searches strings and serialized objects', async () => {
    const refund = outputContains('refund')
    expect(refund.name).toBe('contains:refund')
    expect((await refund.run(trial('a refund'), testCase(), ctx))[0]?.pass).toBe(true)
    expect((await refund.run(trial({ refund: 1 }), testCase(), ctx))[0]?.pass).toBe(true)
    expect((await refund.run(trial(undefined), testCase(), ctx))[0]?.pass).toBe(false)
  })

  it('passes outputNotContains when the text is absent', async () => {
    const noSorry = outputNotContains('sorry', { name: 'no-sorry', group: 'tone' })
    expect(noSorry).toMatchObject({ name: 'no-sorry', group: 'tone' })
    expect((await noSorry.run(trial('done'), testCase(), ctx))[0]?.pass).toBe(true)
    expect((await noSorry.run(trial('sorry'), testCase(), ctx))[0]?.pass).toBe(false)
  })

  it('needs every text in a list and names the ones that fail', async () => {
    const contains = outputContains(['refund', 'order'])
    expect(contains.name).toBe('contains:refund,order')
    expect((await contains.run(trial('refund order'), testCase(), ctx))[0]?.pass).toBe(true)
    expect((await contains.run(trial('refund'), testCase(), ctx))[0]).toMatchObject({
      pass: false,
      reasoning: 'missing order'
    })
    expect((await outputNotContains(['sorry', 'oops']).run(trial('oops'), testCase(), ctx))[0]).toMatchObject({
      pass: false,
      reasoning: 'contains oops'
    })
  })

  it('matches regular expressions, alone or mixed with texts', async () => {
    const refunded = outputContains(/refund(ed)?/i)
    expect(refunded.name).toBe('contains:/refund(ed)?/i')
    expect((await refunded.run(trial('REFUNDED today'), testCase(), ctx))[0]?.pass).toBe(true)
    expect((await refunded.run(trial('shipped'), testCase(), ctx))[0]).toMatchObject({
      pass: false,
      reasoning: 'missing /refund(ed)?/i'
    })
    const mixed = outputNotContains(['sorry', /apologi[sz]e/i])
    expect((await mixed.run(trial('We Apologize'), testCase(), ctx))[0]).toMatchObject({
      pass: false,
      reasoning: 'contains /apologi[sz]e/i'
    })
    const global = outputContains(/order/g)
    expect((await global.run(trial('order A-1'), testCase(), ctx))[0]?.pass).toBe(true)
    expect((await global.run(trial('order A-2'), testCase(), ctx))[0]?.pass).toBe(true)
  })

  it('reads texts from the case and skips cases without them', async () => {
    const mentions = outputContains((testCase) => labels(testCase)['mentions'] as string[] | undefined)
    expect(mentions.name).toBe('contains')
    expect((await mentions.run(trial('A-1'), testCase({ mentions: ['A-1'] }), ctx))[0]?.pass).toBe(true)
    expect((await mentions.run(trial('A-1'), testCase({ mentions: ['A-2'] }), ctx))[0]?.pass).toBe(false)
    expect((await mentions.run(trial('A-1'), testCase(), ctx))[0]?.skipped).toBe(true)
    expect((await mentions.run(trial('A-1'), testCase({ mentions: [] }), ctx))[0]?.skipped).toBe(true)
  })

  it('rejects an empty list', () => {
    expect(() => outputContains([])).toThrow('contains needs at least one value')
  })
})

describe('snapshotMatches', () => {
  const stored = (inline: unknown) =>
    ({ snapshots: [{ name: 'final', hash: 'h', bytes: 1, inline }] }) as unknown as TypedTrial<unknown>
  const final = { 'A-1': { status: 'refunded', total: 10 }, 'A-2': { status: 'shipped', total: 5 } }

  it('matches the snapshot against expected partially', async () => {
    const check = snapshotMatches('final')
    const pass = await check.run(stored(final), testCase({ final: { 'A-1': { status: 'refunded' } } }), ctx)
    expect(pass).toEqual([
      { name: 'snapshot:final', pass: true, evidence: { snapshots: ['final'] }, source: { kind: 'code' } }
    ])
    const fail = await check.run(stored(final), testCase({ final: { 'A-2': { status: 'refunded' } } }), ctx)
    expect(fail[0]).toMatchObject({ pass: false, reasoning: 'final.A-2.status: expected "refunded", got "shipped"' })
  })

  it('names every difference, missing keys and array lengths', async () => {
    const check = snapshotMatches('final')
    const [score] = await check.run(
      stored({ orders: [{ id: 'A-1' }], note: 'x' }),
      testCase({ final: { orders: [{ id: 'A-1' }, { id: 'A-2' }], refund: { id: 'R-1' } } }),
      ctx
    )
    expect(score?.reasoning).toBe(
      'final.orders: expected 2 items, got 1; final.refund: expected an object, got nothing'
    )
  })

  it('compares arrays by length and position', async () => {
    const check = snapshotMatches('final')
    expect((await check.run(stored([{ a: 1, b: 2 }]), testCase({ final: [{ a: 1 }] }), ctx))[0]?.pass).toBe(true)
    expect((await check.run(stored([{ a: 1 }, { a: 2 }]), testCase({ final: [{ a: 1 }] }), ctx))[0]?.pass).toBe(false)
    expect((await check.run(stored({ 0: { a: 1 } }), testCase({ final: [{ a: 1 }] }), ctx))[0]?.pass).toBe(false)
  })

  it('skips without a label and fails without the snapshot', async () => {
    const check = snapshotMatches('final')
    expect((await check.run(stored(final), testCase(), ctx))[0]?.skipped).toBe(true)
    const missing = await check.run({ snapshots: [] } as unknown as TypedTrial<unknown>, testCase({ final: {} }), ctx)
    expect(missing[0]).toMatchObject({ pass: false, reasoning: "the trial has no 'final' snapshot" })
  })

  it('uses a predicate when given one', async () => {
    const check = snapshotMatches('final', (value) => Object.keys(value as object).length === 2)
    expect((await check.run(stored(final), testCase(), ctx))[0]?.pass).toBe(true)
  })
})
