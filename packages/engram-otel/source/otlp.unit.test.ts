import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readSpans } from '~/otlp.ts'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'engram-otlp-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const request = (spans: unknown[]) => ({
  resourceSpans: [
    {
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'shop' } }] },
      scopeSpans: [{ spans }]
    }
  ]
})

const span = {
  traceId: 't1',
  spanId: 's1',
  parentSpanId: '',
  name: 'chat',
  startTimeUnixNano: '1700000000123456789',
  endTimeUnixNano: 1_700_000_000_500_000_000,
  attributes: [
    { key: 'text', value: { stringValue: 'hi' } },
    { key: 'tokens', value: { intValue: '42' } },
    { key: 'count', value: { intValue: 7 } },
    { key: 'ratio', value: { doubleValue: 0.5 } },
    { key: 'flag', value: { boolValue: true } },
    { key: 'list', value: { arrayValue: { values: [{ stringValue: 'a' }, { intValue: '1' }] } } },
    { key: 'map', value: { kvlistValue: { values: [{ key: 'k', value: { stringValue: 'v' } }] } } },
    { key: 'empty', value: {} }
  ],
  status: { code: 2, message: 'boom' }
}

describe('readSpans', () => {
  it('reads OTLP JSON and decodes attributes, times and errors', async () => {
    const file = join(root, 'one.json')
    await writeFile(file, JSON.stringify(request([span]), null, 2))
    expect(readSpans([file])).toEqual([
      {
        traceId: 't1',
        spanId: 's1',
        name: 'chat',
        startMs: 1_700_000_000_123,
        endMs: 1_700_000_000_500,
        attributes: {
          text: 'hi',
          tokens: 42,
          count: 7,
          ratio: 0.5,
          flag: true,
          list: ['a', 1],
          map: { k: 'v' },
          empty: undefined
        },
        resource: { 'service.name': 'shop' },
        error: 'boom'
      }
    ])
  })

  it('reads one request per line and every trace file in a directory', async () => {
    const dir = join(root, 'traces')
    await mkdir(dir)
    const second = { ...span, spanId: 's2', parentSpanId: 's1', status: { code: 1 }, attributes: [] }
    await writeFile(
      join(dir, 'b.jsonl'),
      `${JSON.stringify(request([span]))}\n\n${JSON.stringify(request([second]))}\n`
    )
    await writeFile(join(dir, 'notes.txt'), 'ignored')
    const spans = readSpans([dir])
    expect(spans.map((entry) => [entry.spanId, entry.parentSpanId, entry.error])).toEqual([
      ['s1', undefined, 'boom'],
      ['s2', 's1', undefined]
    ])
  })

  it('explains files that are not OTLP JSON', async () => {
    const file = join(root, 'bad.jsonl')
    await writeFile(file, '{"resourceSpans":[]}\n{oops\n')
    expect(() => readSpans([file])).toThrow(`${file}:2: invalid JSON`)
    await writeFile(file, '{"spans":[]}')
    expect(() => readSpans([file])).toThrow(`${file}: request 1 is not OTLP JSON`)
  })
})
