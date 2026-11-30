export type CaseOutcome = { caseId: string; passes: number; trials: number }

export type Interval = {
  estimate: number
  low: number
  high: number
  method: 'wilson' | 't' | 'bootstrap' | 'newcombe'
}

const bootstrapThreshold = 30
const bootstrapResamples = 2000
const exactPermutationLimit = 16
const randomPermutations = 10_000

export const random = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

const choose = (n: number, k: number): number => {
  if (k < 0 || k > n) {
    return 0
  }
  let result = 1
  for (let index = 1; index <= Math.min(k, n - k); index++) {
    result = (result * (n - Math.min(k, n - k) + index)) / index
  }
  return result
}

export const passAllK = (passes: number, trials: number, k: number): number | undefined =>
  k > trials ? undefined : choose(passes, k) / choose(trials, k)

export const passAnyK = (passes: number, trials: number, k: number): number | undefined =>
  k > trials ? undefined : 1 - choose(trials - passes, k) / choose(trials, k)

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length

const variance = (values: number[]): number => {
  const center = mean(values)
  return values.reduce((sum, value) => sum + (value - center) ** 2, 0) / (values.length - 1)
}

const tTable = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11,
  2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042
]

const tQuantile = (degrees: number): number => tTable[degrees - 1] ?? 1.96

const clamp = (value: number): number => Math.min(1, Math.max(0, value))

export const rate = (outcome: CaseOutcome): number => outcome.passes / outcome.trials

const wilson = (passes: number, trials: number): Interval => {
  const z = 1.96
  const p = passes / trials
  const center = (p + (z * z) / (2 * trials)) / (1 + (z * z) / trials)
  const half = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / (1 + (z * z) / trials)
  return {
    estimate: p,
    low: passes === 0 ? 0 : clamp(center - half),
    high: passes === trials ? 1 : clamp(center + half),
    method: 'wilson'
  }
}

const percentile = (sorted: number[], fraction: number): number =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(fraction * sorted.length)))] ?? 0

const meanInterval = (values: number[], seed: number, bounded: boolean): Interval => {
  const estimate = mean(values)
  const fit = bounded ? clamp : (value: number) => value
  if (values.length < 2) {
    return { estimate, low: fit(estimate), high: fit(estimate), method: 't' }
  }
  if (values.length < bootstrapThreshold) {
    const half = tQuantile(values.length - 1) * Math.sqrt(variance(values) / values.length)
    return { estimate, low: fit(estimate - half), high: fit(estimate + half), method: 't' }
  }
  const next = random(seed)
  const means = Array.from({ length: bootstrapResamples }, () =>
    mean(values.map(() => values[Math.floor(next() * values.length)] as number))
  ).toSorted((left, right) => left - right)
  return { estimate, low: fit(percentile(means, 0.025)), high: fit(percentile(means, 0.975)), method: 'bootstrap' }
}

export const passRateInterval = (outcomes: CaseOutcome[], seed = 0): Interval | undefined => {
  const decided = outcomes.filter((outcome) => outcome.trials > 0)
  if (decided.length === 0) {
    return undefined
  }
  if (decided.every((outcome) => outcome.trials === 1)) {
    return wilson(
      decided.reduce((sum, outcome) => sum + outcome.passes, 0),
      decided.length
    )
  }
  const rates = decided.map(rate)
  if (rates.every((value) => value === 1) || rates.every((value) => value === 0)) {
    return wilson(rates[0] === 1 ? rates.length : 0, rates.length)
  }
  return meanInterval(rates, seed, true)
}

export const standardError = (values: number[]): number =>
  values.length < 2 ? Number.NaN : Math.sqrt(variance(values) / values.length)

const adjustedStandardError = (rates: number[]): number => {
  const adjusted = (rates.reduce((sum, value) => sum + value, 0) + 2) / (rates.length + 4)
  return Math.sqrt((adjusted * (1 - adjusted)) / rates.length)
}

export const passRateStandardError = (outcomes: CaseOutcome[]): number => {
  const rates = outcomes.filter((outcome) => outcome.trials > 0).map(rate)
  const p = mean(rates)
  const observed = outcomes.every((outcome) => outcome.trials === 1)
    ? Math.sqrt((p * (1 - p)) / rates.length)
    : standardError(rates)
  return observed > 0 ? observed : adjustedStandardError(rates)
}

export const minimumDetectableEffect = (standardErrorOfDifference: number): number => 2.8 * standardErrorOfDifference

export type Reliability = {
  cases: number
  trials: number
  passAt1: number
  passAllK?: number
  passAnyK?: number
  consistency: number
  flaky: number
  repeatVarianceShare?: number
}

export const reliability = (outcomes: CaseOutcome[], k: number): Reliability | undefined => {
  const decided = outcomes.filter((outcome) => outcome.trials > 0)
  if (decided.length === 0) {
    return undefined
  }
  const allK = decided.map((outcome) => passAllK(outcome.passes, outcome.trials, k))
  const anyK = decided.map((outcome) => passAnyK(outcome.passes, outcome.trials, k))
  const trials = decided.reduce((sum, outcome) => sum + outcome.trials, 0)
  const pooled = decided.reduce((sum, outcome) => sum + outcome.passes, 0) / trials
  const total = pooled * (1 - pooled)
  const within =
    decided.reduce((sum, outcome) => sum + outcome.trials * rate(outcome) * (1 - rate(outcome)), 0) / trials
  const repeated = decided.some((outcome) => outcome.trials > 1)
  return {
    cases: decided.length,
    trials,
    passAt1: mean(decided.map(rate)),
    ...(k > 1 && allK.every((value) => value !== undefined) ? { passAllK: mean(allK as number[]) } : {}),
    ...(k > 1 && anyK.every((value) => value !== undefined) ? { passAnyK: mean(anyK as number[]) } : {}),
    consistency: mean(decided.map((outcome) => Math.max(rate(outcome), 1 - rate(outcome)))),
    flaky: decided.filter((outcome) => outcome.passes > 0 && outcome.passes < outcome.trials).length,
    ...(repeated && total > 0 ? { repeatVarianceShare: within / total } : {})
  }
}

const signFlipPValue = (deltas: number[], seed: number): number => {
  const nonzero = deltas.filter((delta) => delta !== 0)
  if (nonzero.length === 0) {
    return 1
  }
  const observed = Math.abs(nonzero.reduce((sum, delta) => sum + delta, 0))
  const tolerance = 1e-12
  if (nonzero.length <= exactPermutationLimit) {
    let extreme = 0
    const total = 2 ** nonzero.length
    for (let mask = 0; mask < total; mask++) {
      let sum = 0
      for (const [index, delta] of nonzero.entries()) {
        sum += (mask >> index) & 1 ? -delta : delta
      }
      if (Math.abs(sum) >= observed - tolerance) {
        extreme++
      }
    }
    return extreme / total
  }
  const next = random(seed)
  let extreme = 0
  for (let draw = 0; draw < randomPermutations; draw++) {
    const sum = nonzero.reduce((total, delta) => total + (next() < 0.5 ? -delta : delta), 0)
    if (Math.abs(sum) >= observed - tolerance) {
      extreme++
    }
  }
  return (extreme + 1) / (randomPermutations + 1)
}

export type PairedComparison = {
  paired: boolean
  cases: number
  baseline: number
  candidate: number
  delta: Interval
  pValue: number
  minimumDetectableEffect: number
}

export const pairedCompare = (
  pairs: { baseline: CaseOutcome; candidate: CaseOutcome }[],
  seed = 0
): PairedComparison | undefined => {
  const usable = pairs.filter((pair) => pair.baseline.trials > 0 && pair.candidate.trials > 0)
  if (usable.length === 0) {
    return undefined
  }
  const deltas = usable.map((pair) => rate(pair.candidate) - rate(pair.baseline))
  return {
    paired: true,
    cases: usable.length,
    baseline: mean(usable.map((pair) => rate(pair.baseline))),
    candidate: mean(usable.map((pair) => rate(pair.candidate))),
    delta: meanInterval(deltas, seed, false),
    pValue: signFlipPValue(deltas, seed),
    minimumDetectableEffect: minimumDetectableEffect(
      standardError(deltas) > 0
        ? standardError(deltas)
        : Math.SQRT2 * adjustedStandardError(usable.flatMap((pair) => [rate(pair.baseline), rate(pair.candidate)]))
    )
  }
}

export const quantiles = (values: number[]): { p50: number; p90: number; p99: number; max: number } | undefined => {
  if (values.length === 0) {
    return undefined
  }
  const sorted = values.toSorted((left, right) => left - right)
  const at = (fraction: number): number =>
    sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)] ?? 0
  return { p50: at(0.5), p90: at(0.9), p99: at(0.99), max: sorted.at(-1) ?? 0 }
}

const normalTwoSided = (z: number): number => {
  const x = Math.abs(z) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * x)
  const erf =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)
  return 1 - erf
}

const totals = (outcomes: CaseOutcome[]): { passes: number; trials: number } =>
  outcomes.reduce((sum, outcome) => ({ passes: sum.passes + outcome.passes, trials: sum.trials + outcome.trials }), {
    passes: 0,
    trials: 0
  })

export const unpairedCompare = (baseline: CaseOutcome[], candidate: CaseOutcome[]): PairedComparison | undefined => {
  const before = totals(baseline)
  const after = totals(candidate)
  if (before.trials === 0 || after.trials === 0) {
    return undefined
  }
  const p1 = after.passes / after.trials
  const p2 = before.passes / before.trials
  const first = wilson(after.passes, after.trials)
  const second = wilson(before.passes, before.trials)
  const delta = p1 - p2
  const pooled = (before.passes + after.passes) / (before.trials + after.trials)
  const pooledError = Math.sqrt(pooled * (1 - pooled) * (1 / before.trials + 1 / after.trials))
  const adjusted = (before.passes + after.passes + 1) / (before.trials + after.trials + 2)
  return {
    paired: false,
    cases: baseline.length + candidate.length,
    baseline: p2,
    candidate: p1,
    delta: {
      estimate: delta,
      low: delta - Math.sqrt((p1 - first.low) ** 2 + (second.high - p2) ** 2),
      high: delta + Math.sqrt((first.high - p1) ** 2 + (p2 - second.low) ** 2),
      method: 'newcombe'
    },
    pValue: pooledError === 0 || delta === 0 ? 1 : normalTwoSided(delta / pooledError),
    minimumDetectableEffect: minimumDetectableEffect(
      Math.sqrt(adjusted * (1 - adjusted) * (1 / before.trials + 1 / after.trials))
    )
  }
}
