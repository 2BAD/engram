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

export type Options = Pick<Check<Case, unknown>, 'group' | 'required' | 'needs' | 'version'> & { name?: string }

export const optionFields = (
  options: Options
): Pick<Check<Case, unknown>, 'group' | 'required' | 'needs' | 'version'> => ({
  ...(options.group === undefined ? {} : { group: options.group }),
  ...(options.required === undefined ? {} : { required: options.required }),
  ...(options.needs === undefined ? {} : { needs: options.needs }),
  ...(options.version === undefined ? {} : { version: options.version })
})

export type FromCase<C, Value> = Value | ((testCase: C) => Value | undefined)

export const caseExpectation = <C, Value>(
  kind: string,
  expectation: FromCase<C, Value>
): { name: string; resolve: (testCase: C) => Value | undefined } => {
  if (typeof expectation !== 'function') {
    if (Array.isArray(expectation) && expectation.length === 0) {
      throw new Error(`${kind} needs at least one value`)
    }
    return {
      name:
        typeof expectation === 'string' || Array.isArray(expectation)
          ? `${kind}:${[expectation].flat().join(',')}`
          : kind,
      resolve: () => expectation
    }
  }
  return {
    name: kind,
    resolve: (testCase) => {
      const value = (expectation as (testCase: C) => Value | undefined)(testCase)
      return Array.isArray(value) && value.length === 0 ? undefined : value
    }
  }
}

const containment = <C extends Case, Output>(
  kind: string,
  texts: FromCase<C, string | string[]>,
  options: Options,
  wanted: boolean
): Check<C, Output> => {
  const expectation = caseExpectation(kind, texts)
  const name = options.name ?? expectation.name
  return {
    name,
    ...optionFields(options),
    run: (trial, testCase): Score[] => {
      const expected = expectation.resolve(testCase)
      if (expected === undefined) {
        return [{ name, skipped: true, source: code }]
      }
      const output = outputText(trial.output)
      const wrong = [expected].flat().filter((text) => output.includes(text) !== wanted)
      return [
        {
          name,
          pass: wrong.length === 0,
          ...(wrong.length === 0 ? {} : { reasoning: `${wanted ? 'missing' : 'contains'} ${wrong.join(', ')}` }),
          source: code
        }
      ]
    }
  }
}

export const outputContains = <C extends Case, Output>(
  texts: FromCase<C, string | string[]>,
  options: Options = {}
): Check<C, Output> => containment('contains', texts, options, true)

export const outputNotContains = <C extends Case, Output>(
  texts: FromCase<C, string | string[]>,
  options: Options = {}
): Check<C, Output> => containment('not-contains', texts, options, false)

const shown = (value: unknown): string => (value === undefined ? 'nothing' : JSON.stringify(value))

const differences = (actual: unknown, expected: unknown, path: string): string[] => {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      return [
        `${path}: expected ${expected.length} items, got ${Array.isArray(actual) ? actual.length : shown(actual)}`
      ]
    }
    return expected.flatMap((item, index) => differences(actual[index], item, `${path}[${index}]`))
  }
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) {
      return [`${path}: expected an object, got ${shown(actual)}`]
    }
    return Object.entries(expected).flatMap(([key, value]) =>
      differences((actual as Record<string, unknown>)[key], value, `${path}.${key}`)
    )
  }
  return isDeepStrictEqual(actual, expected) ? [] : [`${path}: expected ${shown(expected)}, got ${shown(actual)}`]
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
      if (predicate !== undefined) {
        return [{ name, pass: predicate(stored.inline, testCase), evidence: { snapshots: [snapshot] }, source: code }]
      }
      const found = differences(stored.inline, expected, snapshot)
      return [
        {
          name,
          pass: found.length === 0,
          ...(found.length === 0 ? {} : { reasoning: found.slice(0, 5).join('; ') }),
          evidence: { snapshots: [snapshot] },
          source: code
        }
      ]
    }
  }
}
