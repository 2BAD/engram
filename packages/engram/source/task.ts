import type { Experimental_DecisionModel, LanguageModel } from 'ai'
import type { z } from 'zod'
import type { Case } from '~/case.ts'
import type { Environment } from '~/environment.ts'
import type { SimulatedUser } from '~/simulator.ts'
import type { Score } from '~/score.ts'
import type { Subject, TrialContext } from '~/subject.ts'
import type { SuiteSource } from '~/suite.ts'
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
  run: (trial: TypedTrial<Output>, testCase: C, ctx: ScoreContext) => Promise<Score[]> | Score[]
}

export type Task<C extends Case, Output> = {
  name: string
  case: z.ZodType<C>
  output: z.ZodType<Output>
  suites: (string | SuiteSource)[]
  subjects: Record<string, Subject<C['input'], Output>>
  user?: SimulatedUser
  setup?: (fixtures: C['fixtures'], ctx: TrialContext<C['input']>) => Promise<Environment> | Environment
  checks: Check<C, Output>[]
  passWhen?: (scores: Score[]) => boolean
  crossTables?: [string, string][]
}

export const task = <C extends Case, Output>(definition: Task<C, Output>): Task<C, Output> => definition
