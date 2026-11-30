import { describe, expect, it } from 'vitest'
import { costOf } from '~/pricing.ts'

const usage = { input: 1000, output: 200, cacheRead: 4000, cacheWrite: 1000 }

describe('costOf', () => {
  it('prices each token bucket per million tokens', () => {
    const price = { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }
    expect(costOf(price, usage)).toBeCloseTo((1000 * 1 + 200 * 5 + 4000 * 0.1 + 1000 * 1.25) / 1e6)
  })

  it('charges cache tokens at the input price when no cache price is given', () => {
    expect(costOf({ input: 2, output: 0 }, usage)).toBeCloseTo((6000 * 2) / 1e6)
  })

  it('uses the highest tier the prompt size exceeds', () => {
    const price = {
      input: 1,
      output: 1,
      tiers: [
        { above: 5000, input: 2, output: 2 },
        { above: 100_000, input: 9, output: 9 }
      ]
    }
    expect(costOf(price, usage)).toBeCloseTo(((1000 + 4000 + 1000) * 2 + 200 * 2) / 1e6)
    expect(costOf(price, { ...usage, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo((1000 + 200) / 1e6)
  })

  it('returns undefined for unpriced models', () => {
    expect(costOf(undefined, usage)).toBeUndefined()
  })
})
