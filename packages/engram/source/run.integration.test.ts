import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { caseSchema, hashCase } from '~/case.ts'
import { executeRun, scoreRun, selectCases, trialSeed } from '~/run.ts'
import { readMeta, readRunCases, readTrials, writeMeta } from '~/store.ts'
import { createPool, type Pool } from '~/worker/supervisor.ts'

const repo = resolve(import.meta.dirname, '..')
const root = join(repo, 'fixtures', 'project')

const pool = (config = 'engram.config.ts'): Pool =>
  createPool(
    {
      root,
      configPath: join(root, config),
      nodeArgs: ['--import', 'tsx'],
      workerPath: join(repo, 'source', 'worker', 'main.ts')
    },
    2
  )

let runsDir: string
const pools: Pool[] = []
const open = (config?: string): Pool => {
  const created = pool(config)
  pools.push(created)
  return created
}

beforeEach(async () => {
  runsDir = await mkdtemp(join(tmpdir(), 'engram-run-'))
})

afterEach(async () => {
  for (const created of pools.splice(0)) {
    created.stop()
  }
  await rm(runsDir, { recursive: true, force: true })
})

describe('selectCases', () => {
  const cases = ['a', 'b', 'c'].map((id, index) => {
    const testCase = caseSchema.parse({ id, input: id, tags: index === 0 ? ['critical'] : [] })
    return { ...testCase, ...hashCase(testCase) }
  })

  it('filters by id, tag and limit', () => {
    expect(selectCases(cases, {}).map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
    expect(selectCases(cases, { cases: ['b', 'c'] }).map((entry) => entry.id)).toEqual(['b', 'c'])
    expect(selectCases(cases, { tags: ['critical'] }).map((entry) => entry.id)).toEqual(['a'])
    expect(selectCases(cases, { limit: 2 }).map((entry) => entry.id)).toEqual(['a', 'b'])
  })

  it('leaves out holdout cases unless a split is chosen', () => {
    const split = ['dev', 'holdout', undefined].map((name, index) => {
      const testCase = caseSchema.parse({
        id: String(index),
        input: index,
        ...(name === undefined ? {} : { split: name })
      })
      return { ...testCase, ...hashCase(testCase) }
    })
    expect(selectCases(split, {}).map((entry) => entry.id)).toEqual(['0', '2'])
    expect(selectCases(split, { splits: ['holdout'] }).map((entry) => entry.id)).toEqual(['1'])
    expect(selectCases(split, { splits: ['dev', 'holdout'] }).map((entry) => entry.id)).toEqual(['0', '1'])
  })
})

describe('trialSeed', () => {
  it('is the same for every variant of a case repeat and differs between repeats', () => {
    expect(trialSeed(0, 'a', 0)).toBe(trialSeed(0, 'a', 0))
    expect(trialSeed(0, 'a', 0)).not.toBe(trialSeed(0, 'a', 1))
  })
})

describe('executeRun and scoreRun', () => {
  it('runs cases x variants x repeats and stores the trials', async () => {
    const { meta, trials } = await executeRun({
      pool: open(),
      root,
      runsDir,
      task: 'greeting',
      variants: ['greet'],
      k: 2
    })
    expect(trials).toBe(4)
    expect(meta.cases.map((testCase) => testCase.id)).toEqual(['greet', 'shout'])
    expect(Object.keys(meta.variants)).toEqual(['greet'])
    const stored = await readTrials(join(runsDir, meta.id))
    expect(stored.map((trial) => trial.id).toSorted()).toEqual([
      'greet/greet/0',
      'greet/greet/1',
      'shout/greet/0',
      'shout/greet/1'
    ])
    expect(stored.every((trial) => trial.status === 'ok' && trial.trace.some((span) => span.name === 'greet'))).toBe(
      true
    )
  })

  it('rescoring after editing a check changes results without running the variant again', async () => {
    const { meta } = await executeRun({ pool: open(), root, runsDir, task: 'greeting', variants: ['greet'] })
    const runDir = join(runsDir, meta.id)
    const strict = await scoreRun(open(), runDir)
    expect(strict.records.map((record) => [record.caseId, record.verdict]).toSorted()).toEqual([
      ['greet', 'pass'],
      ['shout', 'fail']
    ])
    const trialsBefore = await readTrials(runDir)
    const relaxed = await scoreRun(open('rescore.config.ts'), runDir)
    expect(relaxed.records.every((record) => record.verdict === 'pass')).toBe(true)
    expect(await readTrials(runDir)).toEqual(trialsBefore)
  })

  it('records crashed and timed out variants as failed trials and keeps going', async () => {
    const { meta } = await executeRun({
      pool: open(),
      root,
      runsDir,
      task: 'greeting',
      variants: ['exits', 'hangs', 'greet'],
      selection: { cases: ['greet'] },
      timeoutMs: 200
    })
    const trials = await readTrials(join(runsDir, meta.id))
    const byVariant = Object.fromEntries(trials.map((trial) => [trial.variant, [trial.status, trial.stopReason]]))
    expect(byVariant).toEqual({ exits: ['error', 'crash'], hangs: ['error', 'timeout'], greet: ['ok', 'done'] })
  })

  it('stores audit records, inline snapshots and large snapshots as blobs', async () => {
    const { meta } = await executeRun({
      pool: open(),
      root,
      runsDir,
      task: 'greeting',
      variants: ['evidence'],
      selection: { cases: ['greet'] }
    })
    const [stored] = await readTrials(join(runsDir, meta.id))
    expect(stored?.audit).toEqual([{ id: 'a1', source: 'fixture', ts: 0, op: 'tools/call', input: { name: 'greet' } }])
    expect(stored?.snapshots[0]).toMatchObject({ name: 'small', inline: { name: 'Ada' } })
    const large = stored?.snapshots[1]
    expect(large).toMatchObject({ name: 'large', bytes: 70_002 })
    expect(large?.inline).toBeUndefined()
    expect(await readFile(join(runsDir, meta.id, large?.blob ?? ''), 'utf8')).toBe(JSON.stringify('x'.repeat(70_000)))
  })

  it('resumes an interrupted run without repeating finished trials', async () => {
    const { meta } = await executeRun({ pool: open(), root, runsDir, task: 'greeting', variants: ['greet'] })
    const runDir = join(runsDir, meta.id)
    const [first] = await readTrials(runDir)
    await rm(join(runDir, 'trials.jsonl.zst'))
    await writeFile(join(runDir, 'trials.jsonl'), `${JSON.stringify(first)}\n`)
    const resumed = await executeRun({ pool: open(), root, runsDir, task: 'greeting', resume: meta.id })
    expect(resumed.trials).toBe(1)
    expect((await readTrials(runDir)).length).toBe(2)
  })

  it('reruns trials that hit infrastructure errors, at most three attempts', async () => {
    process.env['ENGRAM_FIXTURE_MARKERS'] = runsDir
    const { meta, trials } = await executeRun({
      pool: open(),
      root,
      runsDir,
      task: 'greeting',
      variants: ['outage', 'recovers'],
      selection: { cases: ['greet'] }
    })
    expect(trials).toBe(2)
    const byVariant = Object.fromEntries(
      (await readTrials(join(runsDir, meta.id))).map((trial) => [trial.variant, [trial.status, trial.retries]])
    )
    expect(byVariant).toEqual({ outage: ['infra_error', 2], recovers: ['ok', 1] })
  })

  it('resume reruns stored infrastructure errors and keeps the newest trial', async () => {
    const { meta } = await executeRun({ pool: open(), root, runsDir, task: 'greeting', variants: ['greet'] })
    const runDir = join(runsDir, meta.id)
    const [first, second] = await readTrials(runDir)
    await rm(join(runDir, 'trials.jsonl.zst'))
    await writeFile(
      join(runDir, 'trials.jsonl'),
      [{ ...first, status: 'infra_error', retries: 2 }, second].map((trial) => `${JSON.stringify(trial)}\n`).join('')
    )
    const resumed = await executeRun({ pool: open(), root, runsDir, task: 'greeting', resume: meta.id })
    expect(resumed.trials).toBe(1)
    const stored = await readTrials(runDir)
    expect(stored.map((trial) => [trial.id, trial.status, trial.retries])).toEqual([
      [first?.id, 'ok', 3],
      [second?.id, 'ok', 0]
    ])
  })

  it('explains unknown tasks, variants and empty selections', async () => {
    const shared = open()
    await expect(executeRun({ pool: shared, root, runsDir, task: 'missing' })).rejects.toThrow("unknown task 'missing'")
    await expect(executeRun({ pool: shared, root, runsDir, task: 'greeting', variants: ['nope'] })).rejects.toThrow(
      "task 'greeting' has no variant 'nope'"
    )
    await expect(
      executeRun({ pool: shared, root, runsDir, task: 'greeting', selection: { tags: ['none'] } })
    ).rejects.toThrow("no cases selected for task 'greeting'")
  })
})

describe('model limits and budgets', () => {
  it('limits concurrent calls to a model across workers and prices the trials', async () => {
    const { meta } = await executeRun({ pool: open('models.config.ts'), root, runsDir, task: 'models', k: 2 })
    const trials = await readTrials(join(runsDir, meta.id))
    expect(trials.every((trial) => trial.costUsd === 0.002)).toBe(true)
    const calls = trials
      .flatMap((trial) => trial.trace.filter((span) => span.kind === 'model'))
      .toSorted((a, b) => a.startMs - b.startMs)
    expect(calls).toHaveLength(4)
    const overlaps = calls.slice(1).filter((call, index) => call.startMs < (calls[index]?.endMs ?? 0))
    expect(overlaps).toEqual([])
  })

  it('stores the models, parameters and prompts each variant used', async () => {
    const { meta } = await executeRun({ pool: open('models.config.ts'), root, runsDir, task: 'models' })
    expect(meta.variants['callsModel']).toEqual({
      models: [{ id: 'mock:slow', params: { temperature: 0 } }],
      prompts: { system: 'Reply briefly.' },
      tools: [],
      components: [],
      limits: {}
    })
    expect((await readMeta(join(runsDir, meta.id))).variants).toEqual(meta.variants)
  })

  it('stops starting trials once the budget is spent', async () => {
    const { meta, trials } = await executeRun({
      pool: open('models.config.ts'),
      root,
      runsDir,
      task: 'models',
      k: 5,
      maxCostUsd: 0.001
    })
    expect(trials).toBeLessThan(10)
    expect(meta).toMatchObject({ stoppedReason: 'max_cost', skipped: 10 - trials })
  })
})

describe('loader suites and the run copy of cases', () => {
  it('runs cases from a loader suite and records what it skipped', async () => {
    const { meta, trials } = await executeRun({
      pool: open('loader.config.ts'),
      root,
      runsDir,
      task: 'loaded',
      variants: ['greet']
    })
    expect(trials).toBe(3)
    expect(meta.suites).toEqual([{ name: 'generated', hash: expect.any(String), skipped: { 'incomplete traces': 2 } }])
    expect((await readRunCases(join(runsDir, meta.id))).map((testCase) => testCase.id)).toEqual(['ada', 'bob', 'cy'])
  })

  it('scores with the cases stored in the run when the suites do not load', async () => {
    const { meta } = await executeRun({ pool: open(), root, runsDir, task: 'greeting', variants: ['greet'] })
    const runDir = join(runsDir, meta.id)
    await writeMeta(runDir, { ...meta, task: 'unavailable' })
    const result = await scoreRun(open('loader.config.ts'), runDir)
    expect(result.suitesUnavailable).toContain('missing.jsonl')
    expect(result.records.map((record) => [record.caseId, record.verdict])).toEqual([
      ['greet', 'pass'],
      ['shout', 'fail']
    ])
    expect(result.excluded).toEqual([])
  })

  it('stops scoring once evaluator cost reaches the limit', async () => {
    const { meta } = await executeRun({
      pool: open('loader.config.ts'),
      root,
      runsDir,
      task: 'loaded',
      variants: ['greet'],
      k: 3
    })
    const result = await scoreRun(open('loader.config.ts'), join(runsDir, meta.id), 0.015)
    expect(result.unscored).toBeGreaterThan(0)
    expect(result.records.length + result.unscored).toBe(9)
  })
})
