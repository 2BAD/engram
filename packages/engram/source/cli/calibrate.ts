import { join } from 'node:path'
import { agreement, evaluatorLabel, labelSplit, type Pair } from '~/calibration.ts'
import { type Io, labelsDir, openPool, runsDir, type Values } from '~/cli/context.ts'
import { appendLabel, readLabels, writeCalibration } from '~/labels.ts'
import { describeTask, loadCases } from '~/run.ts'
import { readMeta, readTrials, resolveRun } from '~/store.ts'
import type { Pool } from '~/worker/supervisor.ts'

const requireCheck = (values: Values): string => {
  if (values.check === undefined) {
    throw new Error('choose the check with --check <name>')
  }
  return values.check
}

const show = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value, null, 2))

export const label = async (io: Io, values: Values, [ref = '@']: string[]): Promise<void> => {
  const ask = io.ask
  if (ask === undefined) {
    throw new Error('labeling needs an interactive terminal')
  }
  const check = requireCheck(values)
  const allowed = values.labels === undefined ? ['pass', 'fail'] : values.labels.split(',').map((entry) => entry.trim())
  const runId = await resolveRun(runsDir(io, values), ref)
  const runDir = join(runsDir(io, values), runId)
  const meta = await readMeta(runDir)
  const done = new Set(
    (await readLabels(labelsDir(io, values), check)).map((record) => `${record.runId}/${record.trialId}`)
  )
  const pool = await openPool(io, values)
  let added = 0
  try {
    const task = await describeTask(pool, meta.task)
    if (!task.checks.some((candidate) => candidate.name === check)) {
      throw new Error(`task '${task.name}' has no check '${check}'`)
    }
    const cases = new Map(
      (await loadCases(pool, meta.task)).flatMap((suite) => suite.cases).map((testCase) => [testCase.id, testCase])
    )
    const trials = (await readTrials(runDir)).filter(
      (trial) => !done.has(`${runId}/${trial.id}`) && cases.has(trial.caseId)
    )
    const answers = allowed.map((entry) => entry[0] ?? '')
    const shortcuts = new Set(answers).size === answers.length
    for (const [index, trial] of trials.entries()) {
      const testCase = cases.get(trial.caseId)
      io.out(
        [
          '',
          `[${index + 1}/${trials.length}] ${trial.id}  check ${check}`,
          `input:\n${show(testCase?.input)}`,
          ...(testCase?.expected === undefined ? [] : [`expected:\n${show(testCase.expected)}`]),
          trial.output === undefined
            ? `no output (${trial.status}, ${trial.stopReason})`
            : `output:\n${show(trial.output)}`
        ].join('\n')
      )
      const choices = `${allowed.join('/')}${shortcuts ? ` [${answers.join('/')}]` : ''}, s to skip, q to quit`
      let answer = ''
      while (true) {
        answer = (await ask(`${choices}: `)).trim()
        if (answer === 'q' || answer === 's' || allowed.includes(answer) || (shortcuts && answers.includes(answer))) {
          break
        }
      }
      if (answer === 'q') {
        break
      }
      if (answer === 's') {
        continue
      }
      await appendLabel(labelsDir(io, values), {
        task: meta.task,
        check,
        runId,
        trialId: trial.id,
        split: labelSplit(`${runId}/${trial.id}`),
        label: allowed.includes(answer) ? answer : (allowed[answers.indexOf(answer)] as string),
        labeledAt: new Date().toISOString(),
        trial,
        case: testCase as Record<string, unknown>
      })
      added++
    }
  } finally {
    pool.stop()
  }
  const total = (await readLabels(labelsDir(io, values), check)).length
  io.out(io.json ? JSON.stringify({ check, added, total }) : `\nadded ${added} labels for ${check}, ${total} in total`)
}

const evaluate = async (pool: Pool, check: string, records: Awaited<ReturnType<typeof readLabels>>) => {
  const pairs: (Pair & { split: 'dev' | 'test' })[] = []
  let noVerdict = 0
  await Promise.all(
    records.map(async (record) => {
      const response = await pool.request({
        type: 'evaluate',
        task: record.task,
        check,
        trial: record.trial,
        case: record.case as never
      })
      if (response.type === 'failed') {
        throw new Error(response.message)
      }
      const score = response.type === 'scores' ? response.scores[0] : undefined
      const evaluator = score === undefined ? undefined : evaluatorLabel(score)
      if (score === undefined || evaluator === undefined) {
        noVerdict++
        return
      }
      pairs.push({ human: record.label, evaluator, split: record.split })
    })
  )
  return { pairs, noVerdict }
}

const percent = (value: number | undefined): string => (value === undefined ? '-' : `${(value * 100).toFixed(1)}%`)

export const judge = async (io: Io, values: Values, [action, name]: string[]): Promise<void> => {
  if (action !== 'calibrate' || name === undefined) {
    throw new Error('usage: engram judge calibrate <check>')
  }
  const records = await readLabels(labelsDir(io, values), name)
  if (records.length === 0) {
    throw new Error(`no labels for '${name}': add some with engram label <run> --check ${name}`)
  }
  const pool = await openPool(io, values)
  try {
    const { pairs, noVerdict } = await evaluate(pool, name, records)
    const result = {
      check: name,
      calibratedAt: new Date().toISOString(),
      labels: records.length,
      noVerdict,
      all: agreement(pairs),
      dev: agreement(pairs.filter((pair) => pair.split === 'dev')),
      test: agreement(pairs.filter((pair) => pair.split === 'test'))
    }
    const path = await writeCalibration(labelsDir(io, values), name, result)
    if (io.json) {
      io.out(JSON.stringify({ ...result, path }))
      return
    }
    const line = (split: string, stats: typeof result.all) =>
      `${split.padEnd(5)} n ${String(stats.n).padStart(4)}  agreement ${percent(stats.agreement)}  kappa ${stats.kappa === undefined ? '-' : stats.kappa.toFixed(2)}  TPR ${percent(stats.truePositiveRate)}  TNR ${percent(stats.trueNegativeRate)}`
    io.out(
      [
        `calibration of ${name} against ${records.length} human labels${noVerdict === 0 ? '' : ` (${noVerdict} without an evaluator verdict)`}`,
        line('dev', result.dev),
        line('test', result.test),
        line('all', result.all),
        ...(result.all.n < 30 ? ['fewer than 30 labels: kappa is not reliable yet'] : []),
        `saved ${path}`
      ].join('\n')
    )
  } finally {
    pool.stop()
  }
}
