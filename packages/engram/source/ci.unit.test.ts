import { describe, expect, it } from 'vitest'
import { evaluateRules, junit, markdown } from '~/ci.ts'
import type { Comparison } from '~/compare.ts'
import type { Report } from '~/report.ts'

const report = {
  run: 'r',
  task: 't',
  k: 1,
  mustPass: { tags: ['critical'], failures: [{ caseId: 'a', variant: 'base', passes: 0, trials: 1 }] },
  variants: [
    {
      variant: 'base',
      infra: { rate: 0.1, cases: ['b'], invalid: true },
      sim: { rate: 0, cases: [], invalid: false },
      checks: { tone: { required: true } }
    }
  ]
} as unknown as Report

const comparison = (low: number, before?: number, after?: number, checkChanges: string[] = []) =>
  ({
    baseline: { run: 'r1', variant: 'base', ...(before === undefined ? {} : { perPassUsd: before }) },
    candidate: { run: 'r2', variant: 'base', ...(after === undefined ? {} : { perPassUsd: after }) },
    stats: {
      cases: 40,
      baseline: 0.8,
      candidate: 0.78,
      delta: { estimate: -0.02, low, high: 0.03, method: 'bootstrap' },
      pValue: 0.4,
      minimumDetectableEffect: 0.1
    },
    fixed: [],
    broken: ['a'],
    excluded: [],
    configChanges: [],
    checkChanges
  }) as unknown as Comparison

describe('evaluateRules', () => {
  it('fails must-pass, infra, non-inferiority, cost and calibration rules', () => {
    const results = evaluateRules(
      report,
      { base: comparison(-0.08, 0.01, 0.02) },
      {
        maxInfraRate: 0.05,
        margin: 0.05,
        maxCostIncrease: 0.2,
        minimumKappa: 0.6,
        calibration: new Map([['tone', 0.4]])
      }
    )
    expect(results.map((result) => [result.rule, result.pass])).toEqual([
      ['must-pass critical', false],
      ['infra errors base', false],
      ['non-inferiority base', false],
      ['cost per passing trial base', false],
      ['calibration tone', false]
    ])
  })

  it('passes rules that hold and skips what cannot be measured', () => {
    const passing = {
      ...report,
      mustPass: { tags: ['critical'], failures: [] },
      variants: [{ ...report.variants[0], infra: { rate: 0, cases: [], invalid: false } }]
    } as unknown as Report
    const results = evaluateRules(
      passing,
      { base: comparison(-0.03) },
      {
        maxInfraRate: 0.05,
        margin: 0.05,
        maxCostIncrease: 0.2,
        minimumKappa: 0.6,
        calibration: new Map()
      }
    )
    expect(results.every((result) => result.pass)).toBe(true)
    expect(results.find((result) => result.rule === 'cost per passing trial base')?.detail).toBe(
      'not enough priced passing trials to compare'
    )
    const empty = { ...comparison(0), stats: undefined } as unknown as Comparison
    expect(
      evaluateRules(passing, { base: empty }, { maxInfraRate: 0.05, margin: 0.05 }).find(
        (result) => result.rule === 'non-inferiority base'
      )?.pass
    ).toBe(false)
  })

  it('fails variants missing from the baseline and baselines scored with other checks', () => {
    const missing = evaluateRules(report, { base: comparison(0), next: undefined }, { maxInfraRate: 1 })
    expect(missing.filter((result) => result.rule.startsWith('baseline') || result.rule.startsWith('non-inf'))).toEqual(
      [
        {
          rule: 'non-inferiority base',
          pass: true,
          detail: 'change -2.0%, lower bound 0.0% (margin -5.0%, 40 cases), broke a'
        },
        { rule: 'baseline next', pass: false, detail: 'the baseline has no such variant: save the baseline again' }
      ]
    )
    const changed = evaluateRules(
      report,
      { base: comparison(0, undefined, undefined, ['x version 1 -> 2']) },
      {
        maxInfraRate: 1
      }
    )
    expect(changed.map((result) => result.rule)).not.toContain('non-inferiority base')
    expect(changed.find((result) => result.rule === 'baseline checks')).toEqual({
      rule: 'baseline checks',
      pass: false,
      detail: 'the baseline was scored with other checks (x version 1 -> 2): save the baseline again'
    })
  })
})

describe('output formats', () => {
  const results = [
    { rule: 'must-pass <critical>', pass: false, detail: 'a | b & "c"' },
    { rule: 'infra errors base', pass: true, detail: '0.0%' }
  ]

  it('writes JUnit XML with escaped text', () => {
    const xml = junit('engram t', results)
    expect(xml).toContain('<testsuite name="engram t" tests="2" failures="1">')
    expect(xml).toContain('name="must-pass &lt;critical&gt;"')
    expect(xml).toContain('<failure message="a | b &amp; &quot;c&quot;"/>')
  })

  it('writes a markdown table', () => {
    const text = markdown('engram t run r', results)
    expect(text).toContain('### engram t run r: failed')
    expect(text).toContain('| must-pass <critical> | FAIL | a \\| b & "c" |')
  })
})
