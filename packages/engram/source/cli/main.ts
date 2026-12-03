import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { describeTask, executeRun, loadCases, scoreRun } from '~/run.ts'
import { listRuns, readMeta, readTrials, resolveRun } from '~/store.ts'
import { jsonSchemas } from '~/schemas.ts'
import { renderLints, renderReport } from '~/render.ts'
import type { Span } from '~/trial.ts'
import { judge, label } from '~/cli/calibrate.ts'
import { cases } from '~/cli/cases.ts'
import { baseline } from '~/cli/baseline.ts'
import { ci } from '~/cli/ci.ts'
import { compare } from '~/cli/compare.ts'
import { exportRun } from '~/cli/export.ts'
import { init } from '~/cli/init.ts'
import {
  type Io,
  integer,
  loadReport,
  loadRun,
  openPool,
  options,
  pickTask,
  positiveNumber,
  runsDir,
  type Values
} from '~/cli/context.ts'

const usage = `usage: engram <command> [options]

commands:
  init <template>        scaffold an eval: extraction, mcp-selection, mcp-agent, skill-trigger, skill-uplift
  run        run a task's variants over its cases, store the trials and score them
  score      score a stored run again with the current checks
  show       print the report for a scored run
  compare    compare two runs, or two variants of one run, case by case
  ci         check a run against rules and exit with code 1 when one fails
  baseline save [run]    save a scored run as baselines/<task>.json for ci
  cases import <file>    add JSON or JSONL rows to a suite
  cases promote <run>    add a run's failing trials to a suite as new cases
  list       list stored runs
  validate   load the config and every suite without running anything
  variant check   run one case through one variant without storing it
  schema     print the JSON Schemas of the stored file formats
  export     write a run as OpenTelemetry GenAI traces
  label      label a run's trials for one check by hand
  judge calibrate <check>   compare a check with the human labels

common options:
  --config <file>        config file (default engram.config.ts)
  --concurrency <n>      worker processes (default 4)
  --node-args <args>     node arguments for workers (default from package.json engram.nodeArgs)
  --runs <dir>           directory for stored runs (default runs)
  --json                 print JSON instead of text

run options:
  --task <name>          task to run (default: the only task)
  --variant <name>       variant to run, repeatable (default: all)
  -k <n>                 repeats per case (default 3)
  --seed <n>             run seed (default 0)
  --timeout <ms>         per trial timeout (default 120000)
  --case <id>            case to run, repeatable
  --tag <tag>            run cases with this tag, repeatable
  --split <split>        run cases of this split: dev, test or holdout, repeatable (default: all but holdout)
  --limit <n>            run at most n cases
  --label <text>         label shown in reports
  --max-cost <usd>       stop starting trials and scores once the run's cost reaches this amount
  --resume <run>         complete a run: run missing trials, rerun infrastructure errors
  --failed               only cases that failed in the task's latest scored run

score and show take a run reference: #N, N, @ (latest) or a run id (default @).
score options:
  --max-cost <usd>       stop starting scores once evaluator cost reaches this amount
show options:
  --score-set <id>       score set to show (default: the latest)
  --must-pass tag:<tag>  list cases with this tag that did not pass every repeat, repeatable

compare options:
  compare <a> <b>        compare runs a and b; compare <a> compares two variants of run a
  --variant <name>       baseline, then candidate variant (default: the first two, or the only one)
  --score-sets <s>,<t>   compare two score sets of one run, verdict by verdict

ci options (ci <run>):
  --must-pass tag:<tag>  every case with this tag passes every repeat
  --margin <f>           largest drop below baselines/<task>.json for each variant (default 0.05)
  --max-cost-increase <f>  maximum rise in cost per passing trial, for example 0.2
  --max-infra <f>        maximum share of infrastructure errors (default 0.05)
  --min-kappa <f>        minimum judge agreement with human labels for calibrated required checks
  --junit <file>         write JUnit XML
  --markdown <file>      write a markdown summary for pull request comments
  --baselines <dir>      directory of baseline files (default baselines)

export options (export <run>):
  --endpoint <url>       send to this OTLP/HTTP endpoint instead of printing JSON lines
                         (headers from OTEL_EXPORTER_OTLP_HEADERS)
  --failed               only trials that failed or errored
  --case <id>            only this case, repeatable
  --variant <name>       only this variant, repeatable
  --score-set <id>       score set whose verdicts and scores to include (default: the latest)

cases options:
  --to <suite>.jsonl     suite file to append to
  --input-field <path>   field holding the case input (default input)
  --id-field <path>      field holding the case id (default id, else a hash of the input)
  --expected-field <path>  field holding the expected value (default expected)

label and calibration options:
  --check <name>         check to label
  --labels <a,b,c>       allowed labels (default pass,fail)
  --labels-dir <dir>     directory for labels (default labels)`

const splits = (values: string[]): string[] => {
  const unknown = values.filter((value) => !['dev', 'test', 'holdout'].includes(value))
  if (unknown.length > 0) {
    throw new Error(`--split takes dev, test or holdout, got ${unknown.map((value) => `'${value}'`).join(', ')}`)
  }
  return values
}

const shortId = async (dir: string, runId: string): Promise<number> => (await listRuns(dir)).indexOf(runId) + 1

const failedCases = async (dir: string, task: string): Promise<{ run: string; cases: string[] }> => {
  for (const runId of (await listRuns(dir)).toReversed()) {
    const run = await loadRun(join(dir, runId))
    if (run.meta.task !== task || run.scoreSetId === undefined) {
      continue
    }
    const cases = [
      ...new Set(
        run.records
          .filter((record) => record.verdict === 'fail' || record.verdict === 'error')
          .map((record) => record.caseId)
      )
    ].toSorted()
    if (cases.length === 0) {
      throw new Error(`no case failed in run ${runId}, the latest scored run of task '${task}'`)
    }
    return { run: runId, cases }
  }
  throw new Error(`task '${task}' has no scored run to take failed cases from`)
}

const commands: Record<string, (io: Io, values: Values, positionals: string[]) => Promise<void>> = {
  label,
  judge,
  compare,
  ci,
  baseline,
  export: exportRun,
  cases,
  init,
  run: async (io, values) => {
    const pool = await openPool(io, values)
    try {
      const task = await pickTask(pool, values.task)
      const resume = values.resume === undefined ? undefined : await resolveRun(runsDir(io, values), values.resume)
      const failed = values.failed ? await failedCases(runsDir(io, values), task) : undefined
      const cases =
        failed === undefined
          ? values.case
          : failed.cases.filter((caseId) => values.case === undefined || values.case.includes(caseId))
      const { meta, trials } = await executeRun({
        pool,
        root: io.cwd,
        runsDir: runsDir(io, values),
        task,
        ...(values.variant === undefined ? {} : { variants: values.variant }),
        k: integer('k', values.k, 1),
        seed: integer('seed', values.seed, 0),
        timeoutMs: integer('timeout', values.timeout, 1),
        selection: {
          ...(cases === undefined ? {} : { cases }),
          ...(values.tag === undefined ? {} : { tags: values.tag }),
          ...(values.split === undefined ? {} : { splits: splits(values.split) }),
          ...(values.limit === undefined ? {} : { limit: integer('limit', values.limit, 1) })
        },
        ...(values.label === undefined ? {} : { label: values.label }),
        ...(values['max-cost'] === undefined ? {} : { maxCostUsd: positiveNumber('max-cost', values['max-cost']) }),
        ...(resume === undefined ? {} : { resume }),
        ...(failed === undefined ? {} : { failedIn: failed.run })
      })
      const id = await shortId(runsDir(io, values), meta.id)
      const skipped = meta.suites.flatMap((suite) =>
        Object.entries(suite.skipped ?? {}).map(([reason, count]) => `suite ${suite.name} skipped ${count} ${reason}`)
      )
      const runDir = join(runsDir(io, values), meta.id)
      const budget = values['max-cost'] === undefined ? undefined : positiveNumber('max-cost', values['max-cost'])
      const spent = (await readTrials(runDir)).reduce(
        (total, trial) => total + (trial.costUsd ?? 0) + (trial.simulatorCostUsd ?? 0),
        0
      )
      const { scoreSetId } = await scoreRun(
        pool,
        runDir,
        budget === undefined ? undefined : Math.max(budget - spent, 0)
      )
      const { report, lints } = await loadReport(io, runDir, values, scoreSetId)
      io.out(
        io.json
          ? JSON.stringify({ shortId: id, trials, ...report, lints })
          : [
              `run #${id} ${meta.id}: ${trials} trials`,
              ...skipped,
              '',
              `${renderReport(report)}${renderLints(lints)}`
            ].join('\n')
      )
    } finally {
      pool.stop()
    }
  },

  score: async (io, values, [ref = '@']) => {
    const runId = await resolveRun(runsDir(io, values), ref)
    const pool = await openPool(io, values)
    try {
      const runDir = join(runsDir(io, values), runId)
      const maxCost = values['max-cost'] === undefined ? undefined : positiveNumber('max-cost', values['max-cost'])
      const { scoreSetId, excluded, suitesUnavailable } = await scoreRun(pool, runDir, maxCost)
      const { report, lints } = await loadReport(io, runDir, values, scoreSetId)
      if (io.json) {
        io.out(
          JSON.stringify({
            ...report,
            lints,
            excluded,
            ...(suitesUnavailable === undefined ? {} : { suitesUnavailable })
          })
        )
        return
      }
      if (suitesUnavailable !== undefined) {
        io.out(`suites did not load, scored with the cases stored in the run: ${suitesUnavailable}\n`)
      }
      io.out(`${renderReport(report)}${renderLints(lints)}`)
      if (excluded.length > 0) {
        io.out(`\nexcluded ${excluded.length} trials whose case input changed or was removed: ${excluded.join(', ')}`)
      }
    } finally {
      pool.stop()
    }
  },

  show: async (io, values, [ref = '@']) => {
    const runId = await resolveRun(runsDir(io, values), ref)
    const runDir = join(runsDir(io, values), runId)
    const { report, lints } = await loadReport(io, runDir, values)
    io.out(io.json ? JSON.stringify({ ...report, lints }) : `${renderReport(report)}${renderLints(lints)}`)
  },

  schema: async (io) => {
    io.out(JSON.stringify(jsonSchemas(), null, io.json ? undefined : 2))
  },

  list: async (io, values) => {
    const runs = await Promise.all(
      (await listRuns(runsDir(io, values))).map(async (id) => readMeta(join(runsDir(io, values), id)))
    )
    if (io.json) {
      io.out(JSON.stringify(runs.map((meta, index) => ({ shortId: index + 1, ...meta }))))
      return
    }
    io.out(
      runs.length === 0
        ? 'no runs yet'
        : runs
            .map(
              (meta, index) =>
                `#${index + 1}  ${meta.id}  ${meta.task}  ${Object.keys(meta.variants).join(',')}  k=${meta.k}${meta.label === undefined ? '' : `  ${meta.label}`}${meta.completedAt === undefined ? '  (incomplete)' : ''}`
            )
            .join('\n')
    )
  },

  variant: async (io, values, [action]) => {
    if (action !== 'check') {
      throw new Error('usage: engram variant check [--task <name>] [--variant <name>] [--case <id>]')
    }
    const pool = await openPool(io, values)
    try {
      const task = await describeTask(pool, await pickTask(pool, values.task))
      const variants = values.variant ?? Object.keys(task.variants)
      if (variants.length !== 1) {
        throw new Error(`choose one variant with --variant: ${variants.join(', ')}`)
      }
      const [variant] = variants as [string]
      const cases = (await loadCases(pool, task.name)).flatMap((suite) => suite.cases)
      const testCase =
        values.case === undefined ? cases[0] : cases.find((candidate) => candidate.id === values.case?.[0])
      if (testCase === undefined) {
        throw new Error(`no case to check in task '${task.name}'`)
      }
      const spans: Span[] = []
      const timeoutMs = integer('timeout', values.timeout, 1)
      const response = await pool.request(
        {
          type: 'trial',
          task: task.name,
          variant,
          input: testCase.input,
          ...(testCase.fixtures === undefined ? {} : { fixtures: testCase.fixtures }),
          seed: 0,
          timeoutMs
        },
        {
          timeoutMs: timeoutMs + Math.min(5000, timeoutMs),
          onEvent: (event) => {
            if (event.type === 'span') {
              spans.push(event.span)
            }
          }
        }
      )
      if (response.type !== 'result') {
        throw new Error(response.type === 'failed' ? response.message : `unexpected '${response.type}' reply`)
      }
      const report = {
        task: task.name,
        variant,
        case: testCase.id,
        status: response.status,
        stopReason: response.stopReason,
        spans: spans.length,
        output: response.output,
        error: response.error
      }
      io.out(
        io.json
          ? JSON.stringify(report)
          : [
              `${variant} on case ${testCase.id}: ${response.status} (${response.stopReason}), ${spans.length} spans`,
              response.error === undefined ? `output: ${JSON.stringify(response.output)}` : `error: ${response.error}`
            ].join('\n')
      )
      if (response.status !== 'ok') {
        throw new Error('variant check failed')
      }
    } finally {
      pool.stop()
    }
  },

  validate: async (io, values) => {
    const pool = await openPool(io, values)
    try {
      const response = await pool.request({ type: 'describe' })
      const names = response.type === 'described' ? response.tasks.map((task) => task.name) : []
      const tasks = await Promise.all(
        names.map(async (name) => {
          const task = await describeTask(pool, name)
          const suites = await loadCases(pool, name)
          return {
            task: name,
            variants: Object.keys(task.variants),
            checks: task.checks.map((check) => check.name),
            suites: suites.map((suite) => ({ name: suite.name, cases: suite.cases.length }))
          }
        })
      )
      io.out(
        io.json
          ? JSON.stringify({ valid: true, tasks })
          : tasks
              .map(
                (task) =>
                  `${task.task}: ${task.suites.map((suite) => `${suite.name} (${suite.cases} cases)`).join(', ')}; variants ${task.variants.join(', ')}; checks ${task.checks.join(', ')}`
              )
              .join('\n')
      )
    } finally {
      pool.stop()
    }
  }
}

export const main = async (argv: string[], io: Io): Promise<number> => {
  try {
    const { values, positionals } = parseArgs({ args: argv, options, allowPositionals: true })
    const [name, ...rest] = positionals
    const command = name === undefined ? undefined : commands[name]
    if (values.help || command === undefined) {
      ;(command === undefined && name !== undefined ? io.err : io.out)(
        name === undefined || values.help ? usage : `unknown command '${name}'\n\n${usage}`
      )
      return command === undefined && name !== undefined ? 2 : 0
    }
    await command({ ...io, json: io.json || values.json }, values, rest)
    return 0
  } catch (error) {
    const message = (error as Error).message
    io.err(io.json ? JSON.stringify({ error: message }) : `engram: ${message}`)
    return 1
  }
}
