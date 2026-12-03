import type { Case } from '~/case.ts'
import type { Score } from '~/score.ts'
import type { Check, ScoreContext, TypedTrial } from '~/task.ts'

export type Verdict = 'pass' | 'fail' | 'error' | 'skipped'

export const orderChecks = <C extends Case, Output>(checks: Check<C, Output>[]): Check<C, Output>[] => {
  const byName = new Map(checks.map((check) => [check.name, check]))
  if (byName.size !== checks.length) {
    throw new Error('check names must be unique')
  }
  const ordered: Check<C, Output>[] = []
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (check: Check<C, Output>, path: string[]): void => {
    if (state.get(check.name) === 'done') {
      return
    }
    if (state.get(check.name) === 'visiting') {
      throw new Error(`check dependency cycle: ${[...path, check.name].join(' -> ')}`)
    }
    state.set(check.name, 'visiting')
    for (const needed of check.needs ?? []) {
      const dependency = byName.get(needed)
      if (dependency === undefined) {
        throw new Error(`check '${check.name}' needs unknown check '${needed}'`)
      }
      visit(dependency, [...path, check.name])
    }
    state.set(check.name, 'done')
    ordered.push(check)
  }
  for (const check of checks) {
    visit(check, [])
  }
  return ordered
}

const verdictOf = (scores: Score[]): Verdict => {
  const counted = scores.filter((score) => score.skipped !== true)
  if (counted.some((score) => score.error === undefined && score.pass === false)) {
    return 'fail'
  }
  if (counted.some((score) => score.error !== undefined)) {
    return 'error'
  }
  return counted.some((score) => score.pass === true) ? 'pass' : 'skipped'
}

const runCheck = async <C extends Case, Output>(
  check: Check<C, Output>,
  trial: TypedTrial<Output>,
  testCase: C,
  ctx: ScoreContext
): Promise<Score[]> => {
  try {
    const scores = await check.run(trial, testCase, ctx)
    const { threshold } = check
    return scores.map((score) =>
      threshold === undefined || score.pass !== undefined || score.value === undefined
        ? { ...score, name: check.name }
        : { ...score, name: check.name, pass: score.value >= threshold }
    )
  } catch (error) {
    return [{ name: check.name, error: (error as Error).message, source: { kind: 'code' } }]
  }
}

export const scoreTrial = async <C extends Case, Output>(
  checks: Check<C, Output>[],
  trial: TypedTrial<Output>,
  testCase: C,
  ctx: ScoreContext
): Promise<Score[]> => {
  const results = new Map<string, Score[]>()
  for (const check of orderChecks(checks)) {
    const blocked = (check.needs ?? []).find((needed) => verdictOf(results.get(needed) ?? []) !== 'pass')
    const scores =
      blocked === undefined
        ? await runCheck(check, trial, testCase, ctx)
        : [
            {
              name: check.name,
              skipped: true,
              reasoning: `needs '${blocked}' to pass`,
              source: { kind: 'code' } as const
            }
          ]
    results.set(check.name, scores)
  }
  return [...results.values()].flat()
}

export const isRequired = <C extends Case, Output>(check: Check<C, Output>): boolean =>
  check.required ?? typeof check.target !== 'object'

export const trialVerdict = <C extends Case, Output>(checks: Check<C, Output>[], scores: Score[]): Verdict => {
  const required = new Set(checks.filter(isRequired).map((check) => check.name))
  return verdictOf(scores.filter((score) => required.has(score.name)))
}
