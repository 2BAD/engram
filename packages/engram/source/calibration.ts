import { contentHash } from '~/hash.ts'
import type { Score } from '~/score.ts'

export type Pair = { human: string; evaluator: string }

export type Agreement = {
  n: number
  agreement: number
  kappa?: number
  truePositiveRate?: number
  trueNegativeRate?: number
  confusion: Record<string, Record<string, number>>
}

export const labelSplit = (trialId: string): 'dev' | 'test' =>
  Number.parseInt(contentHash(trialId).slice(0, 8), 16) % 5 === 0 ? 'test' : 'dev'

export const evaluatorLabel = (score: Score): string | undefined => {
  if (score.skipped === true || score.error !== undefined) {
    return undefined
  }
  return score.label ?? (score.pass === undefined ? undefined : score.pass ? 'pass' : 'fail')
}

const rate = (hits: number, total: number): number | undefined => (total === 0 ? undefined : hits / total)

export const agreement = (pairs: Pair[]): Agreement => {
  const confusion: Record<string, Record<string, number>> = {}
  for (const pair of pairs) {
    const row = (confusion[pair.human] ??= {})
    row[pair.evaluator] = (row[pair.evaluator] ?? 0) + 1
  }
  const n = pairs.length
  const agreed = pairs.filter((pair) => pair.human === pair.evaluator).length
  const labels = [...new Set(pairs.flatMap((pair) => [pair.human, pair.evaluator]))]
  const expected = labels.reduce((sum, label) => {
    const human = pairs.filter((pair) => pair.human === label).length
    const evaluator = pairs.filter((pair) => pair.evaluator === label).length
    return sum + (human * evaluator) / (n * n)
  }, 0)
  const observed = n === 0 ? 0 : agreed / n
  const binary = labels.every((label) => label === 'pass' || label === 'fail')
  const count = (human: string, evaluator: string): number => confusion[human]?.[evaluator] ?? 0
  const humanPass = count('pass', 'pass') + count('pass', 'fail')
  const humanFail = count('fail', 'fail') + count('fail', 'pass')
  const truePositiveRate = binary ? rate(count('pass', 'pass'), humanPass) : undefined
  const trueNegativeRate = binary ? rate(count('fail', 'fail'), humanFail) : undefined
  return {
    n,
    agreement: observed,
    ...(n === 0 || expected === 1 ? {} : { kappa: (observed - expected) / (1 - expected) }),
    ...(truePositiveRate === undefined ? {} : { truePositiveRate }),
    ...(trueNegativeRate === undefined ? {} : { trueNegativeRate }),
    confusion
  }
}

export const correctedPassRate = (
  observed: number,
  truePositiveRate: number,
  trueNegativeRate: number
): number | undefined => {
  const denominator = truePositiveRate + trueNegativeRate - 1
  if (denominator <= 0) {
    return undefined
  }
  return Math.min(1, Math.max(0, (observed + trueNegativeRate - 1) / denominator))
}
