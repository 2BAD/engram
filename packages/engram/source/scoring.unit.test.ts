import { describe, expect, it } from 'vitest'
import { type Case, caseSchema } from '~/case.ts'
import type { Score } from '~/score.ts'
import { orderChecks, scoreTrial, trialVerdict } from '~/scoring.ts'
import type { Check, ScoreContext, TypedTrial } from '~/task.ts'

const ctx = {} as ScoreContext

const source = { kind: 'code' } as const
const testCase = caseSchema.parse({ id: 'c', input: 'x' })
const trial = { output: 'ok' } as TypedTrial<unknown>

const fixed = (
  name: string,
  pass: boolean | undefined,
  extra: Partial<Check<Case, unknown>> = {}
): Check<Case, unknown> => ({
  name,
  run: () => [{ name: 'ignored', ...(pass === undefined ? { skipped: true } : { pass }), source }],
  ...extra
})

describe('orderChecks', () => {
  it('puts needed checks first', () => {
    const order = orderChecks([fixed('judge', true, { needs: ['parses'] }), fixed('parses', true)])
    expect(order.map((check) => check.name)).toEqual(['parses', 'judge'])
  })

  it('rejects unknown, cyclic and duplicate checks', () => {
    expect(() => orderChecks([fixed('a', true, { needs: ['missing'] })])).toThrow("needs unknown check 'missing'")
    expect(() => orderChecks([fixed('a', true, { needs: ['b'] }), fixed('b', true, { needs: ['a'] })])).toThrow(
      'check dependency cycle: a -> b -> a'
    )
    expect(() => orderChecks([fixed('a', true), fixed('a', false)])).toThrow('check names must be unique')
  })
})

describe('scoreTrial', () => {
  it('names every score after its check', async () => {
    const scores = await scoreTrial([fixed('tone', true)], trial, testCase, ctx)
    expect(scores).toEqual([{ name: 'tone', pass: true, source }])
  })

  it('skips a check whose needed check did not pass', async () => {
    let judged = false
    const judge: Check<Case, unknown> = {
      name: 'judge',
      needs: ['parses'],
      run: () => {
        judged = true
        return []
      }
    }
    const scores = await scoreTrial([judge, fixed('parses', false)], trial, testCase, ctx)
    expect(judged).toBe(false)
    expect(scores[1]).toMatchObject({ name: 'judge', skipped: true, reasoning: "needs 'parses' to pass" })
  })

  it('turns a value into pass or fail with a threshold', async () => {
    const valued = (value: number, extra: Partial<Score> = {}): Check<Case, unknown> => ({
      name: 'similarity',
      threshold: 0.7,
      run: () => [{ name: 'similarity', value, source, ...extra }]
    })
    expect(await scoreTrial([valued(0.7)], trial, testCase, ctx)).toEqual([
      { name: 'similarity', value: 0.7, pass: true, source }
    ])
    expect((await scoreTrial([valued(0.4)], trial, testCase, ctx))[0]?.pass).toBe(false)
    expect((await scoreTrial([valued(0.4, { pass: true })], trial, testCase, ctx))[0]?.pass).toBe(true)
    const unthresholded: Check<Case, unknown> = { name: 'raw', run: () => [{ name: 'raw', value: 0.9, source }] }
    expect((await scoreTrial([unthresholded], trial, testCase, ctx))[0]).not.toHaveProperty('pass')
  })

  it('records a thrown check as an error score', async () => {
    const broken: Check<Case, unknown> = {
      name: 'broken',
      run: () => {
        throw new Error('bad regex')
      }
    }
    expect(await scoreTrial([broken], trial, testCase, ctx)).toEqual([{ name: 'broken', error: 'bad regex', source }])
  })
})

describe('trialVerdict', () => {
  const score = (name: string, fields: Partial<Score>): Score => ({ name, source, ...fields })

  it('passes when every required check passes', () => {
    const checks = [fixed('a', true), fixed('b', true)]
    expect(trialVerdict(checks, [score('a', { pass: true }), score('b', { pass: true })])).toBe('pass')
  })

  it('fails on any failing required score, even next to an error', () => {
    const checks = [fixed('a', true), fixed('b', true)]
    expect(trialVerdict(checks, [score('a', { pass: false }), score('b', { error: 'x' })])).toBe('fail')
  })

  it('reports an error instead of a failure when a required check errored', () => {
    expect(trialVerdict([fixed('a', true)], [score('a', { error: 'parse failure' })])).toBe('error')
  })

  it('ignores skipped and informational scores', () => {
    const checks = [fixed('a', true), fixed('b', true)]
    expect(trialVerdict(checks, [score('a', { pass: true }), score('b', { skipped: true })])).toBe('pass')
    expect(trialVerdict(checks, [score('a', { label: 'polite' })])).toBe('skipped')
  })

  it('treats span checks as diagnostic unless required', () => {
    const span = fixed('step', true, { target: { spans: () => true } })
    expect(trialVerdict([span], [score('step', { pass: false })])).toBe('skipped')
    const requiredSpan = fixed('step', true, { target: { spans: () => true }, required: true })
    expect(trialVerdict([requiredSpan], [score('step', { pass: false })])).toBe('fail')
  })

  it('ignores optional checks', () => {
    const checks = [fixed('a', true), fixed('b', true, { required: false })]
    expect(trialVerdict(checks, [score('a', { pass: true }), score('b', { pass: false })])).toBe('pass')
  })
})
