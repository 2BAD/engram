import { describe, expect, it } from 'vitest'
import { reportLints } from '~/lints.ts'
import { buildReport } from '~/report.ts'
import type { RunMeta, ScoreRecord } from '~/store.ts'
import type { Trial } from '~/trial.ts'

const meta = (k: number, extra: Partial<RunMeta> = {}): RunMeta => ({
  schemaVersion: 1,
  id: 'r',
  task: 't',
  createdAt: '2026-11-26T00:00:00.000Z',
  k,
  seed: 0,
  versions: { engram: '0', node: 'v26' },
  suites: [],
  cases: ['a', 'b', 'c'].map((id) => ({ id, inputHash: id, labelHash: id, tags: [] })),
  subjects: {
    base: {
      runtime: { name: 'agent' },
      models: [{ role: 'agent', id: 'anthropic:claude-haiku-5-5' }],
      prompts: {},
      tools: [],
      components: [],
      limits: {}
    }
  },
  ...extra
})

const trial = (caseId: string, repeat: number, steps: number): Trial =>
  ({
    id: `${caseId}/base/${repeat}`,
    caseId,
    variant: 'base',
    repeat,
    status: 'ok',
    stopReason: 'done',
    turns: [],
    audit: [],
    trace: Array.from({ length: steps }, (_, index) => ({
      id: `s${index}`,
      kind: 'model',
      name: 'm',
      startMs: 0,
      endMs: 1
    })),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    latencyMs: 1,
    retries: 0
  }) as unknown as Trial

const record = (caseId: string, repeat: number, pass: boolean, judge = 'anthropic:claude-sonnet-5-5'): ScoreRecord => ({
  trialId: `${caseId}/base/${repeat}`,
  caseId,
  variant: 'base',
  repeat,
  verdict: pass ? 'pass' : 'fail',
  scores: [{ name: 'tone', pass, source: { kind: 'judge', model: judge } }]
})

const lint = (
  runMeta: RunMeta,
  trials: Trial[],
  records: ScoreRecord[],
  calibration?: Map<string, number | undefined>
) =>
  reportLints(buildReport({ meta: runMeta, trials, records }), {
    meta: runMeta,
    trials,
    records,
    ...(calibration === undefined ? {} : { calibration })
  }).map((entry) => entry.code)

describe('reportLints', () => {
  it('flags a single repeat on an agent, same-family and uncalibrated judges, and a saturated suite', () => {
    const trials = ['a', 'b', 'c'].map((id) => trial(id, 0, 3))
    const records = ['a', 'b', 'c'].map((id) => record(id, 0, true))
    expect(lint(meta(1), trials, records, new Map())).toEqual([
      'single-repeat-agent',
      'same-family-judge',
      'uncalibrated-judge',
      'saturated-suite'
    ])
  })

  it('flags aliases, weak judges, noisy repeats, long tails, holdout use and silver labels', () => {
    const runMeta = meta(2, {
      cases: [
        { id: 'a', inputHash: 'a', labelHash: 'a', tags: [], split: 'holdout', labelSource: 'judge' },
        { id: 'b', inputHash: 'b', labelHash: 'b', tags: [], labelSource: 'import' },
        { id: 'c', inputHash: 'c', labelHash: 'c', tags: [] }
      ]
    })
    const steps = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 30]
    const trials = steps.map((count, index) => trial(['a', 'b', 'c'][index % 3] as string, index, count))
    const records = [0, 1, 2, 3, 4, 5].map((index) =>
      record(['a', 'b', 'c'][index % 3] as string, index, index % 2 === 0, 'openai:gpt-latest')
    )
    expect(lint(runMeta, trials, records, new Map([['tone', 0.3]]))).toEqual([
      'model-alias',
      'weak-judge',
      'low-consistency',
      'long-tail-steps',
      'holdout-used',
      'silver-labels'
    ])
  })

  it('does not ask for repeats on imported production trials', () => {
    const imported = meta(1, {
      cases: ['a', 'b', 'c'].map((id) => ({ id, inputHash: id, labelHash: id, tags: [], origin: 'imported' as const }))
    })
    const trials = ['a', 'b', 'c'].map((id) => trial(id, 0, 3))
    const records = ['a', 'b']
      .map((id) => record(id, 0, true, 'openai:gpt-5'))
      .concat(record('c', 0, false, 'openai:gpt-5'))
    expect(lint(imported, trials, records)).toEqual([])
  })

  it('flags a simulated user from the subject family', () => {
    const records = [record('a', 0, true, 'openai:gpt-5'), record('b', 0, false, 'openai:gpt-5')]
    const sameFamily = meta(3, { simulator: { model: 'anthropic:claude-sonnet-5-5', prompt: 'p' } })
    expect(lint(sameFamily, [], records)).toEqual(['same-family-simulator'])
    expect(lint(meta(3, { simulator: { model: 'openai:gpt-5', prompt: 'p' } }), [], records)).toEqual([])
  })

  it('flags suites where most cases never fail', () => {
    const records = [record('a', 0, true), record('b', 0, true), record('c', 0, false)]
    expect(lint(meta(1), [], records)).toContain('cases-never-fail')
    expect(lint(meta(1), [], [])).toEqual([])
  })
})
