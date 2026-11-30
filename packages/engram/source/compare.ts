import { type ConfigChange, caseOutcomes, diffConfigs } from '~/report.ts'
import { type CaseOutcome, type PairedComparison, pairedCompare, unpairedCompare } from '~/stats.ts'
import type { RunMeta, ScoreRecord, ScoreSetMeta } from '~/store.ts'
import type { SystemConfig } from '~/system-config.ts'
import type { Trial } from '~/trial.ts'

export type Side = {
  meta: RunMeta
  variant: string
  trials: Trial[]
  records: ScoreRecord[]
  scoreSet?: ScoreSetMeta
}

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

const perPass = (side: Side): number | undefined => {
  const trials = side.trials.filter((trial) => trial.variant === side.variant)
  const records = side.records.filter((record) => record.variant === side.variant)
  const passes = records.filter((record) => record.verdict === 'pass').length
  const cost =
    trials.reduce((sum, trial) => sum + (trial.costUsd ?? 0) + (trial.simulatorCostUsd ?? 0), 0) +
    records.flatMap((record) => record.scores).reduce((sum, score) => sum + (score.source.costUsd ?? 0), 0)
  return passes === 0 ? undefined : cost / passes
}

const describe = (side: Side) => {
  const cost = perPass(side)
  return {
    run: side.meta.id,
    variant: side.variant,
    ...(side.meta.label === undefined ? {} : { label: side.meta.label }),
    ...(side.meta.simulator === undefined ? {} : { simulator: side.meta.simulator.model }),
    ...(cost === undefined ? {} : { perPassUsd: cost })
  }
}

const checkChanges = (baseline?: ScoreSetMeta, candidate?: ScoreSetMeta): string[] => {
  if (baseline === undefined || candidate === undefined) {
    return []
  }
  const before = new Map(baseline.checks.map((check) => [check.name, check.version]))
  const after = new Map(candidate.checks.map((check) => [check.name, check.version]))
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
  const baseCases = new Map(baseline.meta.cases.map((testCase) => [testCase.id, testCase]))
  const candidateCases = new Map(candidate.meta.cases.map((testCase) => [testCase.id, testCase]))
  const baseOutcomes = new Map(
    caseOutcomes(baseline.records.filter((record) => record.variant === baseline.variant)).map((outcome) => [
      outcome.caseId,
      outcome
    ])
  )
  const candidateOutcomes = new Map(
    caseOutcomes(candidate.records.filter((record) => record.variant === candidate.variant)).map((outcome) => [
      outcome.caseId,
      outcome
    ])
  )
  const excluded: Comparison['excluded'] = []
  const pairs: { baseline: CaseOutcome; candidate: CaseOutcome }[] = []
  for (const id of [...new Set([...baseCases.keys(), ...candidateCases.keys()])].toSorted()) {
    const before = baseCases.get(id)
    const after = candidateCases.get(id)
    if (before === undefined || after === undefined) {
      excluded.push({ caseId: id, reason: before === undefined ? 'only in candidate' : 'only in baseline' })
      continue
    }
    if (before.inputHash !== after.inputHash) {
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
    ? pairedCompare(pairs, baseline.meta.seed)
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
      ...diffConfigs(
        baseline.meta.subjects[baseline.variant] as SystemConfig,
        candidate.meta.subjects[candidate.variant] as SystemConfig
      ),
      ...diffConfigs({ simulator: baseline.meta.simulator }, { simulator: candidate.meta.simulator })
    ],
    checkChanges: checkChanges(baseline.scoreSet, candidate.scoreSet)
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
