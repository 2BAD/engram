import { describe, expect, it } from 'vitest'
import {
  type CaseOutcome,
  minimumDetectableEffect,
  pairedCompare,
  passAllK,
  passAnyK,
  passRateInterval,
  quantiles,
  random,
  reliability,
  unpairedCompare
} from '~/stats.ts'

const outcome = (passes: number, trials: number, caseId = 'c'): CaseOutcome => ({ caseId, passes, trials })

const simulate = (next: () => number, rates: number[], k: number): CaseOutcome[] =>
  rates.map((p, index) => ({
    caseId: `c${index}`,
    trials: k,
    passes: Array.from({ length: k }, () => (next() < p ? 1 : 0)).reduce<number>((sum, value) => sum + value, 0)
  }))

describe('pass^k and pass@k', () => {
  it('uses the unbiased estimators', () => {
    expect(passAllK(3, 5, 2)).toBeCloseTo(3 / 10)
    expect(passAnyK(3, 5, 2)).toBeCloseTo(1 - 1 / 10)
    expect(passAllK(5, 5, 3)).toBe(1)
    expect(passAllK(2, 5, 3)).toBe(0)
    expect(passAnyK(0, 5, 3)).toBe(0)
    expect(passAllK(2, 2, 3)).toBeUndefined()
  })
})

describe('passRateInterval', () => {
  it('uses Wilson for one trial per case', () => {
    const interval = passRateInterval([...Array.from({ length: 8 }, () => outcome(1, 1)), outcome(0, 1), outcome(0, 1)])
    expect(interval).toMatchObject({ estimate: 0.8, method: 'wilson' })
    expect(interval?.low).toBeCloseTo(0.49, 2)
    expect(interval?.high).toBeCloseTo(0.943, 2)
  })

  it('uses a t interval on case rates for few repeated cases', () => {
    const interval = passRateInterval([outcome(3, 3), outcome(2, 3), outcome(1, 3), outcome(3, 3)])
    expect(interval?.method).toBe('t')
    expect(interval?.estimate).toBeCloseTo(0.75)
    expect(interval?.high).toBeLessThanOrEqual(1)
  })

  it('bootstraps cases when there are enough, keeping repeats together', () => {
    const outcomes = simulate(
      random(1),
      Array.from({ length: 60 }, () => 0.7),
      3
    )
    const interval = passRateInterval(outcomes, 7)
    expect(interval?.method).toBe('bootstrap')
    expect(interval?.low).toBeLessThan(interval?.estimate ?? 0)
    expect(passRateInterval(outcomes, 7)).toEqual(interval)
  })

  it('falls back to Wilson over cases when every case passed every repeat', () => {
    const interval = passRateInterval(Array.from({ length: 6 }, () => outcome(2, 2)))
    expect(interval).toMatchObject({ estimate: 1, high: 1, method: 'wilson' })
    expect(interval?.low).toBeCloseTo(0.61, 2)
  })

  it('returns nothing without decided trials and a point for one case', () => {
    expect(passRateInterval([outcome(0, 0)])).toBeUndefined()
    expect(passRateInterval([outcome(1, 2)])).toEqual({ estimate: 0.5, low: 0.5, high: 0.5, method: 't' })
  })
})

describe('reliability', () => {
  it('reports pass^k, consistency, flaky cases and repeat variance', () => {
    const result = reliability([outcome(3, 3), outcome(0, 3), outcome(2, 3)], 3)
    expect(result).toMatchObject({ cases: 3, trials: 9, flaky: 1 })
    expect(result?.passAt1).toBeCloseTo(5 / 9)
    expect(result?.passAllK).toBeCloseTo(1 / 3)
    expect(result?.passAnyK).toBeCloseTo(2 / 3)
    expect(result?.consistency).toBeCloseTo((1 + 1 + 2 / 3) / 3)
  })

  it('attributes variance to repeats or to cases', () => {
    expect(reliability([outcome(1, 2), outcome(1, 2)], 2)?.repeatVarianceShare).toBeCloseTo(1)
    expect(reliability([outcome(2, 2), outcome(0, 2)], 2)?.repeatVarianceShare).toBeCloseTo(0)
    expect(reliability([outcome(1, 1)], 1)).not.toHaveProperty('passAllK')
    expect(reliability([], 1)).toBeUndefined()
  })
})

describe('pairedCompare', () => {
  it('runs an exact sign-flip test on per-case deltas', () => {
    const pairs = Array.from({ length: 5 }, (_, index) => ({
      baseline: outcome(0, 1, `c${index}`),
      candidate: outcome(1, 1, `c${index}`)
    }))
    const result = pairedCompare([...pairs, { baseline: outcome(1, 1), candidate: outcome(1, 1) }])
    expect(result?.pValue).toBeCloseTo(2 / 32)
    expect(result?.delta.estimate).toBeCloseTo(5 / 6)
    expect(result?.cases).toBe(6)
  })

  it('returns p = 1 when nothing changed', () => {
    expect(pairedCompare([{ baseline: outcome(1, 2), candidate: outcome(1, 2) }])?.pValue).toBe(1)
    expect(pairedCompare([])).toBeUndefined()
  })

  it('keeps the false positive rate of A/A comparisons near 5%', () => {
    const next = random(42)
    const runs = 300
    let positives = 0
    for (let run = 0; run < runs; run++) {
      const rates = Array.from({ length: 40 }, () => next())
      const baseline = simulate(next, rates, 3)
      const candidate = simulate(next, rates, 3)
      const result = pairedCompare(
        baseline.map((entry, index) => ({ baseline: entry, candidate: candidate[index] as CaseOutcome })),
        run
      )
      positives += (result?.pValue ?? 1) < 0.05 ? 1 : 0
    }
    expect(positives / runs).toBeGreaterThan(0.02)
    expect(positives / runs).toBeLessThan(0.08)
  })

  it('detects a seeded regression of 20 points on 50 cases with k = 3', () => {
    const next = random(7)
    let detected = 0
    for (let run = 0; run < 50; run++) {
      const rates = Array.from({ length: 50 }, () => 0.6 + 0.35 * next())
      const baseline = simulate(next, rates, 3)
      const candidate = simulate(
        next,
        rates.map((p) => p - 0.2),
        3
      )
      const result = pairedCompare(
        baseline.map((entry, index) => ({ baseline: entry, candidate: candidate[index] as CaseOutcome })),
        run
      )
      detected += (result?.pValue ?? 1) < 0.05 && (result?.delta.high ?? 0) < 0 ? 1 : 0
    }
    expect(detected / 50).toBeGreaterThan(0.9)
  })
})

describe('helpers', () => {
  it('computes minimum detectable effect and quantiles', () => {
    expect(minimumDetectableEffect(0.05)).toBeCloseTo(0.14)
    expect(quantiles([5, 1, 3, 2, 4])).toEqual({ p50: 3, p90: 5, p99: 5, max: 5 })
    expect(quantiles([])).toBeUndefined()
  })

  it('produces the same random sequence for the same seed', () => {
    const first = random(3)
    const second = random(3)
    expect([first(), first()]).toEqual([second(), second()])
  })
})

describe('unpairedCompare', () => {
  it('matches the Newcombe hybrid score interval for a difference of proportions', () => {
    const result = unpairedCompare([outcome(48, 80, 'b')], [outcome(56, 70, 'a')])
    expect(result?.paired).toBe(false)
    expect(result?.delta.estimate).toBeCloseTo(0.2, 6)
    expect(result?.delta.low).toBeCloseTo(0.0524, 3)
    expect(result?.delta.high).toBeCloseTo(0.3339, 3)
    expect(result?.pValue).toBeCloseTo(0.0081, 3)
    expect(result?.delta.method).toBe('newcombe')
  })

  it('reports no difference for equal rates and nothing for an empty side', () => {
    expect(unpairedCompare([outcome(3, 4)], [outcome(6, 8)])?.pValue).toBe(1)
    expect(unpairedCompare([], [outcome(1, 1)])).toBeUndefined()
  })
})
