import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { z } from 'zod'
import { type Case, caseSchema } from '~/case.ts'
import { scoreSchema } from '~/score.ts'
import type { SuiteCase } from '~/suite.ts'
import { simulatorConfigSchema } from '~/simulator.ts'
import { systemConfigSchema } from '~/system-config.ts'
import { type Trial, trialSchema } from '~/trial.ts'

export const runMetaSchema = z.object({
  schemaVersion: z.literal(2, { error: 'stored by an older engram, rerun it' }),
  id: z.string(),
  task: z.string(),
  failedIn: z.string().optional(),
  label: z.string().optional(),
  createdAt: z.string(),
  completedAt: z.string().optional(),
  stoppedReason: z.literal('max_cost').optional(),
  skipped: z.int().nonnegative().optional(),
  k: z.int().positive(),
  seed: z.int(),
  versions: z.object({ engram: z.string(), node: z.string() }),
  git: z.object({ commit: z.string(), dirty: z.boolean() }).optional(),
  suites: z.array(
    z.object({ name: z.string(), hash: z.string(), skipped: z.record(z.string(), z.int().nonnegative()).optional() })
  ),
  cases: z.array(
    z.object({
      id: z.string(),
      inputHash: z.string(),
      labelHash: z.string(),
      tags: z.array(z.string()),
      split: z.enum(['dev', 'test', 'holdout']).optional(),
      labelSource: z.enum(['human', 'judge', 'classifier', 'import']).optional(),
      origin: z.enum(['written', 'imported', 'promoted']).optional()
    })
  ),
  subjects: z.record(z.string(), systemConfigSchema),
  simulator: simulatorConfigSchema.optional()
})

export type RunMeta = z.infer<typeof runMetaSchema>

export const scoreRecordSchema = z.object({
  trialId: z.string(),
  caseId: z.string(),
  variant: z.string(),
  repeat: z.int().nonnegative(),
  verdict: z.enum(['pass', 'fail', 'error', 'skipped']),
  scores: z.array(scoreSchema)
})

export type ScoreRecord = z.infer<typeof scoreRecordSchema>

export const scoreSetMetaSchema = z.object({
  checks: z.array(
    z.object({
      name: z.string(),
      version: z.string(),
      group: z.string().optional(),
      required: z.boolean(),
      needs: z.array(z.string())
    })
  ),
  crossTables: z.array(z.tuple([z.string(), z.string()])),
  unscored: z.int().positive().optional()
})

export type ScoreSetMeta = z.infer<typeof scoreSetMetaSchema>

const metaFile = 'meta.json'
const trialsFile = 'trials.jsonl'
const compressedFile = 'trials.jsonl.zst'

const pad = (value: number): string => String(value).padStart(2, '0')

export const newRunId = (now = new Date()): string => {
  const date = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`
  const time = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}${String(now.getUTCMilliseconds()).padStart(3, '0')}`
  return `${date}-${time}-${randomBytes(2).toString('hex')}`
}

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

const parseLines = <T>(text: string, schema: z.ZodType<T>, file: string): T[] =>
  text.split('\n').flatMap((line, index) => {
    if (line.trim() === '') {
      return []
    }
    const result = schema.safeParse(JSON.parse(line))
    if (!result.success) {
      throw new Error(`${file}:${index + 1}: ${z.prettifyError(result.error)}`)
    }
    return [result.data]
  })

export const writeMeta = async (runDir: string, meta: RunMeta): Promise<void> => {
  await mkdir(runDir, { recursive: true })
  await writeFile(join(runDir, metaFile), `${JSON.stringify(meta, null, 2)}\n`)
}

export const readMeta = async (runDir: string): Promise<RunMeta> => {
  const file = join(runDir, metaFile)
  const result = runMetaSchema.safeParse(JSON.parse(await readFile(file, 'utf8')))
  if (!result.success) {
    throw new Error(`${file} was written by another engram version: ${z.prettifyError(result.error)}`)
  }
  return result.data
}

export const appendTrial = async (runDir: string, trial: Trial): Promise<void> => {
  await appendFile(join(runDir, trialsFile), `${JSON.stringify(trial)}\n`)
}

export const readTrials = async (runDir: string): Promise<Trial[]> => {
  const parts: string[] = []
  if (await exists(join(runDir, compressedFile))) {
    parts.push(zstdDecompressSync(await readFile(join(runDir, compressedFile))).toString('utf8'))
  }
  if (await exists(join(runDir, trialsFile))) {
    parts.push(await readFile(join(runDir, trialsFile), 'utf8'))
  }
  const trials = parseLines(parts.join('\n'), trialSchema, join(runDir, trialsFile))
  return [...new Map(trials.map((trial) => [trial.id, trial])).values()]
}

const casesFile = 'cases.jsonl.zst'

const runCaseSchema = caseSchema.extend({ inputHash: z.string(), labelHash: z.string() }).loose()

export const writeRunCases = async (runDir: string, cases: SuiteCase<Case>[]): Promise<void> => {
  const text = cases.map((testCase) => JSON.stringify(testCase)).join('\n')
  await writeFile(join(runDir, casesFile), zstdCompressSync(Buffer.from(`${text}\n`)))
}

export const readRunCases = async (runDir: string): Promise<SuiteCase<Case>[]> =>
  (await exists(join(runDir, casesFile)))
    ? parseLines(
        zstdDecompressSync(await readFile(join(runDir, casesFile))).toString('utf8'),
        runCaseSchema,
        join(runDir, casesFile)
      )
    : []

export const inlineBlobs = async (runDir: string, trial: Trial): Promise<Trial> => {
  if (trial.snapshots.every((snapshot) => snapshot.blob === undefined)) {
    return trial
  }
  const snapshots = await Promise.all(
    trial.snapshots.map(async (snapshot) =>
      snapshot.blob === undefined
        ? snapshot
        : { ...snapshot, inline: JSON.parse(await readFile(join(runDir, snapshot.blob), 'utf8')) as unknown }
    )
  )
  return { ...trial, snapshots }
}

export const completeRun = async (runDir: string, meta: RunMeta): Promise<RunMeta> => {
  const trials = await readTrials(runDir)
  const text = trials.map((trial) => JSON.stringify(trial)).join('\n')
  await writeFile(join(runDir, compressedFile), zstdCompressSync(Buffer.from(`${text}\n`)))
  await rm(join(runDir, trialsFile), { force: true })
  const completed = { ...meta, completedAt: new Date().toISOString() }
  await writeMeta(runDir, completed)
  return completed
}

export const writeScoreSet = async (runDir: string, scoreSetId: string, records: ScoreRecord[]): Promise<void> => {
  await mkdir(join(runDir, 'scores'), { recursive: true })
  await writeFile(
    join(runDir, 'scores', `${scoreSetId}.jsonl`),
    records.map((record) => `${JSON.stringify(record)}\n`).join('')
  )
}

export const writeScoreSetMeta = async (runDir: string, scoreSetId: string, meta: ScoreSetMeta): Promise<void> => {
  await mkdir(join(runDir, 'scores'), { recursive: true })
  await writeFile(join(runDir, 'scores', `${scoreSetId}.meta.json`), `${JSON.stringify(meta, null, 2)}\n`)
}

export const readScoreSetMeta = async (runDir: string, scoreSetId: string): Promise<ScoreSetMeta> =>
  scoreSetMetaSchema.parse(JSON.parse(await readFile(join(runDir, 'scores', `${scoreSetId}.meta.json`), 'utf8')))

export const readScoreSet = async (runDir: string, scoreSetId: string): Promise<ScoreRecord[]> => {
  const file = join(runDir, 'scores', `${scoreSetId}.jsonl`)
  return parseLines(await readFile(file, 'utf8'), scoreRecordSchema, file)
}

export const listScoreSets = async (runDir: string): Promise<string[]> => {
  if (!(await exists(join(runDir, 'scores')))) {
    return []
  }
  const files = await readdir(join(runDir, 'scores'), { withFileTypes: true })
  const sets = await Promise.all(
    files
      .filter((file) => file.isFile() && file.name.endsWith('.jsonl'))
      .map(async (file) => ({
        id: file.name.slice(0, -'.jsonl'.length),
        mtime: (await stat(join(runDir, 'scores', file.name))).mtimeMs
      }))
  )
  return sets.toSorted((left, right) => left.mtime - right.mtime).map((set) => set.id)
}

export const listRuns = async (runsDir: string): Promise<string[]> => {
  if (!(await exists(runsDir))) {
    return []
  }
  const entries = await readdir(runsDir, { withFileTypes: true })
  const runs = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => ((await exists(join(runsDir, entry.name, metaFile))) ? entry.name : undefined))
  )
  return runs.filter((run) => run !== undefined).toSorted()
}

export const resolveRun = async (runsDir: string, ref: string): Promise<string> => {
  const runs = await listRuns(runsDir)
  const shortId = /^#?(\d+)$/.exec(ref)?.[1]
  const resolved =
    ref === '@' ? runs.at(-1) : shortId === undefined ? runs.find((run) => run === ref) : runs[Number(shortId) - 1]
  if (resolved === undefined) {
    throw new Error(runs.length === 0 ? `no runs in ${runsDir}` : `no run matches '${ref}'`)
  }
  return resolved
}
