import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendCases, mapRows, parseRows, promotedRows } from '~/cases.ts'
import type { ScoreRecord } from '~/store.ts'
import type { Trial } from '~/trial.ts'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'engram-cases-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('parseRows and mapRows', () => {
  it('reads JSON arrays and JSON lines', () => {
    expect(parseRows('[{"a":1}]', 'f')).toEqual([{ a: 1 }])
    expect(parseRows('{"a":1}\n\n{"a":2}\n', 'f')).toEqual([{ a: 1 }, { a: 2 }])
    expect(() => parseRows('{"a":1}\n{oops', 'rows.jsonl')).toThrow('rows.jsonl:2: invalid JSON')
  })

  it('maps nested fields to cases and marks imported labels', () => {
    const rows = [{ ticket: { text: 'hi' }, meta: { id: 7 }, labels: { topic: 'billing' } }, { ticket: { text: 'yo' } }]
    const cases = mapRows(rows, { input: 'ticket', id: 'meta.id', expected: 'labels' })
    expect(cases[0]).toEqual({
      id: '7',
      input: { text: 'hi' },
      expected: { topic: 'billing' },
      labelSource: 'import',
      tags: [],
      origin: 'imported'
    })
    expect(cases[1]?.id).toMatch(/^imported-[0-9a-f]{12}$/)
  })

  it('reads Braintrust rows with the default fields, a plain expected value, metadata and tags', () => {
    const rows = [
      { id: 'q1', input: 'Capital of France?', expected: 'Paris', metadata: { source: 'wiki' }, tags: ['geo'] }
    ]
    expect(mapRows(rows, { input: 'input', id: 'id', expected: 'expected' })).toEqual([
      {
        id: 'q1',
        input: 'Capital of France?',
        expected: 'Paris',
        labelSource: 'import',
        metadata: { source: 'wiki' },
        tags: ['geo'],
        origin: 'imported'
      }
    ])
    expect(
      mapRows([{ input: 'q', target: ['A', 'B'] }], { input: 'input', id: 'id', expected: 'target' })[0]?.expected
    ).toEqual(['A', 'B'])
  })

  it('rejects rows without input, with metadata that is not an object or tags that are not strings', () => {
    const fields = { input: 'ticket', id: 'id', expected: 'expected' }
    expect(() => mapRows([{ other: 1 }], fields)).toThrow("row 1 has no 'ticket' field")
    expect(() => mapRows([{ ticket: 1, metadata: 'x' }], fields)).toThrow("row 1: 'metadata' must be an object")
    expect(() => mapRows([{ ticket: 1, tags: [1] }], fields)).toThrow("row 1: 'tags' must be a list of strings")
  })
})

describe('promotedRows', () => {
  it('turns failed and crashed trials into one case per original case', () => {
    const trial = (id: string, caseId: string, status: Trial['status'], user?: unknown) =>
      ({
        id,
        caseId,
        runId: 'r1',
        status,
        turns: user === undefined ? [] : [{ index: 0, user, reply: null }]
      }) as unknown as Trial
    const records = [
      { trialId: 't1', verdict: 'fail' },
      { trialId: 't2', verdict: 'fail' },
      { trialId: 't3', verdict: 'pass' }
    ] as ScoreRecord[]
    const rows = promotedRows(
      [
        trial('t1', 'a', 'ok', 'q1'),
        trial('t2', 'a', 'ok', 'q1'),
        trial('t3', 'b', 'ok', 'q2'),
        trial('t4', 'c', 'error', 'q3'),
        trial('t5', 'd', 'error')
      ],
      records
    )
    expect(rows).toEqual([
      { id: 'a-r1', input: 'q1', tags: ['promoted'], origin: 'promoted' },
      { id: 'c-r1', input: 'q3', tags: ['promoted'], origin: 'promoted' }
    ])
  })

  it('keeps the later user messages of a conversation as a script', () => {
    const conversation = {
      id: 't1',
      caseId: 'chat',
      runId: 'r1',
      status: 'ok',
      turns: [
        { index: 0, user: 'hi', reply: 'hello' },
        { index: 1, user: 'refund A-1', reply: 'done' }
      ]
    } as unknown as Trial
    expect(promotedRows([conversation], [{ trialId: 't1', verdict: 'fail' } as ScoreRecord])).toEqual([
      {
        id: 'chat-r1',
        input: 'hi',
        scenario: { script: ['refund A-1'], maxTurns: 2 },
        tags: ['promoted'],
        origin: 'promoted'
      }
    ])
  })
})

describe('appendCases', () => {
  it('appends new ids and skips existing ones', async () => {
    const file = join(root, 'suites', 'new.jsonl')
    const row = { id: 'a', input: 1, tags: [], origin: 'imported' as const }
    expect(await appendCases(file, [row, row])).toEqual({ added: 1, skipped: 1 })
    expect(await appendCases(file, [row, { ...row, id: 'b' }])).toEqual({ added: 1, skipped: 1 })
    expect((await readFile(file, 'utf8')).trim().split('\n')).toHaveLength(2)
    await expect(appendCases(join(root, 'cases.json'), [row])).rejects.toThrow('write cases to a .jsonl suite')
  })
})
