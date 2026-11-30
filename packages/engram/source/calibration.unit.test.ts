import { describe, expect, it } from 'vitest'
import { agreement, correctedPassRate, evaluatorLabel, labelSplit } from '~/calibration.ts'

const pairs = (spec: [string, string, number][]) =>
  spec.flatMap(([human, evaluator, count]) => Array.from({ length: count }, () => ({ human, evaluator })))

describe('agreement', () => {
  it('computes kappa and rates for binary labels', () => {
    const result = agreement(
      pairs([
        ['pass', 'pass', 20],
        ['pass', 'fail', 5],
        ['fail', 'pass', 10],
        ['fail', 'fail', 15]
      ])
    )
    expect(result.n).toBe(50)
    expect(result.agreement).toBeCloseTo(0.7)
    expect(result.kappa).toBeCloseTo(0.4)
    expect(result.truePositiveRate).toBeCloseTo(0.8)
    expect(result.trueNegativeRate).toBeCloseTo(0.6)
    expect(result.confusion).toEqual({ pass: { pass: 20, fail: 5 }, fail: { pass: 10, fail: 15 } })
  })

  it('handles label sets without binary rates', () => {
    const result = agreement(
      pairs([
        ['good', 'good', 3],
        ['bad', 'good', 1]
      ])
    )
    expect(result.truePositiveRate).toBeUndefined()
    expect(result.agreement).toBeCloseTo(0.75)
  })

  it('leaves kappa out when chance agreement is total', () => {
    expect(agreement(pairs([['pass', 'pass', 4]])).kappa).toBeUndefined()
    expect(agreement([]).n).toBe(0)
  })
})

describe('evaluatorLabel', () => {
  it('reads labels, verdicts and gaps', () => {
    const source = { kind: 'judge' } as const
    expect(evaluatorLabel({ name: 'x', label: 'good', source })).toBe('good')
    expect(evaluatorLabel({ name: 'x', pass: false, source })).toBe('fail')
    expect(evaluatorLabel({ name: 'x', skipped: true, source })).toBeUndefined()
    expect(evaluatorLabel({ name: 'x', error: 'e', source })).toBeUndefined()
    expect(evaluatorLabel({ name: 'x', source })).toBeUndefined()
  })
})

describe('labelSplit and correctedPassRate', () => {
  it('puts about a fifth of trials in the test split, the same way every time', () => {
    const splits = Array.from({ length: 1000 }, (_, index) => labelSplit(`trial-${index}`))
    expect(splits.filter((split) => split === 'test').length).toBeGreaterThan(150)
    expect(splits.filter((split) => split === 'test').length).toBeLessThan(250)
    expect(labelSplit('trial-1')).toBe(labelSplit('trial-1'))
  })

  it('corrects an observed pass rate for judge error', () => {
    expect(correctedPassRate(0.6, 0.9, 0.8)).toBeCloseTo((0.6 + 0.8 - 1) / 0.7)
    expect(correctedPassRate(0.5, 0.5, 0.4)).toBeUndefined()
  })
})
