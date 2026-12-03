import { type ConfigChange, caseOutcomes, diffConfigs } from '~/report.ts'
import type { SimulatorConfig } from '~/simulator.ts'
import { type CaseOutcome, type PairedComparison, pairedCompare, unpairedCompare } from '~/stats.ts'
import type { RunMeta, ScoreRecord, ScoreSetMeta } from '~/store.ts'
import type { SystemConfig } from '~/system-config.ts'
import type { Trial } from '~/trial.ts'

export type Side = {
  run: string
  label?: string
  variant: string
  seed: number
  inputHashes: Map<string, string>
  outcomes: CaseOutcome[]
  config: SystemConfig
  simulator?: SimulatorConfig
  checks?: { name: string; version: string }[]
  perPassUsd?: number
}

export type StoredRun = { meta: RunMeta; trials: Trial[]; records: ScoreRecord[]; scoreSet?: ScoreSetMeta }

type Described = { run: string; variant: string; label?: string; simulator?: string; perPassUsd?: number }

export type Comparison = {
  baseline: Described
  candidate: Described
  stats?: PairedComparison
  fixed: string[]
  broken: string[]
  excluded: { caseId: string; reason: string }[]
  configChanges: ConfigChange[]
  checkChanges: string[]
}

export const perPassUsd = (run: StoredRun, variant: string): number | undefined => {
  const trials = run.trials.filter((trial) => trial.variant === variant)
  const records = run.records.filter((record) => record.variant === variant)
  const passes = records.filter((record) => record.verdict === 'pass').length
  const cost =
    trials.reduce((sum, trial) => sum + (trial.costUsd ?? 0) + (trial.simulatorCostUsd ?? 0), 0) +
    records.flatMap((record) => record.scores).reduce((sum, score) => sum + (score.source.costUsd ?? 0), 0)
  return passes === 0 ? undefined : cost / passes
}

export const runSide = (run: StoredRun, variant: string): Side => {
  const cost = perPassUsd(run, variant)
  return {
    run: run.meta.id,
    ...(run.meta.label === undefined ? {} : { label: run.meta.label }),
    variant,
    seed: run.meta.seed,
    inputHashes: new Map(run.meta.cases.map((testCase) => [testCase.id, testCase.inputHash])),
    outcomes: caseOutcomes(run.records.filter((record) => record.variant === variant)),
    config: run.meta.subjects[variant] as SystemConfig,
    ...(run.meta.simulator === undefined ? {} : { simulator: run.meta.simulator }),
    ...(run.scoreSet === undefined
      ? {}
      : { checks: run.scoreSet.checks.map(({ name, version }) => ({ name, version })) }),
    ...(cost === undefined ? {} : { perPassUsd: cost })
  }
}

const describe = (side: Side): Described => ({
  run: side.run,
  variant: side.variant,
  ...(side.label === undefined ? {} : { label: side.label }),
  ...(side.simulator === undefined ? {} : { simulator: side.simulator.model }),
  ...(side.perPassUsd === undefined ? {} : { perPassUsd: side.perPassUsd })
})

const checkChanges = (baseline?: Side['checks'], candidate?: Side['checks']): string[] => {
  if (baseline === undefined || candidate === undefined) {
    return []
  }
  const before = new Map(baseline.map((check) => [check.name, check.version]))
  const after = new Map(candidate.map((check) => [check.name, check.version]))
  const names = [...new Set([...before.keys(), ...after.keys()])].toSorted()
  return names.flatMap((name) => {
    const from = before.get(name)
    const to = after.get(name)
    if (from === to) {
      return []
    }
    return [
      from === undefined ? `${name} added` : to === undefined ? `${name} removed` : `${name} version ${from} -> ${to}`
    ]
  })
}

export const compareSides = (baseline: Side, candidate: Side): Comparison => {
  const baseCases = baseline.inputHashes
  const candidateCases = candidate.inputHashes
  const baseOutcomes = new Map(baseline.outcomes.map((outcome) => [outcome.caseId, outcome]))
  const candidateOutcomes = new Map(candidate.outcomes.map((outcome) => [outcome.caseId, outcome]))
  const excluded: Comparison['excluded'] = []
  const pairs: { baseline: CaseOutcome; candidate: CaseOutcome }[] = []
  for (const id of [...new Set([...baseCases.keys(), ...candidateCases.keys()])].toSorted()) {
    const before = baseCases.get(id)
    const after = candidateCases.get(id)
    if (before === undefined || after === undefined) {
      excluded.push({ caseId: id, reason: before === undefined ? 'only in candidate' : 'only in baseline' })
      continue
    }
    if (before !== after) {
      excluded.push({ caseId: id, reason: 'input changed' })
      continue
    }
    const left = baseOutcomes.get(id)
    const right = candidateOutcomes.get(id)
    if (left === undefined || right === undefined) {
      excluded.push({ caseId: id, reason: 'no scored trials' })
      continue
    }
    pairs.push({ baseline: left, candidate: right })
  }
  const shared = [...baseCases.keys()].some((id) => candidateCases.has(id))
  const stats = shared
    ? pairedCompare(pairs, baseline.seed)
    : unpairedCompare([...baseOutcomes.values()], [...candidateOutcomes.values()])
  const passedAll = (outcome: CaseOutcome) => outcome.passes === outcome.trials
  return {
    baseline: describe(baseline),
    candidate: describe(candidate),
    ...(stats === undefined ? {} : { stats }),
    fixed: pairs
      .filter((pair) => !passedAll(pair.baseline) && passedAll(pair.candidate))
      .map((pair) => pair.baseline.caseId),
    broken: pairs
      .filter((pair) => passedAll(pair.baseline) && !passedAll(pair.candidate))
      .map((pair) => pair.baseline.caseId),
    excluded: shared ? excluded : [],
    configChanges: [
      ...diffConfigs(baseline.config, candidate.config),
      ...diffConfigs({ simulator: baseline.simulator }, { simulator: candidate.simulator })
    ],
    checkChanges: checkChanges(baseline.checks, candidate.checks)
  }
}

export type ScoreSetComparison = {
  trials: number
  agreement: number
  changed: { trialId: string; from: string; to: string }[]
}

export const compareScoreSets = (first: ScoreRecord[], second: ScoreRecord[]): ScoreSetComparison => {
  const after = new Map(second.map((record) => [record.trialId, record.verdict]))
  const shared = first.filter((record) => after.has(record.trialId))
  const changed = shared
    .filter((record) => after.get(record.trialId) !== record.verdict)
    .map((record) => ({ trialId: record.trialId, from: record.verdict, to: after.get(record.trialId) as string }))
  return { trials: shared.length, agreement: shared.length === 0 ? 1 : 1 - changed.length / shared.length, changed }
}
