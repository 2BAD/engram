import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { trialSchema } from '~/trial.ts'

export const labelRecordSchema = z.object({
  task: z.string(),
  check: z.string(),
  runId: z.string(),
  trialId: z.string(),
  split: z.enum(['dev', 'test']),
  label: z.string(),
  labeledAt: z.string(),
  trial: trialSchema,
  case: z.record(z.string(), z.unknown())
})

export type LabelRecord = z.infer<typeof labelRecordSchema>

const file = (labelsDir: string, check: string): string => join(labelsDir, `${check.replaceAll(/[^\w.-]/g, '_')}.jsonl`)

export const readLabels = async (labelsDir: string, check: string): Promise<LabelRecord[]> => {
  let text: string
  try {
    text = await readFile(file(labelsDir, check), 'utf8')
  } catch {
    return []
  }
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => labelRecordSchema.parse(JSON.parse(line)))
}

export const appendLabel = async (labelsDir: string, record: LabelRecord): Promise<void> => {
  await mkdir(labelsDir, { recursive: true })
  await appendFile(file(labelsDir, record.check), `${JSON.stringify(record)}\n`)
}

export const writeCalibration = async (labelsDir: string, check: string, result: unknown): Promise<string> => {
  await mkdir(labelsDir, { recursive: true })
  const path = file(labelsDir, check).replace(/\.jsonl$/, '.calibration.json')
  await writeFile(path, `${JSON.stringify(result, null, 2)}\n`)
  return path
}

export const readCalibrations = async (labelsDir: string): Promise<Map<string, number | undefined>> => {
  const calibrations = new Map<string, number | undefined>()
  let files: string[]
  try {
    files = await readdir(labelsDir)
  } catch {
    return calibrations
  }
  for (const file of files.filter((name) => name.endsWith('.calibration.json'))) {
    const result = JSON.parse(await readFile(join(labelsDir, file), 'utf8')) as {
      check: string
      test?: { n: number; kappa?: number }
      all?: { kappa?: number }
    }
    calibrations.set(
      result.check,
      result.test !== undefined && result.test.n > 0 ? result.test.kappa : result.all?.kappa
    )
  }
  return calibrations
}
