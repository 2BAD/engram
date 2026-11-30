import type { Score } from '~/score.ts'
import type { Suite } from '~/suite.ts'
import type { SystemConfig } from '~/system-config.ts'
import type { Case, FaultRule, Scenario } from '~/case.ts'
import type { SimulatorConfig } from '~/simulator.ts'
import type { AuditRecord, Fault, Span, Trial } from '~/trial.ts'
import type { Verdict } from '~/scoring.ts'

export type CheckInfo = { name: string; version: string; group?: string; required: boolean; needs: string[] }

export type TaskInfo = {
  name: string
  suites: string[]
  subjects: Record<string, SystemConfig>
  simulator?: SimulatorConfig
  checks: CheckInfo[]
  crossTables: [string, string][]
}

export type TrialRequest = {
  task: string
  subject: string
  input: unknown
  fixtures?: Record<string, unknown>
  faults?: FaultRule[]
  scenario?: Scenario
  seed: number
  timeoutMs: number
}

export type TrialResult = {
  status: 'ok' | 'error' | 'infra_error' | 'sim_error'
  output?: unknown
  stopReason: 'done' | 'stopped' | 'max_turns' | 'crash'
  retries: number
  costUsd?: number
  simulatorCostUsd?: number
  turns: Trial['turns']
  error?: string
}

export type Request =
  | { id: number; type: 'describe' }
  | { id: number; type: 'cases'; task: string }
  | ({ id: number; type: 'trial' } & TrialRequest)
  | { id: number; type: 'score'; task: string; trial: Trial; case: Case }
  | { id: number; type: 'evaluate'; task: string; check: string; trial: Trial; case: Case }

export type Response =
  | { id: number; type: 'described'; tasks: TaskInfo[] }
  | { id: number; type: 'cases'; suites: Suite<Case>[] }
  | { id: number; type: 'span'; span: Span }
  | { id: number; type: 'audit'; record: AuditRecord }
  | { id: number; type: 'snapshot'; name: string; value: unknown }
  | { id: number; type: 'fault'; fault: Fault }
  | ({ id: number; type: 'result' } & TrialResult)
  | { id: number; type: 'scores'; scores: Score[]; verdict: Verdict }
  | { id: number; type: 'failed'; message: string }

export type Event =
  | { type: 'ready' }
  | { type: 'fatal'; message: string }
  | { type: 'acquire'; slot: number; model: string; limit: number }
  | { type: 'release'; slot: number }

export type Grant = { type: 'granted'; slot: number }

export type TrialEvent = Extract<Response, { type: 'span' | 'audit' | 'snapshot' | 'fault' }>
