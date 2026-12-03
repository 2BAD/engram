import { join } from 'node:path'
import { type Io, loadRun, type LoadedRun, runsDir, type Values } from '~/cli/context.ts'
import { type Comparison, compareScoreSets, compareSides, runSide } from '~/compare.ts'
import { compareLints, type Lint } from '~/lints.ts'
import { renderComparison, renderScoreSetComparison } from '~/render.ts'
import { resolveRun } from '~/store.ts'

const pickVariant = (run: LoadedRun, requested: string | undefined, role: string): string => {
  if (run.meta.failedIn !== undefined) {
    throw new Error(
      `run ${run.meta.id} only has cases that failed in run ${run.meta.failedIn}: engram show lists them case by case`
    )
  }
  const variants = Object.keys(run.meta.variants)
  if (requested !== undefined) {
    if (!variants.includes(requested)) {
      throw new Error(`run ${run.meta.id} has no variant '${requested}': ${variants.join(', ')}`)
    }
    return requested
  }
  if (variants.length !== 1) {
    throw new Error(
      `run ${run.meta.id} has several variants, choose the ${role} with --variant <baseline> --variant <candidate>`
    )
  }
  return variants[0] as string
}

export const resolveComparison = async (
  io: Io,
  values: Values,
  [first = '@', second]: string[]
): Promise<{ comparison: Comparison; lints: Lint[] }> => {
  const dir = runsDir(io, values)
  if ((values.variant?.length ?? 0) > 2) {
    throw new Error('compare takes at most two --variant: the baseline, then the candidate')
  }
  const [baselineVariant, candidateVariant] = values.variant ?? []
  const baseline = await loadRun(join(dir, await resolveRun(dir, first)), values['score-set'])
  if (second === undefined) {
    const variants = Object.keys(baseline.meta.variants)
    const before = baselineVariant ?? variants[0]
    const after = candidateVariant ?? variants[1]
    if (before === undefined || after === undefined) {
      throw new Error(`run ${baseline.meta.id} has one variant: name a second run to compare with`)
    }
    const comparison = compareSides(
      runSide(baseline, pickVariant(baseline, before, 'baseline')),
      runSide(baseline, pickVariant(baseline, after, 'candidate'))
    )
    return { comparison, lints: compareLints(comparison) }
  }
  const candidate = await loadRun(join(dir, await resolveRun(dir, second)), values['score-set'])
  const comparison = compareSides(
    runSide(baseline, pickVariant(baseline, baselineVariant, 'baseline')),
    runSide(candidate, pickVariant(candidate, candidateVariant ?? baselineVariant, 'candidate'))
  )
  return { comparison, lints: compareLints(comparison) }
}

export const compare = async (io: Io, values: Values, positionals: string[]): Promise<void> => {
  if (values['score-sets'] !== undefined) {
    const [first, second] = values['score-sets'].split(',').map((entry) => entry.trim())
    if (first === undefined || second === undefined) {
      throw new Error('--score-sets takes two score set ids: <first>,<second>')
    }
    const dir = runsDir(io, values)
    const runDir = join(dir, await resolveRun(dir, positionals[0] ?? '@'))
    const result = compareScoreSets((await loadRun(runDir, first)).records, (await loadRun(runDir, second)).records)
    io.out(io.json ? JSON.stringify(result) : renderScoreSetComparison(first, second, result))
    return
  }
  const { comparison, lints } = await resolveComparison(io, values, positionals)
  io.out(io.json ? JSON.stringify({ ...comparison, lints }) : renderComparison(comparison, lints))
}
