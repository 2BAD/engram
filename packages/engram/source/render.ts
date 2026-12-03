import type { Comparison, ScoreSetComparison } from '~/compare.ts'
import type { Lint } from '~/lints.ts'
import type { Report, VariantReport } from '~/report.ts'

const percent = (value: number | undefined): string => (value === undefined ? '-' : `${(value * 100).toFixed(1)}%`)
const points = (value: number): string => `${(value * 100).toFixed(1)} pp`
const usd = (value: number): string => `$${value > 0 && value < 0.01 ? value.toFixed(6) : value.toFixed(4)}`
const counts = (record: Record<string, number>): string =>
  Object.entries(record)
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `${name} ${count}`)
    .join(', ')

const show = (value: unknown): string => {
  if (value === undefined) {
    return '(none)'
  }
  const text = JSON.stringify(value)
  return text.length > 80 ? `${text.slice(0, 60)}... (${text.length} characters)` : text
}

const renderVariant = (report: Report, variant: VariantReport): string[] => {
  const lines = [variant.variant]
  const { headline, reliability } = variant
  if (report.failedIn !== undefined) {
    const outcome = (entry: { passes: number; trials: number } | undefined): string =>
      entry === undefined ? 'not scored' : `${entry.passes}/${entry.trials}`
    lines.push(
      ...report.failedIn.cases
        .filter((entry) => entry.variant === variant.variant)
        .map((entry) => `  ${entry.caseId}: was ${outcome(entry.before)}, now ${outcome(entry.after)}`)
    )
  } else if (headline === undefined) {
    lines.push(`  pass rate ${percent(reliability?.passAt1)}  (too few scored cases for an interval)`)
  } else {
    const { interval } = headline
    lines.push(
      `  pass rate ${percent(interval.estimate)} [${percent(interval.low)}, ${percent(interval.high)}] (${interval.method}, ${variant.outcomes.length} cases)  smallest detectable change ${points(headline.minimumDetectableEffect)}`
    )
  }
  if (reliability?.passAllK !== undefined) {
    lines.push(
      `  pass^${report.k} ${percent(reliability.passAllK)}  pass@1 ${percent(reliability.passAt1)}  gap ${points(reliability.passAt1 - reliability.passAllK)}  consistency ${percent(reliability.consistency)}  flaky ${reliability.flaky} cases${reliability.repeatVarianceShare === undefined ? '' : `  variance from repeats ${percent(reliability.repeatVarianceShare)}`}`
    )
  }
  lines.push(
    `  completion ${percent(variant.completion.rate)} (${counts(variant.completion.stopReasons)})`,
    `  trials ${variant.trials}  ${counts(variant.status)}  retries ${variant.retries}`
  )
  if (variant.infra.invalid) {
    lines.push(
      `  INVALID: ${percent(variant.infra.rate)} of trials hit infrastructure errors (limit 5%): ${variant.infra.cases.join(', ')}`
    )
  } else if (variant.infra.cases.length > 0) {
    lines.push(`  infrastructure errors in cases ${variant.infra.cases.join(', ')} (left out of the pass rate)`)
  }
  if (variant.traceOnly !== undefined) {
    lines.push(
      `  ${variant.traceOnly.trials} trials have no audit records: ${variant.traceOnly.checks.join(', ')} read the agent's own trace`
    )
  }
  if (variant.sim.invalid) {
    lines.push(
      `  INVALID: ${percent(variant.sim.rate)} of trials hit simulated user errors (limit 5%): ${variant.sim.cases.join(', ')}`
    )
  } else if (variant.sim.cases.length > 0) {
    lines.push(`  simulated user errors in cases ${variant.sim.cases.join(', ')} (left out of the pass rate)`)
  }
  for (const change of variant.configChanges) {
    lines.push(`  config ${change.path}: ${show(change.baseline)} -> ${show(change.candidate)}`)
  }
  const groups = Object.entries(variant.groups)
  if (groups.length > 0) {
    lines.push(`  groups ${groups.map(([name, group]) => `${name} ${percent(group.passRate)}`).join('  ')}`)
  }
  for (const [name, check] of Object.entries(variant.checks)) {
    lines.push(
      `  ${name}: ${percent(check.passRate)}  (pass ${check.pass}, fail ${check.fail}, error ${check.error}, skipped ${check.skipped})${check.required ? '' : '  diagnostic'}`
    )
  }
  for (const table of variant.crossTables) {
    const [first, second] = table.checks
    lines.push(
      `  ${first} x ${second}: both pass ${table.counts.passPass}, only ${first} ${table.counts.passFail}, only ${second} ${table.counts.failPass}, neither ${table.counts.failFail}`
    )
  }
  for (const [name, quantile] of Object.entries(variant.distributions)) {
    const format = name === 'costUsd' ? usd : (value: number) => String(value)
    lines.push(
      `  ${name} p50 ${format(quantile.p50)}  p90 ${format(quantile.p90)}  p99 ${format(quantile.p99)}  max ${format(quantile.max)}`
    )
  }
  if (variant.longestCases.length > 0) {
    lines.push(`  most steps: ${variant.longestCases.join(', ')}`)
  }
  lines.push(
    `  cost subject ${usd(variant.cost.subjectUsd)}${variant.cost.simulatorUsd === 0 ? '' : `  simulated user ${usd(variant.cost.simulatorUsd)}`}  evaluators ${usd(variant.cost.evaluatorUsd)}${variant.cost.evaluatorCachedUsd === 0 ? '' : ` (cached ${usd(variant.cost.evaluatorCachedUsd)})`}${variant.cost.perPassUsd === undefined ? '' : `  per passing trial ${usd(variant.cost.perPassUsd)}`}${variant.cost.unknownTrials === 0 ? '' : `  (${variant.cost.unknownTrials} trials use models without a price)`}`
  )
  return lines
}

export const renderReport = (report: Report): string => {
  const lines = [
    `run ${report.run}  task ${report.task}${report.label === undefined ? '' : `  label ${report.label}`}  k=${report.k}`,
    report.scoreSetId === undefined ? 'not scored yet: run `engram score` first' : `score set ${report.scoreSetId}`
  ]
  if (report.unscored !== undefined) {
    lines.push(
      `scoring stopped at the cost limit with ${report.unscored} trials not scored: the pass rates cover the scored trials only`
    )
  }
  if (report.suitesSkipped !== undefined) {
    lines.push(`suites skipped ${report.suitesSkipped.join(', ')}`)
  }
  if (report.stoppedReason === 'max_cost') {
    lines.push(`stopped at the cost limit with ${report.skipped ?? 0} trials not run: continue with --resume`)
  }
  if (report.failedIn !== undefined) {
    lines.push(
      `only cases that failed in run ${report.failedIn.run}: results per case, no pass rate, because cases picked for failing pass more often on a rerun by chance`
    )
  }
  if (report.mustPass !== undefined) {
    const { failures, tags } = report.mustPass
    lines.push(
      failures.length === 0
        ? `must-pass (${tags.join(', ')}): all passed every repeat`
        : `MUST-PASS FAILURES (${tags.join(', ')}): ${failures.map((failure) => `${failure.caseId} on ${failure.variant} ${failure.passes}/${failure.trials}`).join('; ')}`
    )
  }
  for (const variant of report.variants) {
    lines.push('', ...renderVariant(report, variant))
  }
  return lines.join('\n')
}

export const renderLints = (lints: Lint[]): string =>
  lints.length === 0 ? '' : `\nlints\n${lints.map((lint) => `  ${lint.code}: ${lint.message}`).join('\n')}`

const signed = (value: number): string => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)} pp`

const side = (entry: Comparison['baseline']): string =>
  `${entry.run} ${entry.variant}${entry.label === undefined ? '' : ` (${entry.label})`}`

export const renderComparison = (comparison: Comparison, lints: Lint[]): string => {
  const lines = [`baseline  ${side(comparison.baseline)}`, `candidate ${side(comparison.candidate)}`]
  const { stats } = comparison
  if (stats === undefined) {
    lines.push('no case was scored on both sides')
  } else {
    lines.push(
      `pass rate ${percent(stats.baseline)} -> ${percent(stats.candidate)}  change ${signed(stats.delta.estimate)} [${signed(stats.delta.low)}, ${signed(stats.delta.high)}] (${stats.paired ? '' : 'unpaired, '}${stats.delta.method}, ${stats.cases} cases)  p = ${stats.pValue.toFixed(3)}  smallest detectable change ${points(stats.minimumDetectableEffect)}`,
      stats.pValue >= 0.05
        ? 'no difference detected at the 5% level'
        : `candidate is ${stats.delta.estimate > 0 ? 'better' : 'worse'} (significant at the 5% level)`
    )
  }
  if (comparison.broken.length > 0) {
    lines.push(`broken (${comparison.broken.length}): ${comparison.broken.join(', ')}`)
  }
  if (comparison.fixed.length > 0) {
    lines.push(`fixed (${comparison.fixed.length}): ${comparison.fixed.join(', ')}`)
  }
  if (comparison.excluded.length > 0) {
    lines.push(
      `excluded (${comparison.excluded.length}): ${comparison.excluded.map((entry) => `${entry.caseId} (${entry.reason})`).join(', ')}`
    )
  }
  const { simulator } = comparison.baseline
  if (simulator !== undefined && simulator === comparison.candidate.simulator) {
    lines.push(`simulated user ${simulator} on both sides`)
  }
  for (const change of comparison.configChanges) {
    lines.push(`config ${change.path}: ${show(change.baseline)} -> ${show(change.candidate)}`)
  }
  if (comparison.baseline.perPassUsd !== undefined && comparison.candidate.perPassUsd !== undefined) {
    lines.push(
      `cost per passing trial ${usd(comparison.baseline.perPassUsd)} -> ${usd(comparison.candidate.perPassUsd)}`
    )
  }
  return `${lines.join('\n')}${renderLints(lints)}`
}

export const renderScoreSetComparison = (first: string, second: string, comparison: ScoreSetComparison): string =>
  [
    `score sets ${first} and ${second} agree on ${percent(comparison.agreement)} of ${comparison.trials} trials`,
    ...comparison.changed.map((change) => `  ${change.trialId}: ${change.from} -> ${change.to}`)
  ].join('\n')
