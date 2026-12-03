import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Case } from '~/case.ts'
import { contentHash } from '~/hash.ts'
import { spentUsd } from '~/score.ts'
import {
  appendTrial,
  inlineBlobs,
  completeRun,
  newRunId,
  readMeta,
  readRunCases,
  readTrials,
  type RunMeta,
  type ScoreRecord,
  writeMeta,
  writeScoreSet,
  writeRunCases,
  writeScoreSetMeta
} from '~/store.ts'
import { observedConfig } from '~/otel.ts'
import type { SuiteCase } from '~/suite.ts'
import type { AuditRecord, Fault, SnapshotRef, Span, Trial, Usage } from '~/trial.ts'
import type { Response, TaskInfo, TrialEvent } from '~/worker/protocol.ts'
import { type Pool, type RequestBody, WorkerFailure } from '~/worker/supervisor.ts'

type Expect<T extends Response['type']> = Extract<Response, { type: T }>

const ask = async <T extends Response['type']>(pool: Pool, body: RequestBody, type: T): Promise<Expect<T>> => {
  const response = await pool.request(body)
  if (response.type === 'failed') {
    throw new Error(response.message)
  }
  if (response.type !== type) {
    throw new Error(`expected a '${type}' reply from the worker, got '${response.type}'`)
  }
  return response as Expect<T>
}

export const describeTask = async (pool: Pool, name: string): Promise<TaskInfo> => {
  const { tasks } = await ask(pool, { type: 'describe' }, 'described')
  const task = tasks.find((candidate) => candidate.name === name)
  if (task === undefined) {
    throw new Error(`unknown task '${name}', known tasks: ${tasks.map((candidate) => candidate.name).join(', ')}`)
  }
  return task
}

export const loadCases = async (pool: Pool, task: string) => (await ask(pool, { type: 'cases', task }, 'cases')).suites

export type Selection = { cases?: string[]; tags?: string[]; splits?: string[]; limit?: number }

const inSplits = (testCase: Case, splits: string[] | undefined): boolean =>
  splits === undefined ? testCase.split !== 'holdout' : testCase.split !== undefined && splits.includes(testCase.split)

export const selectCases = (cases: SuiteCase<Case>[], selection: Selection): SuiteCase<Case>[] => {
  const ids = selection.cases === undefined ? undefined : new Set(selection.cases)
  const selected = cases.filter(
    (testCase) =>
      (ids === undefined || ids.has(testCase.id)) &&
      (selection.tags === undefined || selection.tags.some((tag) => testCase.tags.includes(tag))) &&
      inSplits(testCase, selection.splits)
  )
  return selection.limit === undefined ? selected : selected.slice(0, selection.limit)
}

const gitState = async (cwd: string): Promise<RunMeta['git']> => {
  const run = promisify(execFile)
  try {
    const commit = (await run('git', ['rev-parse', 'HEAD'], { cwd })).stdout.trim()
    const status = (await run('git', ['status', '--porcelain'], { cwd })).stdout.trim()
    return { commit, dirty: status !== '' }
  } catch {
    return undefined
  }
}

const engramVersion = async (): Promise<string> => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string
  }
  return manifest.version
}

const zeroUsage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

const sumUsage = (spans: Span[]): Usage =>
  spans.reduce(
    (total, span) =>
      span.kind === 'model' && span.usage !== undefined
        ? {
            input: total.input + span.usage.input,
            output: total.output + span.usage.output,
            cacheRead: total.cacheRead + span.usage.cacheRead,
            cacheWrite: total.cacheWrite + span.usage.cacheWrite
          }
        : total,
    zeroUsage
  )

export const trialSeed = (seed: number, caseId: string, repeat: number): number =>
  Number.parseInt(contentHash([seed, caseId, repeat]).slice(0, 8), 16)

export type RunOptions = {
  pool: Pool
  root: string
  runsDir: string
  task: string
  subjects?: string[]
  k?: number
  seed?: number
  timeoutMs?: number
  selection?: Selection
  label?: string
  resume?: string
  failedIn?: string
  maxCostUsd?: number
  onTrial?: (trial: Trial) => void
}

type Planned = {
  testCase: SuiteCase<Case>
  subject: string
  repeat: number
  id: string
  attempt: number
  earlierRetries: number
}

const maxAttempts = 3

const rerunnable = (trial: Trial): boolean => trial.status === 'infra_error' || trial.status === 'sim_error'

const inlineLimit = 64 * 1024

const snapshotRef = (runDir: string, name: string, value: unknown): { ref: SnapshotRef; write?: Promise<void> } => {
  const text = JSON.stringify(value) ?? 'null'
  const hash = contentHash(value)
  const bytes = Buffer.byteLength(text)
  if (bytes <= inlineLimit) {
    return { ref: { name, hash, bytes, inline: value } }
  }
  const write = (async () => {
    await mkdir(join(runDir, 'blobs'), { recursive: true })
    await writeFile(join(runDir, 'blobs', hash), text)
  })()
  return { ref: { name, hash, bytes, blob: `blobs/${hash}` }, write }
}

const executeTrial = async (
  options: RunOptions,
  meta: RunMeta,
  planned: Planned,
  timeoutMs: number
): Promise<Trial> => {
  const spans: Span[] = []
  const audit: AuditRecord[] = []
  const snapshots: SnapshotRef[] = []
  const faults: Fault[] = []
  const pendingBlobs: Promise<void>[] = []
  const onEvent = (event: TrialEvent): void => {
    if (event.type === 'span') {
      spans.push(event.span)
    } else if (event.type === 'audit') {
      audit.push(event.record)
    } else if (event.type === 'fault') {
      faults.push(event.fault)
    } else {
      const { ref, write } = snapshotRef(join(options.runsDir, meta.id), event.name, event.value)
      snapshots.push(ref)
      if (write !== undefined) {
        pendingBlobs.push(write)
      }
    }
  }
  const started = Date.now()
  const seed = trialSeed(meta.seed, planned.testCase.id, planned.repeat)
  const base = {
    schemaVersion: 2 as const,
    id: planned.id,
    runId: meta.id,
    variant: planned.subject,
    caseId: planned.testCase.id,
    inputHash: planned.testCase.inputHash,
    repeat: planned.repeat,
    seed,
    audit,
    snapshots,
    faults
  }
  try {
    const response = await options.pool.request(
      {
        type: 'trial',
        task: meta.task,
        subject: planned.subject,
        input: planned.testCase.input,
        ...(planned.testCase.fixtures === undefined ? {} : { fixtures: planned.testCase.fixtures }),
        ...(planned.testCase.faults === undefined ? {} : { faults: planned.testCase.faults }),
        ...(planned.testCase.scenario === undefined ? {} : { scenario: planned.testCase.scenario }),
        seed,
        timeoutMs
      },
      { timeoutMs: timeoutMs + Math.min(5000, timeoutMs), onEvent }
    )
    if (response.type !== 'result') {
      throw new Error(response.type === 'failed' ? response.message : `unexpected '${response.type}' reply`)
    }
    const errorSpan: Span[] =
      response.error === undefined
        ? []
        : [
            {
              id: `${planned.id}/error`,
              kind: 'event',
              name: 'error',
              startMs: started,
              endMs: Date.now(),
              error: response.error
            }
          ]
    await Promise.all(pendingBlobs)
    return {
      ...base,
      status: response.status,
      stopReason: response.stopReason,
      ...(response.output === undefined ? {} : { output: response.output }),
      turns: response.turns,
      trace: [...spans, ...errorSpan],
      usage: sumUsage(spans),
      latencyMs: Date.now() - started,
      retries: planned.earlierRetries + response.retries,
      ...(response.costUsd === undefined ? {} : { costUsd: response.costUsd }),
      ...(response.simulatorCostUsd === undefined ? {} : { simulatorCostUsd: response.simulatorCostUsd })
    }
  } catch (error) {
    if (!(error instanceof WorkerFailure) || error.kind === 'startup') {
      throw error
    }
    await Promise.all(pendingBlobs)
    return {
      ...base,
      status: 'error',
      stopReason: error.kind === 'timeout' ? 'timeout' : 'crash',
      turns: [],
      trace: [
        ...spans,
        {
          id: `${planned.id}/error`,
          kind: 'event',
          name: 'error',
          startMs: started,
          endMs: Date.now(),
          error: error.message,
          output: error.stderr.slice(-2000)
        }
      ],
      usage: sumUsage(spans),
      latencyMs: Date.now() - started,
      retries: planned.earlierRetries
    }
  }
}

const prepare = async (
  options: RunOptions
): Promise<{ meta: RunMeta; cases: SuiteCase<Case>[]; stored: Map<string, Trial> }> => {
  const task = await describeTask(options.pool, options.task)
  const suites = await loadCases(options.pool, options.task)
  const all = suites.flatMap((suite) => suite.cases)

  if (options.resume !== undefined) {
    const runDir = join(options.runsDir, options.resume)
    const meta = await readMeta(runDir)
    const byId = new Map(all.map((testCase) => [testCase.id, testCase]))
    const cases = meta.cases.map((planned) => {
      const testCase = byId.get(planned.id)
      if (testCase === undefined || testCase.inputHash !== planned.inputHash) {
        throw new Error(`cannot resume ${meta.id}: case '${planned.id}' is missing or its input changed`)
      }
      return testCase
    })
    const stored = new Map((await readTrials(runDir)).map((trial) => [trial.id, trial]))
    return { meta, cases, stored }
  }

  const cases = selectCases(all, options.selection ?? {})
  if (cases.length === 0) {
    throw new Error(`no cases selected for task '${options.task}'`)
  }
  const subjects = options.subjects ?? Object.keys(task.subjects)
  const unknown = subjects.filter((subject) => task.subjects[subject] === undefined)
  if (unknown.length > 0) {
    throw new Error(`task '${options.task}' has no subject ${unknown.map((name) => `'${name}'`).join(', ')}`)
  }
  const git = await gitState(options.root)
  const meta: RunMeta = {
    schemaVersion: 2,
    id: newRunId(),
    task: options.task,
    ...(options.failedIn === undefined ? {} : { failedIn: options.failedIn }),
    ...(options.label === undefined ? {} : { label: options.label }),
    createdAt: new Date().toISOString(),
    k: options.k ?? 1,
    seed: options.seed ?? 0,
    versions: { engram: await engramVersion(), node: process.version },
    ...(git === undefined ? {} : { git }),
    suites: suites.map(({ name, hash, skipped }) => ({ name, hash, ...(skipped === undefined ? {} : { skipped }) })),
    cases: cases.map(({ id, inputHash, labelHash, tags, split, labelSource, origin }) => ({
      id,
      inputHash,
      labelHash,
      tags,
      ...(split === undefined ? {} : { split }),
      ...(labelSource === undefined ? {} : { labelSource }),
      ...(origin === undefined ? {} : { origin })
    })),
    subjects: Object.fromEntries(
      subjects.map((subject) => [subject, task.subjects[subject] as RunMeta['subjects'][string]])
    ),
    ...(task.simulator === undefined ? {} : { simulator: task.simulator })
  }
  await writeMeta(join(options.runsDir, meta.id), meta)
  await writeRunCases(join(options.runsDir, meta.id), cases)
  return { meta, cases, stored: new Map() }
}

export const executeRun = async (options: RunOptions): Promise<{ meta: RunMeta; trials: number }> => {
  const { meta, cases, stored } = await prepare(options)
  const runDir = join(options.runsDir, meta.id)
  const subjects = Object.keys(meta.subjects)
  const plan = cases.flatMap((testCase) =>
    Array.from({ length: meta.k }, (_, repeat) =>
      subjects.map((subject) => ({ testCase, subject, repeat, id: `${testCase.id}/${subject}/${repeat}` }))
    ).flat()
  )
  const queue: Planned[] = plan.flatMap((planned) => {
    const earlier = stored.get(planned.id)
    if (earlier !== undefined && !rerunnable(earlier)) {
      return []
    }
    return [{ ...planned, attempt: 1, earlierRetries: earlier === undefined ? 0 : earlier.retries + 1 }]
  })
  let spent = 0
  let ran = 0
  const overBudget = (): boolean => options.maxCostUsd !== undefined && spent >= options.maxCostUsd
  const runner = async (): Promise<void> => {
    while (queue.length > 0 && !overBudget()) {
      const planned = queue.shift() as Planned
      const trial = await executeTrial(options, meta, planned, options.timeoutMs ?? 120_000)
      spent += (trial.costUsd ?? 0) + (trial.simulatorCostUsd ?? 0)
      if (rerunnable(trial) && planned.attempt < maxAttempts) {
        queue.push({ ...planned, attempt: planned.attempt + 1, earlierRetries: trial.retries + 1 })
        continue
      }
      ran++
      await appendTrial(runDir, trial)
      options.onTrial?.(trial)
    }
  }
  await Promise.all(Array.from({ length: options.pool.size }, runner))
  const stopped = queue.length > 0 ? { stoppedReason: 'max_cost' as const, skipped: queue.length } : {}
  const { stoppedReason: _, skipped: __, ...base } = meta
  const trials = await readTrials(runDir)
  const observed = Object.fromEntries(
    Object.entries(meta.subjects).map(([variant, described]) => [
      variant,
      {
        ...described,
        ...observedConfig(trials.filter((trial) => trial.variant === variant).flatMap((trial) => trial.trace))
      }
    ])
  )
  return { meta: await completeRun(runDir, { ...base, ...stopped, subjects: observed }), trials: ran }
}

export type ScoreResult = {
  scoreSetId: string
  records: ScoreRecord[]
  excluded: string[]
  unscored: number
  suitesUnavailable?: string
}

const currentCases = async (pool: Pool, task: string): Promise<{ cases: SuiteCase<Case>[]; error?: string }> => {
  try {
    return { cases: (await loadCases(pool, task)).flatMap((suite) => suite.cases) }
  } catch (error) {
    return { cases: [], error: (error as Error).message }
  }
}

export const scoreRun = async (pool: Pool, runDir: string, maxCostUsd?: number): Promise<ScoreResult> => {
  const meta = await readMeta(runDir)
  const task = await describeTask(pool, meta.task)
  const current = await currentCases(pool, meta.task)
  const suiteCases = new Map(current.cases.map((testCase) => [testCase.id, testCase]))
  const copies = new Map((await readRunCases(runDir)).map((testCase) => [testCase.id, testCase]))
  const caseFor = (trial: Trial): SuiteCase<Case> | undefined =>
    [suiteCases.get(trial.caseId), copies.get(trial.caseId)].find(
      (candidate) => candidate !== undefined && candidate.inputHash === trial.inputHash
    )
  const scoreSetId = contentHash(task.checks.map(({ name, version }) => [name, version])).slice(0, 12)
  const excluded: string[] = []
  const records: ScoreRecord[] = []
  const queue = (await readTrials(runDir)).filter(
    (trial) => trial.status !== 'infra_error' && trial.status !== 'sim_error'
  )
  let spent = 0
  const overBudget = (): boolean => maxCostUsd !== undefined && spent >= maxCostUsd
  const runner = async (): Promise<void> => {
    while (queue.length > 0 && !overBudget()) {
      const trial = queue.shift() as Trial
      const testCase = caseFor(trial)
      if (testCase === undefined) {
        excluded.push(trial.id)
        continue
      }
      const { scores, verdict } = await ask(
        pool,
        { type: 'score', task: meta.task, trial: await inlineBlobs(runDir, trial), case: testCase },
        'scores'
      )
      spent += scores.reduce((total, score) => total + spentUsd(score), 0)
      records.push({
        trialId: trial.id,
        caseId: trial.caseId,
        variant: trial.variant,
        repeat: trial.repeat,
        verdict,
        scores
      })
    }
  }
  await Promise.all(Array.from({ length: pool.size }, runner))
  const sorted = records.toSorted((left, right) => (left.trialId < right.trialId ? -1 : 1))
  await writeScoreSet(runDir, scoreSetId, sorted)
  await writeScoreSetMeta(runDir, scoreSetId, {
    checks: task.checks,
    crossTables: task.crossTables,
    ...(queue.length === 0 ? {} : { unscored: queue.length })
  })
  return {
    scoreSetId,
    records: sorted,
    excluded: excluded.toSorted(),
    unscored: queue.length,
    ...(current.error === undefined ? {} : { suitesUnavailable: current.error })
  }
}
