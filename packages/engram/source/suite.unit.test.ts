import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { caseSchema } from '~/case.ts'
import { loadSuite } from '~/suite.ts'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'engram-suite-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const writeCases = async (directory: string, files: Record<string, unknown>): Promise<string> => {
  const path = join(root, directory)
  await mkdir(path, { recursive: true })
  await Promise.all(
    Object.entries(files).map(([name, value]) =>
      writeFile(join(path, name), typeof value === 'string' ? value : JSON.stringify(value))
    )
  )
  return path
}

const writeLines = async (name: string, lines: string[]): Promise<string> => {
  const path = join(root, name)
  await writeFile(path, lines.join('\n'))
  return path
}

describe('loadSuite', () => {
  it('loads a directory of case files sorted by id', async () => {
    const path = await writeCases('billing', {
      'b.json': { id: 'b', input: 'second' },
      'a.json': { id: 'a', input: 'first' },
      'notes.txt': 'not a case'
    })
    const suite = await loadSuite(path, caseSchema, '/')
    expect(suite.name).toBe('billing')
    expect(suite.cases.map((testCase) => testCase.id)).toEqual(['a', 'b'])
    expect(suite.cases[0]?.inputHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('uses the file name as id when a case file has none', async () => {
    const path = await writeCases('named', { 'refund-1.json': { input: 'x' } })
    const suite = await loadSuite(path, caseSchema, '/')
    expect(suite.cases[0]?.id).toBe('refund-1')
  })

  it('loads a jsonl file and skips blank lines', async () => {
    const path = await writeLines('support.jsonl', ['{"id":"a","input":1}', '', '{"id":"b","input":2}', ''])
    const suite = await loadSuite(path, caseSchema, '/')
    expect(suite.name).toBe('support')
    expect(suite.cases).toHaveLength(2)
  })

  it('gives the same hash for the same cases in any order or format', async () => {
    const directory = await writeCases('dir', { 'x.json': { id: 'b', input: 2 }, 'y.json': { id: 'a', input: 1 } })
    const lines = await writeLines('lines.jsonl', ['{"input":1,"id":"a"}', '{"id":"b","input":2}'])
    expect((await loadSuite(directory, caseSchema, '/')).hash).toBe((await loadSuite(lines, caseSchema, '/')).hash)
  })

  it('changes the hash when a label changes', async () => {
    const before = await writeLines('before.jsonl', ['{"id":"a","input":1,"expected":{"x":1}}'])
    const after = await writeLines('after.jsonl', ['{"id":"a","input":1,"expected":{"x":2}}'])
    expect((await loadSuite(before, caseSchema, '/')).hash).not.toBe((await loadSuite(after, caseSchema, '/')).hash)
  })

  it('reports the line of invalid JSON', async () => {
    const path = await writeLines('broken.jsonl', ['{"id":"a","input":1}', '{oops'])
    await expect(loadSuite(path, caseSchema, '/')).rejects.toThrow(`${path}:2: invalid JSON`)
  })

  it('reports every invalid case and duplicate id at once', async () => {
    const path = await writeLines('bad.jsonl', ['{"id":"a","input":1}', '{"id":"b"}', '{"id":"a","input":2}'])
    const loading = loadSuite(path, caseSchema, '/')
    await expect(loading).rejects.toThrow(`${path}:2:`)
    await expect(loading).rejects.toThrow(`${path}:3: duplicate case id 'a', first defined at ${path}:1`)
  })

  it('rejects files that are not suites', async () => {
    const path = await writeLines('cases.csv', ['id,input'])
    await expect(loadSuite(path, caseSchema, '/')).rejects.toThrow(
      'a suite is a directory of .json files or a .jsonl file'
    )
  })

  it('validates with a project schema', async () => {
    const projectSchema = caseSchema.extend({ priority: z.int() })
    const path = await writeLines('project.jsonl', ['{"id":"a","input":1,"priority":2}'])
    const suite = await loadSuite(path, projectSchema, '/')
    expect(suite.cases[0]?.priority).toBe(2)
  })
})

describe('loadSuite with a loader', () => {
  it('validates loaded cases and keeps what the loader skipped', async () => {
    const suite = await loadSuite(
      {
        name: 'generated',
        load: async () => ({ cases: [{ id: 'a', input: 1 }], skipped: { 'incomplete traces': 1 } })
      },
      caseSchema,
      '/'
    )
    expect(suite).toMatchObject({ name: 'generated', cases: [{ id: 'a' }], skipped: { 'incomplete traces': 1 } })
    await expect(
      loadSuite({ name: 'broken', load: async () => ({ cases: [{ id: 'b' }] }) }, caseSchema, '/')
    ).rejects.toThrow('invalid suite broken\ngenerated[0]'.replace('generated', 'broken'))
  })

  it('tells what a promoted case is missing', async () => {
    const projectSchema = caseSchema.extend({ fixtures: z.object({ orders: z.array(z.string()) }) })
    const loading = loadSuite(
      { name: 'promoted', load: async () => ({ cases: [{ id: 'p', input: 'hi', origin: 'promoted' }] }) },
      projectSchema,
      '/'
    )
    await expect(loading).rejects.toThrow('at fixtures')
    await expect(loading).rejects.toThrow('promoted cases carry only the conversation')
  })
})
