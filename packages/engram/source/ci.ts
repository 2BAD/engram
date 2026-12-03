import type { Comparison } from '~/compare.ts'
import type { Report } from '~/report.ts'

export type RuleResult = { rule: string; pass: boolean; detail: string }

export type CiOptions = {
  maxInfraRate: number
  margin?: number
  maxCostIncrease?: number
  minimumKappa?: number
  calibration?: Map<string, number | undefined>
}

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`

const defaultMargin = 0.05

const nonInferiority = (variant: string, comparison: Comparison, margin: number): RuleResult => {
  const rule = `non-inferiority ${variant}`
  const { stats } = comparison
  if (stats === undefined) {
    return { rule, pass: false, detail: 'no case was scored on both sides' }
  }
  const broken = comparison.broken.length === 0 ? '' : `, broke ${comparison.broken.join(', ')}`
  return {
    rule,
    pass: stats.delta.low >= -margin,
    detail: `change ${percent(stats.delta.estimate)}, lower bound ${percent(stats.delta.low)} (margin -${percent(margin)}, ${stats.cases} cases)${broken}`
  }
}

const costRule = (variant: string, comparison: Comparison, maxCostIncrease: number): RuleResult => {
  const rule = `cost per passing trial ${variant}`
  const before = comparison.baseline.perPassUsd
  const after = comparison.candidate.perPassUsd
  return before === undefined || after === undefined
    ? { rule, pass: true, detail: 'not enough priced passing trials to compare' }
    : {
        rule,
        pass: after <= before * (1 + maxCostIncrease),
        detail: `$${before.toFixed(4)} -> $${after.toFixed(4)} (limit +${percent(maxCostIncrease)})`
      }
}

const baselineRules = (comparisons: Record<string, Comparison | undefined>, options: CiOptions): RuleResult[] => {
  const checkChanges = Object.values(comparisons).find((comparison) => comparison !== undefined)?.checkChanges ?? []
  const results: RuleResult[] = []
  if (checkChanges.length > 0) {
    results.push({
      rule: 'baseline checks',
      pass: false,
      detail: `the baseline was scored with other checks (${checkChanges.join('; ')}): save the baseline again`
    })
  }
  for (const [variant, comparison] of Object.entries(comparisons)) {
    if (comparison === undefined) {
      results.push({
        rule: `baseline ${variant}`,
        pass: false,
        detail: 'the baseline has no such variant: save the baseline again'
      })
      continue
    }
    if (checkChanges.length === 0) {
      results.push(nonInferiority(variant, comparison, options.margin ?? defaultMargin))
    }
    if (options.maxCostIncrease !== undefined) {
      results.push(costRule(variant, comparison, options.maxCostIncrease))
    }
  }
  return results
}

export const evaluateRules = (
  report: Report,
  comparisons: Record<string, Comparison | undefined> | undefined,
  options: CiOptions
): RuleResult[] => {
  const results: RuleResult[] = []
  if (report.mustPass !== undefined) {
    const { failures, tags } = report.mustPass
    results.push({
      rule: `must-pass ${tags.join(', ')}`,
      pass: failures.length === 0,
      detail:
        failures.length === 0
          ? 'every tagged case passed every repeat'
          : failures
              .map((failure) => `${failure.caseId} on ${failure.variant} passed ${failure.passes}/${failure.trials}`)
              .join('; ')
    })
  }
  for (const variant of report.variants) {
    results.push({
      rule: `infra errors ${variant.variant}`,
      pass: variant.infra.rate <= options.maxInfraRate,
      detail: `${percent(variant.infra.rate)} of trials (limit ${percent(options.maxInfraRate)})`
    })
    if (variant.sim.rate > 0) {
      results.push({
        rule: `simulated user errors ${variant.variant}`,
        pass: variant.sim.rate <= options.maxInfraRate,
        detail: `${percent(variant.sim.rate)} of trials (limit ${percent(options.maxInfraRate)})`
      })
    }
  }
  if (comparisons !== undefined) {
    results.push(...baselineRules(comparisons, options))
  }
  if (options.minimumKappa !== undefined) {
    const required = new Set(
      report.variants.flatMap((variant) =>
        Object.entries(variant.checks)
          .filter(([, check]) => check.required)
          .map(([name]) => name)
      )
    )
    for (const name of required) {
      if (options.calibration?.has(name) !== true) {
        continue
      }
      const kappa = options.calibration.get(name)
      results.push({
        rule: `calibration ${name}`,
        pass: kappa !== undefined && kappa >= options.minimumKappa,
        detail: `kappa ${kappa === undefined ? '-' : kappa.toFixed(2)} (minimum ${options.minimumKappa})`
      })
    }
  }
  return results
}

const escapeXml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export const junit = (suite: string, results: RuleResult[]): string => {
  const failures = results.filter((result) => !result.pass).length
  const cases = results.map((result) =>
    result.pass
      ? `  <testcase classname="engram" name="${escapeXml(result.rule)}"/>`
      : `  <testcase classname="engram" name="${escapeXml(result.rule)}">\n    <failure message="${escapeXml(result.detail)}"/>\n  </testcase>`
  )
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="${escapeXml(suite)}" tests="${results.length}" failures="${failures}">`,
    ...cases,
    '</testsuite>',
    ''
  ].join('\n')
}

export const markdown = (title: string, results: RuleResult[]): string =>
  [
    `### ${title}: ${results.every((result) => result.pass) ? 'passed' : 'failed'}`,
    '',
    '| Rule | Result | Detail |',
    '| --- | --- | --- |',
    ...results.map(
      (result) => `| ${result.rule} | ${result.pass ? 'pass' : 'FAIL'} | ${result.detail.replaceAll('|', '\\|')} |`
    ),
    ''
  ].join('\n')
