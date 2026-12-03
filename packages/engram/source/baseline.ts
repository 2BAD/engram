import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { perPassUsd, type Side, type StoredRun } from '~/compare.ts'
import { caseOutcomes } from '~/report.ts'
import { simulatorConfigSchema } from '~/simulator.ts'
import { systemConfigSchema } from '~/system-config.ts'

const outcomeSchema = z.object({ passes: z.int().nonnegative(), trials: z.int().positive() })

export const baselineSchema = z.object({
  schemaVersion: z.literal(1, { error: 'saved by an older engram, save it again' }),
  task: z.string(),
  run: z.string(),
  label: z.string().optional(),
  git: z.object({ commit: z.string(), dirty: z.boolean() }).optional(),
  engram: z.string(),
  k: z.int().positive(),
  seed: z.int(),
  checks: z.array(z.object({ name: z.string(), version: z.string() })),
  simulator: simulatorConfigSchema.optional(),
  cases: z.record(z.string(), z.string()),
  variants: z.record(
    z.string(),
    z.object({
      config: systemConfigSchema,
      perPassUsd: z.number().nonnegative().optional(),
      outcomes: z.record(z.string(), outcomeSchema)
    })
  )
})

export type Baseline = z.infer<typeof baselineSchema>

const sortedEntries = <Value>(entries: [string, Value][]): Record<string, Value> =>
  Object.fromEntries(entries.toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))

export const toBaseline = (run: StoredRun): Baseline => {
  const { meta, scoreSet } = run
  if (scoreSet === undefined || run.records.length === 0) {
    throw new Error(`run ${meta.id} is not scored: run engram score first`)
  }
  if (meta.completedAt === undefined || meta.stoppedReason !== undefined || scoreSet.unscored !== undefined) {
    throw new Error(`run ${meta.id} is incomplete: resume and score it before saving it as the baseline`)
  }
  if (meta.failedIn !== undefined) {
    throw new Error(`run ${meta.id} only has cases that failed in run ${meta.failedIn}: run every case`)
  }
  return {
    schemaVersion: 1,
    task: meta.task,
    run: meta.id,
    ...(meta.label === undefined ? {} : { label: meta.label }),
    ...(meta.git === undefined ? {} : { git: meta.git }),
    engram: meta.versions.engram,
    k: meta.k,
    seed: meta.seed,
    checks: scoreSet.checks.map(({ name, version }) => ({ name, version })),
    ...(meta.simulator === undefined ? {} : { simulator: meta.simulator }),
    cases: sortedEntries(meta.cases.map((testCase) => [testCase.id, testCase.inputHash])),
    variants: Object.fromEntries(
      Object.entries(meta.subjects).map(([variant, config]) => {
        const cost = perPassUsd(run, variant)
        const outcomes = caseOutcomes(run.records.filter((record) => record.variant === variant))
        return [
          variant,
          {
            config,
            ...(cost === undefined ? {} : { perPassUsd: cost }),
            outcomes: sortedEntries(
              outcomes.map((outcome) => [outcome.caseId, { passes: outcome.passes, trials: outcome.trials }])
            )
          }
        ]
      })
    )
  }
}

export const baselineSide = (baseline: Baseline, variant: string): Side => {
  const stored = baseline.variants[variant]
  if (stored === undefined) {
    throw new Error(`the baseline has no variant '${variant}': ${Object.keys(baseline.variants).join(', ')}`)
  }
  return {
    run: baseline.run,
    ...(baseline.label === undefined ? {} : { label: baseline.label }),
    variant,
    seed: baseline.seed,
    inputHashes: new Map(Object.entries(baseline.cases)),
    outcomes: Object.entries(stored.outcomes).map(([caseId, outcome]) => ({ caseId, ...outcome })),
    config: stored.config,
    ...(baseline.simulator === undefined ? {} : { simulator: baseline.simulator }),
    checks: baseline.checks,
    ...(stored.perPassUsd === undefined ? {} : { perPassUsd: stored.perPassUsd })
  }
}

const baselineFile = (dir: string, task: string): string => join(dir, `${task}.json`)

const oneLineOutcomes = (text: string): string =>
  text.replaceAll(
    /\{\n\s+"passes": (\d+),\n\s+"trials": (\d+)\n\s+\}/g,
    (_, passes: string, trials: string) => `{ "passes": ${passes}, "trials": ${trials} }`
  )

export const writeBaseline = async (dir: string, baseline: Baseline): Promise<string> => {
  const file = baselineFile(dir, baseline.task)
  await mkdir(dir, { recursive: true })
  await writeFile(file, `${oneLineOutcomes(JSON.stringify(baseline, null, 2))}\n`)
  return file
}

export const readBaseline = async (dir: string, task: string): Promise<Baseline | undefined> => {
  const file = baselineFile(dir, task)
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
  const result = baselineSchema.safeParse(JSON.parse(text))
  if (!result.success) {
    throw new Error(`${file}: ${z.prettifyError(result.error)}`)
  }
  return result.data
}
