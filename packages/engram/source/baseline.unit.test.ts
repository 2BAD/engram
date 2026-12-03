import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { baselineSide, readBaseline, toBaseline, writeBaseline } from '~/baseline.ts'
import { compareSides, runSide, type StoredRun } from '~/compare.ts'
import type { RunMeta, ScoreRecord } from '~/store.ts'
import type { SystemConfig } from '~/system-config.ts'
import type { Trial } from '~/trial.ts'

const config: SystemConfig = {
  runtime: { name: 'agent' },
  models: [{ id: 'a:small' }],
  prompts: {},
  tools: [],
  components: [],
  limits: {}
}

const meta: RunMeta = {
  schemaVersion: 2,
  id: 'r1',
  task: 'tickets',
  createdAt: '2026-12-01T00:00:00.000Z',
  completedAt: '2026-12-01T00:01:00.000Z',
  k: 2,
  seed: 7,
  versions: { engram: '0.2.0', node: 'v26' },
  git: { commit: 'abc', dirty: false },
  suites: [],
  cases: [
    { id: 'b', inputHash: 'hb', labelHash: 'l', tags: [] },
    { id: 'a', inputHash: 'ha', labelHash: 'l', tags: [] }
  ],
  subjects: { base: config }
}

const record = (caseId: string, repeat: number, pass: boolean): ScoreRecord => ({
  trialId: `${caseId}/base/${repeat}`,
  caseId,
  variant: 'base',
  repeat,
  verdict: pass ? 'pass' : 'fail',
  scores: []
})

const scoreSet = { checks: [{ name: 'topic', version: '1', required: true, needs: [] }], crossTables: [] }

const run: StoredRun = {
  meta,
  trials: [{ id: 'a/base/0', variant: 'base', costUsd: 0.02 } as Trial],
  records: [record('b', 0, true), record('b', 1, false), record('a', 0, true), record('a', 1, true)],
  scoreSet
}

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'engram-baseline-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('toBaseline', () => {
  it('keeps case hashes, outcomes per variant, checks and cost, sorted by case', () => {
    const baseline = toBaseline(run)
    expect(baseline).toEqual({
      schemaVersion: 1,
      task: 'tickets',
      run: 'r1',
      git: { commit: 'abc', dirty: false },
      engram: '0.2.0',
      k: 2,
      seed: 7,
      checks: [{ name: 'topic', version: '1' }],
      cases: { a: 'ha', b: 'hb' },
      variants: {
        base: { config, perPassUsd: 0.02 / 3, outcomes: { a: { passes: 2, trials: 2 }, b: { passes: 1, trials: 2 } } }
      }
    })
    expect(Object.keys(baseline.cases)).toEqual(['a', 'b'])
  })

  it('refuses runs that are not scored, not complete or limited to failed cases', () => {
    expect(() => toBaseline({ ...run, records: [] })).toThrow('run r1 is not scored: run engram score first')
    const { completedAt: _, ...interrupted } = meta
    expect(() => toBaseline({ ...run, meta: interrupted })).toThrow('run r1 is incomplete')
    expect(() => toBaseline({ ...run, meta: { ...meta, stoppedReason: 'max_cost' } })).toThrow('is incomplete')
    expect(() => toBaseline({ ...run, scoreSet: { ...scoreSet, unscored: 3 } })).toThrow('is incomplete')
    expect(() => toBaseline({ ...run, meta: { ...meta, failedIn: 'r0' } })).toThrow(
      'run r1 only has cases that failed in run r0: run every case'
    )
  })
})

describe('baseline files', () => {
  it('writes one outcome per line and reads the file back', async () => {
    const file = await writeBaseline(dir, toBaseline(run))
    expect(file).toBe(join(dir, 'tickets.json'))
    const text = await readFile(file, 'utf8')
    expect(text).toContain('"a": { "passes": 2, "trials": 2 },\n')
    expect(text).toContain('"b": { "passes": 1, "trials": 2 }\n')
    expect(await readBaseline(dir, 'tickets')).toEqual(toBaseline(run))
  })

  it('returns nothing without a file and asks to save an old file again', async () => {
    expect(await readBaseline(dir, 'tickets')).toBeUndefined()
    await writeFile(join(dir, 'tickets.json'), JSON.stringify({ ...toBaseline(run), schemaVersion: 0 }))
    await expect(readBaseline(dir, 'tickets')).rejects.toThrow('saved by an older engram, save it again')
  })
})

describe('baselineSide', () => {
  it('compares like the run it was saved from', () => {
    const candidate: StoredRun = {
      ...run,
      meta: { ...meta, id: 'r2' },
      records: [record('b', 0, true), record('b', 1, true), record('a', 0, false), record('a', 1, true)]
    }
    const fromFile = compareSides(baselineSide(toBaseline(run), 'base'), runSide(candidate, 'base'))
    const fromRun = compareSides(runSide(run, 'base'), runSide(candidate, 'base'))
    expect(fromFile).toEqual(fromRun)
    expect(fromFile).toMatchObject({ fixed: ['b'], broken: ['a'], checkChanges: [] })
    expect(() => baselineSide(toBaseline(run), 'next')).toThrow("the baseline has no variant 'next': base")
  })
})
