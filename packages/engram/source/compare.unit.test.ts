import { describe, expect, it } from 'vitest'
import { compareScoreSets, compareSides, runSide, type StoredRun } from '~/compare.ts'
import { compareLints } from '~/lints.ts'
import { renderComparison } from '~/render.ts'
import type { RunMeta, ScoreRecord } from '~/store.ts'
import type { SystemConfig } from '~/system-config.ts'
import type { Trial } from '~/trial.ts'

const config: SystemConfig = {
  runtime: { name: 'agent', version: '1' },
  models: [{ id: 'a:small' }],
  prompts: {},
  tools: [],
  components: [],
  limits: { maxSteps: 10 }
}

const meta = (id: string, subjects: Record<string, SystemConfig>, cases: [string, string][]): RunMeta => ({
  schemaVersion: 2,
  id,
  task: 't',
  createdAt: '2026-11-26T00:00:00.000Z',
  k: 1,
  seed: 0,
  versions: { engram: '0', node: 'v26' },
  suites: [],
  cases: cases.map(([caseId, inputHash]) => ({ id: caseId, inputHash, labelHash: 'l', tags: [] })),
  subjects
})

const record = (caseId: string, variant: string, pass: boolean): ScoreRecord => ({
  trialId: `${caseId}/${variant}/0`,
  caseId,
  variant,
  repeat: 0,
  verdict: pass ? 'pass' : 'fail',
  scores: []
})

const trial = (caseId: string, variant: string, costUsd: number): Trial =>
  ({ id: `${caseId}/${variant}/0`, caseId, variant, costUsd }) as Trial

type Run = StoredRun & { variant: string }

const compareRuns = (baseline: Run, candidate: Run) =>
  compareSides(runSide(baseline, baseline.variant), runSide(candidate, candidate.variant))

describe('compareSides', () => {
  const baseline: Run = {
    meta: meta('r1', { base: config }, [
      ['a', 'a'],
      ['b', 'b'],
      ['c', 'c'],
      ['d', 'old']
    ]),
    variant: 'base',
    trials: ['a', 'b', 'c'].map((id) => trial(id, 'base', 0.01)),
    records: [
      record('a', 'base', true),
      record('b', 'base', false),
      record('c', 'base', true),
      record('d', 'base', true)
    ],
    scoreSet: { checks: [{ name: 'x', version: '1', required: true, needs: [] }], crossTables: [] }
  }
  const candidate: Run = {
    meta: meta('r2', { next: { ...config, runtime: { name: 'agent', version: '2' }, limits: { maxSteps: 20 } } }, [
      ['a', 'a'],
      ['b', 'b'],
      ['c', 'c'],
      ['d', 'new'],
      ['e', 'e']
    ]),
    variant: 'next',
    trials: ['a', 'b', 'c'].map((id) => trial(id, 'next', 0.05)),
    records: [record('a', 'next', false), record('b', 'next', true), record('c', 'next', true)],
    scoreSet: { checks: [{ name: 'x', version: '2', required: true, needs: [] }], crossTables: [] }
  }

  it('pairs cases and lists fixed, broken and excluded ones', () => {
    const comparison = compareRuns(baseline, candidate)
    expect(comparison.fixed).toEqual(['b'])
    expect(comparison.broken).toEqual(['a'])
    expect(comparison.excluded).toEqual([
      { caseId: 'd', reason: 'input changed' },
      { caseId: 'e', reason: 'only in candidate' }
    ])
    expect(comparison.stats).toMatchObject({ cases: 3, pValue: 1 })
    expect(comparison.checkChanges).toEqual(['x version 1 -> 2'])
  })

  it('lints runtime, limits, check and cost changes', () => {
    const codes = compareLints(compareRuns(baseline, candidate)).map((lint) => lint.code)
    expect(codes).toEqual(['runtime-changed', 'limits-changed', 'checks-changed', 'cost-per-pass-up'])
  })

  it('reports cases without scored trials on one side', () => {
    const comparison = compareRuns(baseline, { ...candidate, records: [] })
    expect(comparison.stats).toBeUndefined()
    expect(comparison.excluded.filter((entry) => entry.reason === 'no scored trials')).toHaveLength(3)
    const unchanged = compareRuns(baseline, { ...baseline })
    expect(compareLints(unchanged)).toEqual([])
    const removed = compareRuns(baseline, { ...baseline, scoreSet: { checks: [], crossTables: [] } })
    expect(removed.checkChanges).toEqual(['x removed'])
  })

  it('compares runs that share no cases without pairing them', () => {
    const window = (id: string, cases: string[], passes: number): Run => ({
      meta: meta(
        id,
        { base: config },
        cases.map((caseId) => [caseId, caseId])
      ),
      variant: 'base',
      trials: cases.map((caseId) => trial(caseId, 'base', 0)),
      records: cases.map((caseId, index) => record(caseId, 'base', index < passes))
    })
    const comparison = compareRuns(window('w1', ['a', 'b', 'c', 'd'], 3), window('w2', ['e', 'f', 'g', 'h'], 1))
    expect(comparison.stats).toMatchObject({ paired: false, cases: 8, baseline: 0.75, candidate: 0.25 })
    expect(comparison.stats?.delta.method).toBe('newcombe')
    expect(comparison.excluded).toEqual([])
    expect(compareLints(comparison).map((lint) => lint.code)).toEqual(['unpaired-compare'])
    expect(renderComparison(comparison, [])).toContain('(unpaired, newcombe, 8 cases)')
  })

  it('diffs the simulated user and lints a change', () => {
    const withUser = (model: string): Run => ({
      ...baseline,
      meta: { ...baseline.meta, simulator: { model, prompt: 'p' } }
    })
    const comparison = compareRuns(withUser('openai:gpt-5-mini'), withUser('openai:gpt-5'))
    expect(comparison.configChanges).toEqual([
      { path: 'simulator.model', baseline: 'openai:gpt-5-mini', candidate: 'openai:gpt-5' }
    ])
    expect(compareLints(comparison).map((lint) => lint.code)).toEqual(['simulator-changed'])
    expect(comparison.baseline.simulator).toBe('openai:gpt-5-mini')
    const same = compareRuns(withUser('openai:gpt-5'), withUser('openai:gpt-5'))
    expect(renderComparison(same, [])).toContain('simulated user openai:gpt-5 on both sides')
    expect(renderComparison(comparison, [])).toContain('config simulator.model: "openai:gpt-5-mini" -> "openai:gpt-5"')
    expect(compareRuns(baseline, withUser('openai:gpt-5')).configChanges.map((change) => change.path)).toEqual([
      'simulator.model',
      'simulator.prompt'
    ])
  })
})

describe('compareScoreSets', () => {
  it('lists verdicts that changed between two score sets', () => {
    const first = [record('a', 'v', true), record('b', 'v', true)]
    const second = [record('a', 'v', true), record('b', 'v', false), record('c', 'v', true)]
    expect(compareScoreSets(first, second)).toEqual({
      trials: 2,
      agreement: 0.5,
      changed: [{ trialId: 'b/v/0', from: 'pass', to: 'fail' }]
    })
    expect(compareScoreSets([], second).agreement).toBe(1)
  })
})
