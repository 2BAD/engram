import { spentUsd } from '~/score.ts'
import type { RunMeta, ScoreRecord, ScoreSetMeta } from '~/store.ts'
import {
  type CaseOutcome,
  type Interval,
  minimumDetectableEffect,
  passRateInterval,
  passRateStandardError,
  quantiles,
  type Reliability,
  reliability
} from '~/stats.ts'
import type { SystemConfig } from '~/system-config.ts'
import { toolCalls } from '~/tools.ts'
import type { Trial } from '~/trial.ts'

export type CheckSummary = {
  pass: number
  fail: number
  error: number
  skipped: number
  passRate?: number
  group?: string
  required: boolean
}

type Quantiles = NonNullable<ReturnType<typeof quantiles>>

export type ConfigChange = { path: string; baseline: unknown; candidate: unknown }

type Excluded = { rate: number; cases: string[]; invalid: boolean }

export type VariantReport = {
  variant: string
  config: SystemConfig
  configChanges: ConfigChange[]
  trials: number
  status: Record<Trial['status'], number>
  completion: { rate: number; stopReasons: Record<string, number> }
  verdicts: Record<ScoreRecord['verdict'], number>
  outcomes: CaseOutcome[]
  headline?: { interval: Interval; minimumDetectableEffect: number }
  reliability?: Reliability
  checks: Record<string, CheckSummary>
  groups: Record<string, { pass: number; fail: number; passRate?: number }>
  crossTables: {
    checks: [string, string]
    counts: { passPass: number; passFail: number; failPass: number; failFail: number }
  }[]
  distributions: Partial<Record<'steps' | 'toolCalls' | 'turns' | 'tokens' | 'costUsd' | 'latencyMs', Quantiles>>
  longestCases: string[]
  cost: {
    subjectUsd: number
    unknownTrials: number
    simulatorUsd: number
    evaluatorUsd: number
    evaluatorCachedUsd: number
    perPassUsd?: number
  }
  retries: number
  infra: Excluded
  sim: Excluded
  traceOnly?: { checks: string[]; trials: number }
}

export type MustPassFailure = { caseId: string; variant: string; passes: number; trials: number }

export type RerunCase = { caseId: string; variant: string; before?: CaseOutcome; after?: CaseOutcome }

export type Report = {
  run: string
  task: string
  label?: string
  k: number
  scoreSetId?: string
  stoppedReason?: string
  unscored?: number
  suitesSkipped?: string[]
  skipped?: number
  mustPass?: { tags: string[]; failures: MustPassFailure[] }
  failedIn?: { run: string; cases: RerunCase[] }
  variants: VariantReport[]
}

const excludedLimit = 0.05

const excluded = (trials: Trial[], status: Trial['status']): Excluded => {
  const matching = trials.filter((trial) => trial.status === status)
  const rate = trials.length === 0 ? 0 : matching.length / trials.length
  return { rate, cases: [...new Set(matching.map((trial) => trial.caseId))].toSorted(), invalid: rate > excludedLimit }
}

const named = (value: unknown[]): value is { name: string }[] =>
  value.every(
    (entry) => entry !== null && typeof entry === 'object' && typeof (entry as { name?: unknown }).name === 'string'
  )

const flatten = (value: unknown, path: string, into: Map<string, unknown>): void => {
  if (Array.isArray(value) && value.length > 0 && named(value)) {
    for (const entry of value) {
      const { name, ...rest } = entry
      flatten(Object.keys(rest).length === 0 ? true : rest, `${path}[${name}]`, into)
    }
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      flatten(entry, path === '' ? key : `${path}.${key}`, into)
    }
    return
  }
  into.set(path, value)
}

export const diffConfigs = (baseline: object, candidate: object): ConfigChange[] => {
  const left = new Map<string, unknown>()
  const right = new Map<string, unknown>()
  flatten(baseline, '', left)
  flatten(candidate, '', right)
  const paths = [...new Set([...left.keys(), ...right.keys()])].toSorted()
  return paths
    .filter((path) => left.get(path) !== right.get(path))
    .map((path) => ({ path, baseline: left.get(path), candidate: right.get(path) }))
}

export const caseOutcomes = (records: ScoreRecord[]): CaseOutcome[] => {
  const byCase = new Map<string, CaseOutcome>()
  for (const record of records) {
    if (record.verdict !== 'pass' && record.verdict !== 'fail') {
      continue
    }
    const outcome = byCase.get(record.caseId) ?? { caseId: record.caseId, passes: 0, trials: 0 }
    outcome.trials++
    outcome.passes += record.verdict === 'pass' ? 1 : 0
    byCase.set(record.caseId, outcome)
  }
  return [...byCase.values()]
}

const headline = (outcomes: CaseOutcome[], seed: number): VariantReport['headline'] => {
  const interval = passRateInterval(outcomes, seed)
  if (interval === undefined || outcomes.length < 2) {
    return undefined
  }
  return { interval, minimumDetectableEffect: minimumDetectableEffect(Math.SQRT2 * passRateStandardError(outcomes)) }
}

const checkSummaries = (records: ScoreRecord[], scoreSet: ScoreSetMeta | undefined): Record<string, CheckSummary> => {
  const info = new Map(scoreSet?.checks.map((check) => [check.name, check]))
  const checks: Record<string, CheckSummary> = {}
  for (const score of records.flatMap((record) => record.scores)) {
    const meta = info.get(score.name)
    const check = (checks[score.name] ??= {
      pass: 0,
      fail: 0,
      error: 0,
      skipped: 0,
      required: meta?.required ?? true,
      ...(meta?.group === undefined ? {} : { group: meta.group })
    })
    if (score.skipped === true) {
      check.skipped++
    } else if (score.error !== undefined) {
      check.error++
    } else if (score.pass === true) {
      check.pass++
    } else if (score.pass === false) {
      check.fail++
    }
  }
  for (const check of Object.values(checks)) {
    const decided = check.pass + check.fail
    if (decided > 0) {
      check.passRate = check.pass / decided
    }
  }
  return Object.fromEntries(
    Object.entries(checks).toSorted(([, left], [, right]) => (left.passRate ?? 1) - (right.passRate ?? 1))
  )
}

const groupSummaries = (checks: Record<string, CheckSummary>): VariantReport['groups'] => {
  const groups: VariantReport['groups'] = {}
  for (const check of Object.values(checks)) {
    if (check.group === undefined) {
      continue
    }
    const group = (groups[check.group] ??= { pass: 0, fail: 0 })
    group.pass += check.pass
    group.fail += check.fail
  }
  for (const group of Object.values(groups)) {
    if (group.pass + group.fail > 0) {
      group.passRate = group.pass / (group.pass + group.fail)
    }
  }
  return groups
}

const crossTables = (records: ScoreRecord[], pairs: [string, string][]): VariantReport['crossTables'] =>
  pairs.map(([first, second]) => {
    const counts = { passPass: 0, passFail: 0, failPass: 0, failFail: 0 }
    for (const record of records) {
      const a = record.scores.find((score) => score.name === first && score.pass !== undefined)?.pass
      const b = record.scores.find((score) => score.name === second && score.pass !== undefined)?.pass
      if (a === undefined || b === undefined) {
        continue
      }
      const key = `${a ? 'pass' : 'fail'}${b ? 'Pass' : 'Fail'}` as keyof typeof counts
      counts[key]++
    }
    return { checks: [first, second], counts }
  })

const steps = (trial: Trial): number => trial.trace.filter((span) => span.kind === 'model').length

const distributions = (trials: Trial[]): VariantReport['distributions'] => {
  const entries = {
    steps: quantiles(trials.map(steps)),
    toolCalls: quantiles(trials.map((trial) => toolCalls(trial).length)),
    tokens: quantiles(
      trials.map((trial) => trial.usage.input + trial.usage.output + trial.usage.cacheRead + trial.usage.cacheWrite)
    ),
    costUsd: quantiles(trials.flatMap((trial) => (trial.costUsd === undefined ? [] : [trial.costUsd]))),
    latencyMs: quantiles(trials.map((trial) => trial.latencyMs))
  }
  const turns = quantiles(trials.map((trial) => trial.turns.length))
  return {
    ...Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined && value.max > 0)),
    ...(turns !== undefined && turns.max > 1 ? { turns } : {})
  }
}

const longestCases = (trials: Trial[]): string[] => {
  const counts = trials.map(steps)
  if (Math.max(0, ...counts) === Math.min(...counts)) {
    return []
  }
  const withSteps = trials.filter((trial) => steps(trial) > 0).toSorted((left, right) => steps(right) - steps(left))
  const count = Math.ceil(withSteps.length * 0.05)
  return [...new Set(withSteps.slice(0, count).map((trial) => trial.caseId))]
}

const variantReport = (
  variant: string,
  config: SystemConfig,
  baselineConfig: SystemConfig,
  trials: Trial[],
  records: ScoreRecord[],
  scoreSet: ScoreSetMeta | undefined,
  seed: number
): VariantReport => {
  const status = { ok: 0, error: 0, infra_error: 0, sim_error: 0 }
  const stopReasons: Record<string, number> = {}
  for (const trial of trials) {
    status[trial.status]++
    stopReasons[trial.stopReason] = (stopReasons[trial.stopReason] ?? 0) + 1
  }
  const verdicts = { pass: 0, fail: 0, error: 0, skipped: 0 }
  for (const record of records) {
    verdicts[record.verdict]++
  }
  const outcomes = caseOutcomes(records)
  const checks = checkSummaries(records, scoreSet)
  const subjectUsd = trials.reduce((total, trial) => total + (trial.costUsd ?? 0), 0)
  const scores = records.flatMap((record) => record.scores)
  const evaluatorTotalUsd = scores.reduce((total, score) => total + (score.source.costUsd ?? 0), 0)
  const evaluatorUsd = scores.reduce((total, score) => total + spentUsd(score), 0)
  const withoutAudit = new Set(trials.filter((trial) => trial.audit.length === 0).map((trial) => trial.id))
  const traceChecks = [
    ...new Set(
      records
        .filter((record) => withoutAudit.has(record.trialId))
        .flatMap((record) => record.scores)
        .filter((score) => score.evidence?.spanIds !== undefined && score.evidence.auditIds === undefined)
        .map((score) => score.name)
    )
  ].toSorted()
  const simulatorUsd = trials.reduce((total, trial) => total + (trial.simulatorCostUsd ?? 0), 0)
  const top = headline(outcomes, seed)
  const reliable = reliability(outcomes, Math.max(...outcomes.map((outcome) => outcome.trials), 1))
  return {
    variant,
    config,
    configChanges: diffConfigs(baselineConfig, config),
    trials: trials.length,
    status,
    completion: {
      rate: trials.length === 0 ? 0 : ((stopReasons['done'] ?? 0) + (stopReasons['stopped'] ?? 0)) / trials.length,
      stopReasons
    },
    verdicts,
    outcomes,
    ...(top === undefined ? {} : { headline: top }),
    ...(reliable === undefined ? {} : { reliability: reliable }),
    checks,
    groups: groupSummaries(checks),
    crossTables: crossTables(records, scoreSet?.crossTables ?? []),
    distributions: distributions(trials),
    longestCases: longestCases(trials),
    cost: {
      subjectUsd,
      unknownTrials: trials.filter((trial) => trial.costUsd === undefined).length,
      simulatorUsd,
      evaluatorUsd,
      evaluatorCachedUsd: evaluatorTotalUsd - evaluatorUsd,
      ...(verdicts.pass === 0 ? {} : { perPassUsd: (subjectUsd + simulatorUsd + evaluatorTotalUsd) / verdicts.pass })
    },
    retries: trials.reduce((total, trial) => total + trial.retries, 0),
    infra: excluded(trials, 'infra_error'),
    sim: excluded(trials, 'sim_error'),
    ...(traceChecks.length === 0 ? {} : { traceOnly: { checks: traceChecks, trials: withoutAudit.size } })
  }
}

export type ReportInput = {
  meta: RunMeta
  trials: Trial[]
  records: ScoreRecord[]
  scoreSetId?: string
  scoreSet?: ScoreSetMeta
  mustPassTags?: string[]
  earlierRecords?: ScoreRecord[]
}

const rerunCases = (caseIds: string[], reports: VariantReport[], earlier: ScoreRecord[]): RerunCase[] =>
  reports.flatMap((report) => {
    const before = new Map(
      caseOutcomes(earlier.filter((record) => record.variant === report.variant)).map((outcome) => [
        outcome.caseId,
        outcome
      ])
    )
    const after = new Map(report.outcomes.map((outcome) => [outcome.caseId, outcome]))
    return caseIds.map((caseId) => {
      const was = before.get(caseId)
      const now = after.get(caseId)
      return {
        caseId,
        variant: report.variant,
        ...(was === undefined ? {} : { before: was }),
        ...(now === undefined ? {} : { after: now })
      }
    })
  })

export const buildReport = ({
  meta,
  trials,
  records,
  scoreSetId,
  scoreSet,
  mustPassTags,
  earlierRecords
}: ReportInput): Report => {
  const suitesSkipped = meta.suites.flatMap((suite) =>
    Object.entries(suite.skipped ?? {}).map(([reason, count]) => `${suite.name}: ${count} ${reason}`)
  )
  const variants = Object.entries(meta.subjects)
  const baseline = variants[0]?.[1] as SystemConfig
  const built = variants.map(([variant, config]) =>
    variantReport(
      variant,
      config,
      baseline,
      trials.filter((trial) => trial.variant === variant),
      records.filter((record) => record.variant === variant),
      scoreSet,
      meta.seed
    )
  )
  const reports =
    meta.failedIn === undefined ? built : built.map(({ headline: _, reliability: __, ...report }) => report)
  const tagged =
    mustPassTags === undefined || mustPassTags.length === 0
      ? undefined
      : new Set(
          meta.cases
            .filter((testCase) => testCase.tags.some((tag) => mustPassTags.includes(tag)))
            .map((testCase) => testCase.id)
        )
  const failures =
    tagged === undefined
      ? []
      : reports.flatMap((report) =>
          report.outcomes
            .filter((outcome) => tagged.has(outcome.caseId) && outcome.passes < outcome.trials)
            .map((outcome) => ({
              caseId: outcome.caseId,
              variant: report.variant,
              passes: outcome.passes,
              trials: outcome.trials
            }))
        )
  return {
    run: meta.id,
    task: meta.task,
    ...(meta.label === undefined ? {} : { label: meta.label }),
    k: meta.k,
    ...(scoreSetId === undefined ? {} : { scoreSetId }),
    ...(meta.stoppedReason === undefined ? {} : { stoppedReason: meta.stoppedReason, skipped: meta.skipped ?? 0 }),
    ...(scoreSet?.unscored === undefined ? {} : { unscored: scoreSet.unscored }),
    ...(suitesSkipped.length === 0 ? {} : { suitesSkipped }),
    ...(mustPassTags === undefined || mustPassTags.length === 0 ? {} : { mustPass: { tags: mustPassTags, failures } }),
    ...(meta.failedIn === undefined
      ? {}
      : {
          failedIn: {
            run: meta.failedIn,
            cases: rerunCases(
              meta.cases.map((testCase) => testCase.id),
              reports,
              earlierRecords ?? []
            )
          }
        }),
    variants: reports
  }
}
