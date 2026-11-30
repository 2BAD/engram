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

export const evaluateRules = (report: Report, comparison: Comparison | undefined, options: CiOptions): RuleResult[] => {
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
  if (comparison !== undefined && options.margin !== undefined) {
    const { stats } = comparison
    results.push(
      stats === undefined
        ? { rule: 'non-inferiority', pass: false, detail: 'no case was scored on both sides' }
        : {
            rule: 'non-inferiority',
            pass: stats.delta.low >= -options.margin,
            detail: `change ${percent(stats.delta.estimate)}, lower bound ${percent(stats.delta.low)} (margin -${percent(options.margin)}, ${stats.cases} cases)`
          }
    )
  }
  if (comparison !== undefined && options.maxCostIncrease !== undefined) {
    const before = comparison.baseline.perPassUsd
    const after = comparison.candidate.perPassUsd
    results.push(
      before === undefined || after === undefined
        ? { rule: 'cost per passing trial', pass: true, detail: 'not enough priced passing trials to compare' }
        : {
            rule: 'cost per passing trial',
            pass: after <= before * (1 + options.maxCostIncrease),
            detail: `$${before.toFixed(4)} -> $${after.toFixed(4)} (limit +${percent(options.maxCostIncrease)})`
          }
    )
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
