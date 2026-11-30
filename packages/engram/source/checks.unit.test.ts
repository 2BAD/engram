import { describe, expect, it } from 'vitest'
import { caseSchema } from '~/case.ts'
import { exactMatch, field, outputContains, outputNotContains, snapshotMatches } from '~/checks.ts'
import type { ScoreContext, TypedTrial } from '~/task.ts'

const ctx = {} as ScoreContext

const trial = (output: unknown) => ({ output }) as TypedTrial<unknown>

const testCase = (expected?: Record<string, unknown>) =>
  caseSchema.parse({ id: 'c', input: 'x', ...(expected === undefined ? {} : { expected }) })

describe('exactMatch', () => {
  it('compares values structurally', () => {
    expect(exactMatch({ a: [1, 2] }, { a: [1, 2] })).toBe(true)
    expect(exactMatch({ a: 1 }, { a: '1' })).toBe(false)
  })
})

describe('field', () => {
  it('passes when the field matches the label', async () => {
    const scores = await field('topic').run(trial({ topic: 'billing' }), testCase({ topic: 'billing' }), ctx)
    expect(scores).toEqual([{ name: 'topic', pass: true, source: { kind: 'code' } }])
  })

  it('fails when the field differs or is missing', async () => {
    expect((await field('topic').run(trial({ topic: 'other' }), testCase({ topic: 'billing' }), ctx))[0]?.pass).toBe(
      false
    )
    expect((await field('topic').run(trial(undefined), testCase({ topic: 'billing' }), ctx))[0]?.pass).toBe(false)
  })

  it('skips when the label is missing', async () => {
    const scores = await field('topic').run(trial({ topic: 'billing' }), testCase({ sentiment: 'neutral' }), ctx)
    expect(scores[0]?.skipped).toBe(true)
    expect((await field('topic').run(trial({}), testCase(), ctx))[0]?.skipped).toBe(true)
  })

  it('uses a custom scorer', async () => {
    const caseless = field('topic', (predicted, expected) => String(predicted).toLowerCase() === String(expected))
    expect((await caseless.run(trial({ topic: 'BILLING' }), testCase({ topic: 'billing' }), ctx))[0]?.pass).toBe(true)
  })
})

describe('output text checks', () => {
  it('searches strings and serialized objects', async () => {
    expect((await outputContains('refund', 'refund').run(trial('a refund'), testCase(), ctx))[0]?.pass).toBe(true)
    expect((await outputContains('refund', 'refund').run(trial({ refund: 1 }), testCase(), ctx))[0]?.pass).toBe(true)
    expect((await outputContains('refund', 'refund').run(trial(undefined), testCase(), ctx))[0]?.pass).toBe(false)
  })

  it('passes outputNotContains when the text is absent', async () => {
    expect((await outputNotContains('no-sorry', 'sorry').run(trial('done'), testCase(), ctx))[0]?.pass).toBe(true)
    expect((await outputNotContains('no-sorry', 'sorry').run(trial('sorry'), testCase(), ctx))[0]?.pass).toBe(false)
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
    expect(fail[0]?.pass).toBe(false)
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
