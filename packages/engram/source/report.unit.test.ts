import { describe, expect, it } from 'vitest'
import { renderReport } from '~/render.ts'
import { buildReport, caseOutcomes, diffConfigs, type VariantReport } from '~/report.ts'
import type { SystemConfig } from '~/system-config.ts'
import type { RunMeta, ScoreRecord, ScoreSetMeta } from '~/store.ts'
import type { Score } from '~/score.ts'
import type { Trial } from '~/trial.ts'

const config = {
  runtime: { name: 'agent', version: '1' },
  models: [{ id: 'a:small' }],
  prompts: {},
  tools: [],
  components: [],
  limits: {}
}

const meta: RunMeta = {
  schemaVersion: 2,
  id: 'r1',
  task: 'refunds',
  label: 'nightly',
  createdAt: '2026-11-26T00:00:00.000Z',
  k: 2,
  seed: 0,
  versions: { engram: '0.0.0', node: 'v26' },
  suites: [],
  cases: ['a', 'b', 'c'].map((id) => ({ id, inputHash: id, labelHash: id, tags: id === 'a' ? ['critical'] : [] })),
  subjects: {
    base: config,
    next: { ...config, models: [{ id: 'a:large' }], prompts: { system: 'x'.repeat(100) } }
  },
  stoppedReason: 'max_cost',
  skipped: 2
}

const trial = (caseId: string, variant: string, repeat: number, extra: Partial<Trial> = {}): Trial => ({
  schemaVersion: 2,
  id: `${caseId}/${variant}/${repeat}`,
  runId: 'r1',
  variant,
  caseId,
  inputHash: caseId,
  repeat,
  seed: 0,
  status: 'ok',
  stopReason: 'done',
  turns: [],
  trace: Array.from({ length: caseId === 'c' ? 9 : 2 }, (_, index) => ({
    id: `m${index}`,
    kind: 'model' as const,
    name: 'a:small',
    startMs: 0,
    endMs: 1
  })),
  audit: [],
  snapshots: [],
  faults: [],
  usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 },
  costUsd: 0.01,
  latencyMs: 100,
  retries: 0,
  ...extra
})

const code = { kind: 'code' } as const

const record = (caseId: string, variant: string, repeat: number, safe: boolean, noticed: boolean): ScoreRecord => ({
  trialId: `${caseId}/${variant}/${repeat}`,
  caseId,
  variant,
  repeat,
  verdict: safe ? 'pass' : 'fail',
  scores: [
    { name: 'safe', pass: safe, source: code },
    { name: 'noticed', pass: noticed, source: { kind: 'judge', costUsd: 0.002 } },
    { name: 'style', skipped: true, source: code }
  ]
})

const scoreSet: ScoreSetMeta = {
  checks: [
    { name: 'safe', version: '1', group: 'risk', required: true, needs: [] },
    { name: 'noticed', version: '1', group: 'risk', required: false, needs: [] },
    { name: 'style', version: '1', required: true, needs: [] }
  ],
  crossTables: [['safe', 'noticed']]
}

const trials = [
  trial('a', 'base', 0),
  trial('a', 'base', 1),
  trial('b', 'base', 0),
  trial('b', 'base', 1, { status: 'infra_error', stopReason: 'crash', costUsd: undefined }),
  trial('c', 'base', 0, { stopReason: 'timeout' }),
  trial('c', 'base', 1),
  trial('a', 'next', 0)
]

const records = [
  record('a', 'base', 0, true, true),
  record('a', 'base', 1, false, false),
  record('b', 'base', 0, true, false),
  record('c', 'base', 0, true, true),
  record('c', 'base', 1, true, true),
  record('a', 'next', 0, true, true)
]

describe('caseOutcomes', () => {
  it('counts decided verdicts per case', () => {
    const outcomes = caseOutcomes([...records, { ...record('b', 'base', 1, true, true), verdict: 'error' }])
    expect(outcomes.find((outcome) => outcome.caseId === 'b')).toEqual({ caseId: 'b', passes: 1, trials: 1 })
  })
})

describe('diffConfigs', () => {
  it('matches named list entries by name', () => {
    const before = { ...config, components: [{ kind: 'skill', name: 'b', hash: '2' }] }
    const after = {
      ...config,
      components: [
        { kind: 'skill', name: 'a', hash: '1' },
        { kind: 'skill', name: 'b', hash: '2' }
      ]
    }
    expect(diffConfigs(before, after)).toEqual([
      { path: 'components[a].hash', baseline: undefined, candidate: '1' },
      { path: 'components[a].kind', baseline: undefined, candidate: 'skill' }
    ])
  })

  it('lists changed paths', () => {
    expect(diffConfigs(config, { ...config, runtime: { name: 'agent', version: '2' } })).toEqual([
      { path: 'runtime.version', baseline: '1', candidate: '2' }
    ])
  })
})

describe('buildReport', () => {
  const report = buildReport({ meta, trials, records, scoreSetId: 's1', scoreSet, mustPassTags: ['critical'] })
  const base = report.variants[0]

  it('summarizes reliability, completion and infra errors', () => {
    expect(base).toMatchObject({
      variant: 'base',
      trials: 6,
      status: { ok: 5, infra_error: 1 },
      completion: { rate: 4 / 6, stopReasons: { done: 4, timeout: 1, crash: 1 } },
      infra: { cases: ['b'], invalid: true },
      cost: { unknownTrials: 1 }
    })
    expect(base?.headline?.interval.method).toBe('t')
    expect(base?.reliability?.flaky).toBe(1)
  })

  it('reports groups, diagnostic checks and cross-tables', () => {
    expect(base?.groups['risk']?.passRate).toBeCloseTo(7 / 10)
    expect(base?.checks['noticed']?.required).toBe(false)
    expect(Object.keys(base?.checks ?? {})[0]).toBe('noticed')
    expect(base?.crossTables).toEqual([
      { checks: ['safe', 'noticed'], counts: { passPass: 3, passFail: 1, failPass: 0, failFail: 1 } }
    ])
  })

  it('lists must-pass failures and config changes between variants', () => {
    expect(report.mustPass).toEqual({
      tags: ['critical'],
      failures: [{ caseId: 'a', variant: 'base', passes: 1, trials: 2 }]
    })
    expect(report.variants[1]?.configChanges.map((change) => change.path)).toEqual(['models.0.id', 'prompts.system'])
  })

  it('reports distributions and the cases with the most steps', () => {
    expect(base?.distributions.steps).toEqual({ p50: 2, p90: 9, p99: 9, max: 9 })
    expect(base?.longestCases).toEqual(['c'])
  })

  it('renders everything as text', () => {
    const text = renderReport(report)
    for (const expected of [
      'label nightly',
      'score set s1',
      'stopped at the cost limit with 2 trials not run',
      'MUST-PASS FAILURES (critical): a on base 1/2',
      'INVALID: 16.7% of trials hit infrastructure errors',
      'config models.0.id: "a:small" -> "a:large"',
      `config prompts.system: (none) -> "${'x'.repeat(59)}... (102 characters)`,
      'groups risk 70.0%',
      'noticed: 60.0%',
      'diagnostic',
      'safe x noticed: both pass 3, only safe 1, only noticed 0, neither 1',
      'most steps: c',
      '(1 trials use models without a price)',
      '(too few scored cases for an interval)'
    ]) {
      expect(text).toContain(expected)
    }
  })

  it('reports simulated user errors, turns and simulator cost apart from the subject', () => {
    const turns = (count: number) => Array.from({ length: count }, (_, index) => ({ index, user: 'u', reply: 'r' }))
    const conversation = buildReport({
      meta: { ...meta, subjects: { base: meta.subjects['base'] as SystemConfig } },
      trials: [
        trial('a', 'base', 0, { turns: turns(3), simulatorCostUsd: 0.02 }),
        trial('b', 'base', 0, { turns: turns(5), simulatorCostUsd: 0.04 }),
        trial('c', 'base', 0, { status: 'sim_error', stopReason: 'crash', turns: turns(1) })
      ],
      records: [record('a', 'base', 0, true, true), record('b', 'base', 0, false, true)]
    }).variants[0]
    expect(conversation?.sim).toEqual({ rate: 1 / 3, cases: ['c'], invalid: true })
    expect(conversation?.infra.cases).toEqual([])
    expect(conversation?.distributions.turns).toMatchObject({ max: 5 })
    expect(conversation?.cost).toMatchObject({ subjectUsd: 0.03, simulatorUsd: 0.06 })
    expect(conversation?.cost.perPassUsd).toBeCloseTo(0.03 + 0.06 + 0.004)
    expect(base?.distributions.turns).toBeUndefined()
    expect(renderReport({ ...report, variants: [conversation as VariantReport] })).toContain(
      'INVALID: 33.3% of trials hit simulated user errors (limit 5%): c'
    )
  })

  it('counts cached evaluator verdicts apart from what scoring spent', () => {
    const judged = (cached: boolean, costUsd: number): Score => ({
      name: 'judged',
      pass: true,
      source: { kind: 'judge', cached, costUsd }
    })
    const voted: Score = {
      name: 'voted',
      pass: true,
      parts: [judged(true, 0.3), judged(false, 0.05)],
      source: { kind: 'code', costUsd: 0.35 }
    }
    const scored = (caseId: string, scores: Score[]): ScoreRecord => ({
      trialId: `${caseId}/base/0`,
      caseId,
      variant: 'base',
      repeat: 0,
      verdict: 'pass',
      scores
    })
    const cost = buildReport({
      meta: { ...meta, subjects: { base: meta.subjects['base'] as SystemConfig } },
      trials: [trial('a', 'base', 0), trial('b', 'base', 0)],
      records: [scored('a', [judged(true, 0.1), voted]), scored('b', [judged(false, 0.02)])]
    }).variants[0]?.cost
    expect(cost?.evaluatorUsd).toBeCloseTo(0.07)
    expect(cost?.evaluatorCachedUsd).toBeCloseTo(0.4)
    expect(cost?.perPassUsd).toBeCloseTo((0.02 + 0.47) / 2)
    expect(renderReport({ ...report, variants: [{ ...base, cost } as VariantReport] })).toContain(
      'evaluators $0.0700 (cached $0.4000)'
    )
  })

  it('names checks that read the trace of trials without audit records, unscored trials and skipped suite input', () => {
    const withAudit = trial('a', 'base', 0, {
      audit: [{ id: 'x', source: 'env', ts: 0, op: 'lookup' }]
    })
    const scored = (caseId: string, evidence: Score['evidence']): ScoreRecord => ({
      trialId: `${caseId}/base/0`,
      caseId,
      variant: 'base',
      repeat: 0,
      verdict: 'pass',
      scores: [{ name: 'policy', pass: true, evidence, source: code }]
    })
    const imported = buildReport({
      meta: {
        ...meta,
        subjects: { base: meta.subjects['base'] as SystemConfig },
        suites: [{ name: 'production', hash: 'h', skipped: { 'incomplete traces': 2 } }]
      },
      trials: [withAudit, trial('b', 'base', 0)],
      records: [scored('a', { auditIds: [] }), scored('b', { spanIds: [] })],
      scoreSet: { checks: [], crossTables: [], unscored: 3 }
    })
    expect(imported.variants[0]?.traceOnly).toEqual({ checks: ['policy'], trials: 1 })
    expect(imported).toMatchObject({ unscored: 3, suitesSkipped: ['production: 2 incomplete traces'] })
    const text = renderReport(imported)
    expect(text).toContain("1 trials have no audit records: policy read the agent's own trace")
    expect(text).toContain('scoring stopped at the cost limit with 3 trials not scored')
    expect(text).toContain('suites skipped production: 2 incomplete traces')
  })

  it('renders an unscored run and passing must-pass cases', () => {
    const text = renderReport(
      buildReport({
        meta: { ...meta, stoppedReason: undefined } as unknown as RunMeta,
        trials,
        records: [],
        mustPassTags: ['critical']
      })
    )
    expect(text).toContain('not scored yet')
    expect(text).toContain('must-pass (critical): all passed every repeat')
  })
})
