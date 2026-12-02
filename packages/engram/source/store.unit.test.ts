import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  appendTrial,
  completeRun,
  inlineBlobs,
  listRuns,
  listScoreSets,
  newRunId,
  readMeta,
  readScoreSet,
  readTrials,
  resolveRun,
  type RunMeta,
  writeMeta,
  writeScoreSet
} from '~/store.ts'
import type { Trial } from '~/trial.ts'

let runsDir: string

beforeEach(async () => {
  runsDir = await mkdtemp(join(tmpdir(), 'engram-store-'))
})

afterEach(async () => {
  await rm(runsDir, { recursive: true, force: true })
})

const meta = (id: string): RunMeta => ({
  schemaVersion: 2,
  id,
  task: 'greeting',
  createdAt: '2026-11-26T00:00:00.000Z',
  k: 1,
  seed: 0,
  versions: { engram: '0.0.0', node: 'v26.0.0' },
  suites: [{ name: 'basic', hash: 'h' }],
  cases: [{ id: 'a', inputHash: 'i', labelHash: 'l', tags: [] }],
  subjects: { greet: { runtime: { name: 'x' }, models: [], prompts: {}, tools: [], components: [], limits: {} } }
})

const trial = (id: string): Trial => ({
  schemaVersion: 2,
  id,
  runId: 'r',
  variant: 'greet',
  caseId: 'a',
  inputHash: 'i',
  repeat: 0,
  seed: 1,
  status: 'ok',
  stopReason: 'done',
  output: { greeting: 'hi' },
  turns: [],
  trace: [],
  audit: [],
  snapshots: [],
  faults: [],
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  costUsd: 0,
  latencyMs: 5,
  retries: 0
})

describe('newRunId', () => {
  it('sorts by time', () => {
    expect(newRunId(new Date('2026-11-26T03:04:05.007Z'))).toMatch(/^20261126-030405007-[0-9a-f]{4}$/)
    expect(newRunId(new Date('2026-11-26T03:04:05.001Z')) < newRunId(new Date('2026-11-26T03:04:05.002Z'))).toBe(true)
    expect(newRunId(new Date('2026-01-01T00:00:00Z')) < newRunId(new Date('2026-12-31T00:00:00Z'))).toBe(true)
  })
})

describe('run files', () => {
  it('writes and reads meta', async () => {
    const runDir = join(runsDir, 'r1')
    await writeMeta(runDir, meta('r1'))
    expect(await readMeta(runDir)).toEqual(meta('r1'))
  })

  it('appends trials and compresses them when the run completes', async () => {
    const runDir = join(runsDir, 'r1')
    await writeMeta(runDir, meta('r1'))
    await appendTrial(runDir, trial('t1'))
    await appendTrial(runDir, trial('t2'))
    const completed = await completeRun(runDir, meta('r1'))
    expect(completed.completedAt).toBeDefined()
    expect((await readdir(runDir)).toSorted()).toEqual(['meta.json', 'trials.jsonl.zst'])
    expect((await readTrials(runDir)).map((entry) => entry.id)).toEqual(['t1', 't2'])
  })

  it('reads compressed and appended trials together when a run resumes', async () => {
    const runDir = join(runsDir, 'r1')
    await writeMeta(runDir, meta('r1'))
    await appendTrial(runDir, trial('t1'))
    await completeRun(runDir, meta('r1'))
    await appendTrial(runDir, trial('t2'))
    expect((await readTrials(runDir)).map((entry) => entry.id)).toEqual(['t1', 't2'])
  })

  it('reports the line of an invalid trial', async () => {
    const runDir = join(runsDir, 'r1')
    await writeMeta(runDir, meta('r1'))
    await writeFile(join(runDir, 'trials.jsonl'), `${JSON.stringify(trial('t1'))}\n{"id":"broken"}\n`)
    await expect(readTrials(runDir)).rejects.toThrow('trials.jsonl:2:')
  })

  it('stores score sets by id', async () => {
    const runDir = join(runsDir, 'r1')
    expect(await listScoreSets(runDir)).toEqual([])
    const record = { trialId: 't1', caseId: 'a', variant: 'greet', repeat: 0, verdict: 'pass' as const, scores: [] }
    await writeScoreSet(runDir, 'abc', [record])
    expect(await readScoreSet(runDir, 'abc')).toEqual([record])
    expect(await listScoreSets(runDir)).toEqual(['abc'])
  })
})

describe('resolveRun', () => {
  it('resolves short ids, @ and full ids in time order', async () => {
    await writeMeta(join(runsDir, '20261126-000002-bbbb'), meta('20261126-000002-bbbb'))
    await writeMeta(join(runsDir, '20261126-000001-aaaa'), meta('20261126-000001-aaaa'))
    await writeFile(join(runsDir, 'notes.txt'), '')
    expect(await listRuns(runsDir)).toEqual(['20261126-000001-aaaa', '20261126-000002-bbbb'])
    expect(await resolveRun(runsDir, '1')).toBe('20261126-000001-aaaa')
    expect(await resolveRun(runsDir, '#2')).toBe('20261126-000002-bbbb')
    expect(await resolveRun(runsDir, '@')).toBe('20261126-000002-bbbb')
    expect(await resolveRun(runsDir, '20261126-000001-aaaa')).toBe('20261126-000001-aaaa')
    await expect(resolveRun(runsDir, '3')).rejects.toThrow("no run matches '3'")
  })

  it('explains when there are no runs', async () => {
    await expect(resolveRun(join(runsDir, 'missing'), '@')).rejects.toThrow('no runs in')
  })
})

describe('readMeta', () => {
  it('explains run files it cannot read', async () => {
    const runDir = join(runsDir, 'old')
    await writeMeta(runDir, meta('old'))
    const file = join(runDir, 'meta.json')
    await writeFile(file, JSON.stringify({ ...meta('old'), cases: [{ id: 'a', inputHash: 'i', labelHash: 'l' }] }))
    await expect(readMeta(runDir)).rejects.toThrow(`${file} was written by another engram version`)
  })
})

describe('inlineBlobs', () => {
  it('reads blob snapshots back into the trial', async () => {
    await mkdir(join(runsDir, 'blobs'))
    await writeFile(join(runsDir, 'blobs', 'h2'), '{"orders":1}')
    const stored = {
      ...trial('a'),
      snapshots: [
        { name: 'initial', hash: 'h1', bytes: 1, inline: 0 },
        { name: 'final', hash: 'h2', bytes: 12, blob: 'blobs/h2' }
      ]
    }
    expect((await inlineBlobs(runsDir, stored)).snapshots.map((snapshot) => snapshot.inline)).toEqual([
      0,
      { orders: 1 }
    ])
    const plain = trial('b')
    expect(await inlineBlobs(runsDir, plain)).toBe(plain)
  })
})
