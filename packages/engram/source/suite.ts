import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { z } from 'zod'
import { type Case, hashCase } from '~/case.ts'
import { contentHash } from '~/hash.ts'

export type SuiteCase<T extends Case> = T & { inputHash: string; labelHash: string }

export type Suite<T extends Case> = {
  name: string
  hash: string
  cases: SuiteCase<T>[]
  skipped?: Record<string, number>
}

export type SuiteSource = {
  name: string
  load: () => Promise<{ cases: unknown[]; skipped?: Record<string, number> }>
}

type RawCase = { location: string; value: unknown }

const parseJson = (text: string, location: string): unknown => {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${location}: invalid JSON (${(error as Error).message})`)
  }
}

const readDirectory = async (path: string): Promise<RawCase[]> => {
  const files = (await readdir(path)).filter((file) => extname(file) === '.json').sort()
  return Promise.all(
    files.map(async (file) => {
      const location = join(path, file)
      const value = parseJson(await readFile(location, 'utf8'), location)
      const withId = value !== null && typeof value === 'object' ? { id: basename(file, '.json'), ...value } : value
      return { location, value: withId }
    })
  )
}

const readJsonLines = async (path: string): Promise<RawCase[]> => {
  const lines = (await readFile(path, 'utf8')).split('\n')
  return lines.flatMap((line, index) => {
    if (line.trim() === '') {
      return []
    }
    const location = `${path}:${index + 1}`
    return [{ location, value: parseJson(line, location) }]
  })
}

const readRawCases = async (path: string): Promise<RawCase[]> => {
  if ((await stat(path)).isDirectory()) {
    return readDirectory(path)
  }
  if (extname(path) === '.jsonl') {
    return readJsonLines(path)
  }
  throw new Error(`${path}: a suite is a directory of .json files or a .jsonl file`)
}

const buildSuite = <T extends Case>(name: string, raws: RawCase[], schema: z.ZodType<T>): Suite<T> => {
  const problems: string[] = []
  const seen = new Map<string, string>()
  const cases: SuiteCase<T>[] = []

  for (const raw of raws) {
    const result = schema.safeParse(raw.value)
    if (!result.success) {
      const promoted = (raw.value as { origin?: unknown } | null)?.origin === 'promoted'
      problems.push(
        `${raw.location}: ${z.prettifyError(result.error)}${promoted ? '\n  promoted cases carry only the conversation: add the fixtures and labels this task needs' : ''}`
      )
      continue
    }
    const previous = seen.get(result.data.id)
    if (previous !== undefined) {
      problems.push(`${raw.location}: duplicate case id '${result.data.id}', first defined at ${previous}`)
      continue
    }
    seen.set(result.data.id, raw.location)
    cases.push({ ...result.data, ...hashCase(result.data) })
  }

  if (problems.length > 0) {
    throw new Error(`invalid suite ${name}\n${problems.join('\n')}`)
  }

  const sorted = cases.toSorted((left, right) => (left.id < right.id ? -1 : 1))
  return {
    name,
    hash: contentHash(sorted.map(({ id, inputHash, labelHash }) => [id, inputHash, labelHash])),
    cases: sorted
  }
}

export const loadSuite = async <T extends Case>(
  source: string | SuiteSource,
  schema: z.ZodType<T>,
  root: string
): Promise<Suite<T>> => {
  if (typeof source === 'string') {
    const path = resolve(root, source)
    return buildSuite(basename(path, extname(path)), await readRawCases(path), schema)
  }
  const loaded = await source.load()
  const raws = loaded.cases.map((value, index) => ({ location: `${source.name}[${index}]`, value }))
  const suite = buildSuite(source.name, raws, schema)
  return loaded.skipped === undefined ? suite : { ...suite, skipped: loaded.skipped }
}
