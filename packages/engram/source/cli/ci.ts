import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { evaluateRules, junit, markdown } from '~/ci.ts'
import { resolveComparison } from '~/cli/compare.ts'
import { type Io, labelsDir, loadReport, positiveNumber, runsDir, type Values } from '~/cli/context.ts'
import { readCalibrations } from '~/labels.ts'
import { resolveRun } from '~/store.ts'

const fraction = (name: string, value: string | undefined): number | undefined =>
  value === undefined ? undefined : positiveNumber(name, value)

export const ci = async (io: Io, values: Values, [ref = '@']: string[]): Promise<void> => {
  const dir = runsDir(io, values)
  const runId = await resolveRun(dir, ref)
  const { report } = await loadReport(io, join(dir, runId), values)
  const comparison =
    values.baseline === undefined
      ? undefined
      : (await resolveComparison(io, values, [values.baseline, runId])).comparison
  const margin = fraction('margin', values.margin) ?? (comparison === undefined ? undefined : 0.05)
  const maxCostIncrease = fraction('max-cost-increase', values['max-cost-increase'])
  const minimumKappa = fraction('min-kappa', values['min-kappa'])
  const results = evaluateRules(report, comparison, {
    maxInfraRate: fraction('max-infra', values['max-infra']) ?? 0.05,
    ...(margin === undefined ? {} : { margin }),
    ...(maxCostIncrease === undefined ? {} : { maxCostIncrease }),
    ...(minimumKappa === undefined ? {} : { minimumKappa, calibration: await readCalibrations(labelsDir(io, values)) })
  })
  if (values.junit !== undefined) {
    await writeFile(resolve(io.cwd, values.junit), junit(`engram ${report.task}`, results))
  }
  const text = markdown(`engram ${report.task} run ${runId}`, results)
  if (values.markdown !== undefined) {
    await writeFile(resolve(io.cwd, values.markdown), text)
  }
  io.out(io.json ? JSON.stringify({ run: runId, passed: results.every((result) => result.pass), results }) : text)
  const failed = results.filter((result) => !result.pass)
  if (failed.length > 0) {
    throw new Error(`ci failed: ${failed.map((result) => result.rule).join(', ')}`)
  }
}
