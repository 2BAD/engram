import type { Comparison } from '~/compare.ts'
import type { Report } from '~/report.ts'
import type { RunMeta, ScoreRecord } from '~/store.ts'
import { toolCalls } from '~/tools.ts'
import type { Trial } from '~/trial.ts'

export type Lint = { code: string; message: string }

export type LintContext = {
  meta: RunMeta
  trials: Trial[]
  records: ScoreRecord[]
  calibration?: Map<string, number | undefined>
  minimumKappa?: number
}

const family = (modelId: string): string => (modelId.split(':').at(-1) ?? modelId).split(/[-_.]/)[0] ?? modelId

const isAgentRun = (trials: Trial[]): boolean =>
  trials.some((trial) => toolCalls(trial).length > 0 || trial.trace.filter((span) => span.kind === 'model').length > 1)

export const reportLints = (report: Report, context: LintContext): Lint[] => {
  const lints: Lint[] = []
  const { meta, trials, records } = context
  const imported = meta.cases.length > 0 && meta.cases.every((testCase) => testCase.origin === 'imported')
  if (meta.k === 1 && !imported && isAgentRun(trials)) {
    lints.push({
      code: 'single-repeat-agent',
      message: 'k = 1 on an agent run: one try per case measures luck as much as quality, use -k 3 or more'
    })
  }
  const judgeScores = records
    .flatMap((record) => record.scores)
    .filter((score) => score.source.kind === 'judge' && score.source.model !== undefined)
  const judgeModels = new Map(judgeScores.map((score) => [score.name, score.source.model as string]))
  const variantFamilies = new Set(
    Object.values(meta.variants).flatMap((config) => config.models.map((model) => family(model.id)))
  )
  for (const [check, model] of judgeModels) {
    if (variantFamilies.has(family(model))) {
      lints.push({
        code: 'same-family-judge',
        message: `judge ${check} uses ${model}, the same model family as a variant: judges tend to prefer their own family`
      })
    }
    if (model.includes('latest')) {
      lints.push({
        code: 'model-alias',
        message: `judge ${check} uses the alias ${model}: pin a model id so scores stay comparable`
      })
    }
    if (
      context.calibration !== undefined &&
      report.variants.some((variant) => variant.checks[check]?.required === true)
    ) {
      const kappa = context.calibration.get(check)
      if (!context.calibration.has(check)) {
        lints.push({
          code: 'uncalibrated-judge',
          message: `required judge ${check} has no calibration: label trials with engram label and run engram judge calibrate ${check}`
        })
      } else if (kappa === undefined || kappa < (context.minimumKappa ?? 0.6)) {
        lints.push({
          code: 'weak-judge',
          message: `required judge ${check} agrees with humans at kappa ${kappa === undefined ? '-' : kappa.toFixed(2)}, below ${context.minimumKappa ?? 0.6}`
        })
      }
    }
  }
  const simulator = meta.simulator?.model
  if (simulator !== undefined && variantFamilies.has(family(simulator))) {
    lints.push({
      code: 'same-family-simulator',
      message: `the simulated user uses ${simulator}, the same model family as a variant: results can be inflated when the agent talks to its own family`
    })
  }
  const outcomes = report.variants.flatMap((variant) => variant.outcomes)
  if (outcomes.length > 0 && !imported) {
    const neverFailed = new Set(
      outcomes.filter((outcome) => outcome.passes === outcome.trials).map((outcome) => outcome.caseId)
    )
    const failedSomewhere = new Set(
      outcomes.filter((outcome) => outcome.passes < outcome.trials).map((outcome) => outcome.caseId)
    )
    const always = [...neverFailed].filter((id) => !failedSomewhere.has(id))
    if (failedSomewhere.size === 0) {
      lints.push({
        code: 'saturated-suite',
        message: 'every case passed every repeat in every variant: the suite cannot show improvements, add harder cases'
      })
    } else if (always.length * 2 > new Set(outcomes.map((outcome) => outcome.caseId)).size) {
      lints.push({
        code: 'cases-never-fail',
        message: `${always.length} cases never failed in any variant: they add cost without telling variants apart`
      })
    }
  }
  for (const variant of report.variants) {
    const consistency = variant.reliability?.consistency
    if (meta.k > 1 && consistency !== undefined && consistency < 0.8) {
      lints.push({
        code: 'low-consistency',
        message: `${variant.variant} repeats agree only ${(consistency * 100).toFixed(0)}% of the time: results are noisy, raise k or reduce randomness`
      })
    }
    const steps = variant.distributions.steps
    if (steps !== undefined && steps.p50 > 0 && steps.p99 > 3 * steps.p50) {
      lints.push({
        code: 'long-tail-steps',
        message: `${variant.variant} p99 steps (${steps.p99}) is over 3x the median (${steps.p50}): read ${variant.longestCases.join(', ')}`
      })
    }
  }
  const holdout = meta.cases.filter((testCase) => testCase.split === 'holdout').length
  if (holdout > 0) {
    lints.push({
      code: 'holdout-used',
      message: `this run includes ${holdout} holdout cases: use the holdout only for final checks, tuning against it makes it a dev set`
    })
  }
  const labeled = meta.cases.filter((testCase) => testCase.labelSource !== undefined)
  if (labeled.length > 0 && labeled.every((testCase) => testCase.labelSource !== 'human')) {
    lints.push({
      code: 'silver-labels',
      message:
        'no case has human labels: every label came from a model or an import, so the suite inherits their errors'
    })
  }
  return lints
}

export const compareLints = (comparison: Comparison): Lint[] => {
  const lints: Lint[] = []
  const paths = comparison.configChanges.map((change) => change.path)
  if (paths.some((path) => path.startsWith('runtime.'))) {
    lints.push({
      code: 'runtime-changed',
      message:
        'the runs use different runtimes: part of the difference may come from the runtime, not the change you made'
    })
  }
  if (paths.some((path) => path.startsWith('limits.'))) {
    lints.push({
      code: 'limits-changed',
      message: 'the runs use different limits (steps, turns, time or cost): compare with equal limits'
    })
  }
  if (paths.some((path) => path.startsWith('simulator'))) {
    lints.push({
      code: 'simulator-changed',
      message:
        'the runs use different simulated users: part of the difference may come from the user, not the change you made'
    })
  }
  if (comparison.stats?.paired === false) {
    lints.push({
      code: 'unpaired-compare',
      message:
        'the runs share no cases, so the comparison is unpaired: a change in the mix of inputs can explain the difference as well as a change in quality'
    })
  }
  if (comparison.checkChanges.length > 0) {
    lints.push({
      code: 'checks-changed',
      message: `the runs were scored with different checks (${comparison.checkChanges.join('; ')}): rescore both with the same checks`
    })
  }
  const before = comparison.baseline.perPassUsd
  const after = comparison.candidate.perPassUsd
  if (before !== undefined && after !== undefined && after > before * 1.1) {
    lints.push({
      code: 'cost-per-pass-up',
      message: `cost per passing trial rose ${(((after - before) / before) * 100).toFixed(0)}% ($${before.toFixed(4)} -> $${after.toFixed(4)})`
    })
  }
  return lints
}
