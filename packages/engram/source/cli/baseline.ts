import { join, relative } from 'node:path'
import { baselineSide, readBaseline, toBaseline, writeBaseline } from '~/baseline.ts'
import { baselinesDir, type Io, loadRun, runsDir, type Values } from '~/cli/context.ts'
import { compareSides } from '~/compare.ts'
import { compareLints } from '~/lints.ts'
import { renderComparison } from '~/render.ts'
import { resolveRun } from '~/store.ts'

export const baseline = async (io: Io, values: Values, [action, ref = '@']: string[]): Promise<void> => {
  if (action !== 'save') {
    throw new Error('usage: engram baseline save [run]')
  }
  const dir = runsDir(io, values)
  const runId = await resolveRun(dir, ref)
  const next = toBaseline(await loadRun(join(dir, runId), values['score-set']))
  const current = await readBaseline(baselinesDir(io, values), next.task)
  const comparisons = Object.keys(next.variants).map((variant) => {
    if (current?.variants[variant] === undefined) {
      return { variant }
    }
    const comparison = compareSides(baselineSide(current, variant), baselineSide(next, variant))
    return { variant, comparison, lints: compareLints(comparison) }
  })
  const file = relative(io.cwd, await writeBaseline(baselinesDir(io, values), next))
  if (io.json) {
    io.out(JSON.stringify({ file, run: runId, comparisons }))
    return
  }
  const sections = comparisons.map(({ variant, comparison, lints }) =>
    comparison === undefined
      ? `${variant}: new in the baseline`
      : `${variant} against the saved baseline\n${renderComparison(comparison, lints ?? [])}`
  )
  io.out([...sections, `saved ${file}`].join('\n\n'))
}
