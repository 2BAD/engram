import type { Experimental_DecisionModel, LanguageModel } from 'ai'
import type { z } from 'zod'
import type { Case } from '~/case.ts'
import { expect, outputContains, outputNotContains, snapshotMatches } from '~/checks.ts'
import { classifier, ensemble, judge } from '~/evaluators.ts'
import type { Environment } from '~/environment.ts'
import type { SimulatedUser } from '~/simulator.ts'
import type { Score } from '~/score.ts'
import type { Variant, TrialContext } from '~/variant.ts'
import type { SuiteSource } from '~/suite.ts'
import { called, calledWith, callOrder, notCalled, policy, recovery } from '~/tools.ts'
import type { Span, Trial, Usage } from '~/trial.ts'

export type ScoreContext = {
  model: (id: string) => LanguageModel
  decisionModel: (id: string) => Experimental_DecisionModel
  cost: (id: string, usage: Usage) => number | undefined
  cache: { get: (key: string) => Promise<unknown>; set: (key: string, value: unknown) => Promise<void> }
}

export type TypedTrial<Output> = Omit<Trial, 'output'> & { output?: Output }

export type Check<C extends Case, Output> = {
  name: string
  version?: string
  group?: string
  required?: boolean
  needs?: string[]
  target?: 'trial' | { spans: (span: Span) => boolean }
  expectedKey?: string
  threshold?: number
  run: (trial: TypedTrial<Output>, testCase: C, ctx: ScoreContext) => Promise<Score[]> | Score[]
}

export type Task<C extends Case, Output> = {
  name: string
  case: z.ZodType<C>
  output: z.ZodType<Output>
  suites: (string | SuiteSource)[]
  variants: Record<string, Variant<C['input'], Output>>
  user?: SimulatedUser
  setup?: (fixtures: C['fixtures'], ctx: TrialContext<C['input']>) => Promise<Environment> | Environment
  checks: Check<C, Output>[]
}

const constructors = {
  expect,
  outputContains,
  outputNotContains,
  snapshotMatches,
  called,
  notCalled,
  calledWith,
  callOrder,
  policy,
  recovery,
  judge,
  classifier,
  ensemble
}

export type Checks<C extends Case, Output> = {
  expect: typeof expect<C, Output>
  outputContains: typeof outputContains<C, Output>
  outputNotContains: typeof outputNotContains<C, Output>
  snapshotMatches: typeof snapshotMatches<C, Output>
  called: typeof called<C, Output>
  notCalled: typeof notCalled<C, Output>
  calledWith: typeof calledWith<C, Output>
  callOrder: typeof callOrder<C, Output>
  policy: typeof policy<C, Output>
  recovery: typeof recovery<C, Output>
  judge: typeof judge<C, Output>
  classifier: typeof classifier<C, Output>
  ensemble: typeof ensemble<C, Output>
}

export const task = <C extends Case, Output>(
  definition: Omit<Task<C, Output>, 'checks'> & { checks: (checks: Checks<C, Output>) => Check<C, Output>[] }
): Task<C, Output> => ({ ...definition, checks: definition.checks(constructors) })
