import { z } from 'zod'
import type { Usage } from '~/trial.ts'

const ratesSchema = z.object({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  cacheRead: z.number().nonnegative().optional(),
  cacheWrite: z.number().nonnegative().optional()
})

export const priceSchema = ratesSchema.extend({
  tiers: z.array(ratesSchema.extend({ above: z.int().positive() })).optional()
})

export type Price = z.infer<typeof priceSchema>

export const pricesSchema = z.record(z.string(), priceSchema)

export type Prices = z.infer<typeof pricesSchema>

export const costOf = (price: Price | undefined, usage: Usage): number | undefined => {
  if (price === undefined) {
    return undefined
  }
  const prompt = usage.input + usage.cacheRead + usage.cacheWrite
  const tier = (price.tiers ?? [])
    .filter((candidate) => prompt > candidate.above)
    .toSorted((a, b) => b.above - a.above)[0]
  const rates = tier ?? price
  const total =
    usage.input * rates.input +
    usage.output * rates.output +
    usage.cacheRead * (rates.cacheRead ?? rates.input) +
    usage.cacheWrite * (rates.cacheWrite ?? rates.input)
  return total / 1_000_000
}
