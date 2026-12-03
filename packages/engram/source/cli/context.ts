import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { parseArgs } from 'node:util'
import { buildReport, type Report } from '~/report.ts'
import { readCalibrations } from '~/labels.ts'
import { type Lint, reportLints } from '~/lints.ts'
import {
  listScoreSets,
  readMeta,
  readScoreSet,
  readScoreSetMeta,
  readTrials,
  type RunMeta,
  type ScoreRecord,
  type ScoreSetMeta
} from '~/store.ts'
import type { Trial } from '~/trial.ts'
import type { TaskInfo } from '~/worker/protocol.ts'
import { createPool, type Pool, resolveWorker } from '~/worker/supervisor.ts'

export type Io = {
  cwd: string
  json: boolean
  out: (text: string) => void
  err: (text: string) => void
  worker?: { nodeArgs: string[]; workerPath: string }
  ask?: (question: string) => Promise<string>
}

export const options = {
  config: { type: 'string', default: 'engram.config.ts' },
  concurrency: { type: 'string', default: '4' },
  'node-args': { type: 'string' },
  runs: { type: 'string', default: 'runs' },
  json: { type: 'boolean', default: false },
  task: { type: 'string' },
  variant: { type: 'string', multiple: true },
  k: { type: 'string', short: 'k', default: '3' },
  seed: { type: 'string', default: '0' },
  timeout: { type: 'string', default: '120000' },
  case: { type: 'string', multiple: true },
  tag: { type: 'string', multiple: true },
  split: { type: 'string', multiple: true },
  limit: { type: 'string' },
  label: { type: 'string' },
  'max-cost': { type: 'string' },
  resume: { type: 'string' },
  'score-set': { type: 'string' },
  'must-pass': { type: 'string', multiple: true },
  variants: { type: 'string' },
  baselines: { type: 'string', default: 'baselines' },
  margin: { type: 'string' },
  'max-cost-increase': { type: 'string' },
  'max-infra': { type: 'string' },
  'min-kappa': { type: 'string' },
  junit: { type: 'string' },
  markdown: { type: 'string' },
  to: { type: 'string' },
  endpoint: { type: 'string' },
  failed: { type: 'boolean', default: false },
  'id-field': { type: 'string' },
  'input-field': { type: 'string' },
  'expected-field': { type: 'string' },
  'score-sets': { type: 'string' },
  check: { type: 'string' },
  labels: { type: 'string' },
  'labels-dir': { type: 'string', default: 'labels' },
  help: { type: 'boolean', short: 'h', default: false }
} as const

export const integer = (name: string, value: string, minimum: number): number => {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new Error(`--${name} must be an integer of at least ${minimum}, got '${value}'`)
  }
  return parsed
}

export const positiveNumber = (name: string, value: string): number => {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`--${name} must be a positive number, got '${value}'`)
  }
  return parsed
}

export type Values = ReturnType<typeof parseArgs<{ options: typeof options; allowPositionals: true }>>['values']

export const openPool = async (io: Io, values: Values): Promise<Pool> => {
  const configPath = isAbsolute(values.config) ? values.config : resolve(io.cwd, values.config)
  const resolved = io.worker ?? (await resolveWorker(io.cwd))
  const nodeArgs =
    values['node-args'] === undefined ? resolved.nodeArgs : values['node-args'].split(' ').filter(Boolean)
  return createPool(
    { root: io.cwd, configPath, nodeArgs, workerPath: resolved.workerPath },
    integer('concurrency', values.concurrency, 1)
  )
}

export const pickTask = async (pool: Pool, requested: string | undefined): Promise<string> => {
  if (requested !== undefined) {
    return requested
  }
  const response = await pool.request({ type: 'describe' })
  const tasks = response.type === 'described' ? response.tasks : []
  if (tasks.length !== 1) {
    throw new Error(
      `the config has ${tasks.length} tasks, choose one with --task: ${tasks.map((task) => task.name).join(', ')}`
    )
  }
  return (tasks[0] as TaskInfo).name
}

export const runsDir = (io: Io, values: Values): string => resolve(io.cwd, values.runs)

export const mustPassTags = (values: Values): string[] =>
  (values['must-pass'] ?? []).map((selector) => {
    if (!selector.startsWith('tag:')) {
      throw new Error(`--must-pass takes tag:<name>, got '${selector}'`)
    }
    return selector.slice('tag:'.length)
  })

const optionalScoreSetMeta = async (runDir: string, scoreSetId: string): Promise<ScoreSetMeta | undefined> => {
  try {
    return await readScoreSetMeta(runDir, scoreSetId)
  } catch {
    return undefined
  }
}

export type LoadedRun = {
  meta: RunMeta
  trials: Trial[]
  records: ScoreRecord[]
  scoreSetId?: string
  scoreSet?: ScoreSetMeta
}

export const loadRun = async (runDir: string, scoreSetId?: string): Promise<LoadedRun> => {
  const meta = await readMeta(runDir)
  const selected = scoreSetId ?? (await listScoreSets(runDir)).at(-1)
  const scoreSet = selected === undefined ? undefined : await optionalScoreSetMeta(runDir, selected)
  return {
    meta,
    trials: await readTrials(runDir),
    records: selected === undefined ? [] : await readScoreSet(runDir, selected),
    ...(selected === undefined ? {} : { scoreSetId: selected }),
    ...(scoreSet === undefined ? {} : { scoreSet })
  }
}

export const labelsDir = (io: Io, values: Values): string => resolve(io.cwd, values['labels-dir'])

export const baselinesDir = (io: Io, values: Values): string => resolve(io.cwd, values.baselines)

export const loadReport = async (
  io: Io,
  runDir: string,
  values: Values,
  scoreSetId?: string
): Promise<{ report: Report; lints: Lint[]; run: LoadedRun }> => {
  const run = await loadRun(runDir, scoreSetId ?? values['score-set'])
  const earlierRecords =
    run.meta.failedIn === undefined ? undefined : (await loadRun(join(dirname(runDir), run.meta.failedIn))).records
  const report = buildReport({
    ...run,
    mustPassTags: mustPassTags(values),
    ...(earlierRecords === undefined ? {} : { earlierRecords })
  })
  const lints = reportLints(report, { ...run, calibration: await readCalibrations(labelsDir(io, values)) })
  return { report, lints, run }
}
