import { isDeepStrictEqual } from 'node:util'
import type { Case } from '~/case.ts'
import type { Score } from '~/score.ts'
import type { Check } from '~/task.ts'

export type Scorer = (predicted: unknown, expected: unknown) => boolean

export const exactMatch: Scorer = (predicted, expected) => isDeepStrictEqual(predicted, expected)

const code = { kind: 'code' } as const

export const field = <C extends Case, Output>(name: string, scorer: Scorer = exactMatch): Check<C, Output> => ({
  name,
  run: (trial, testCase) => {
    const expected = testCase.expected?.[name]
    if (expected === undefined) {
      return [{ name, skipped: true, source: code }]
    }
    const predicted = (trial.output as Record<string, unknown> | undefined)?.[name]
    return [{ name, pass: scorer(predicted, expected), source: code }]
  }
})

const outputText = (output: unknown): string => (typeof output === 'string' ? output : (JSON.stringify(output) ?? ''))

const containment = <C extends Case, Output>(name: string, text: string, wanted: boolean): Check<C, Output> => ({
  name,
  run: (trial): Score[] => [{ name, pass: outputText(trial.output).includes(text) === wanted, source: code }]
})

export const outputContains = <C extends Case, Output>(name: string, text: string): Check<C, Output> =>
  containment(name, text, true)

export const outputNotContains = <C extends Case, Output>(name: string, text: string): Check<C, Output> =>
  containment(name, text, false)

const partialMatch = (actual: unknown, expected: unknown): boolean => {
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((item, index) => partialMatch(actual[index], item))
    )
  }
  if (expected !== null && typeof expected === 'object') {
    return (
      actual !== null &&
      typeof actual === 'object' &&
      !Array.isArray(actual) &&
      Object.entries(expected).every(([key, value]) => partialMatch((actual as Record<string, unknown>)[key], value))
    )
  }
  return isDeepStrictEqual(actual, expected)
}

export const snapshotMatches = <C extends Case, Output>(
  snapshot: string,
  predicate?: (value: unknown, testCase: C) => boolean
): Check<C, Output> => {
  const name = `snapshot:${snapshot}`
  return {
    name,
    run: (trial, testCase): Score[] => {
      const expected = testCase.expected?.[snapshot]
      if (predicate === undefined && expected === undefined) {
        return [{ name, skipped: true, source: code }]
      }
      const stored = trial.snapshots.find((candidate) => candidate.name === snapshot)
      if (stored === undefined) {
        return [{ name, pass: false, reasoning: `the trial has no '${snapshot}' snapshot`, source: code }]
      }
      const pass = predicate === undefined ? partialMatch(stored.inline, expected) : predicate(stored.inline, testCase)
      return [{ name, pass, evidence: { snapshots: [snapshot] }, source: code }]
    }
  }
}
