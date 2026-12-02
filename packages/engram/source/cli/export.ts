import { join } from 'node:path'
import { type Io, loadRun, runsDir, type Values } from '~/cli/context.ts'
import { traceIdOf, trialRequest } from '~/otel-export.ts'
import { encodeOtlpTraces } from '~/otel.ts'
import { resolveRun } from '~/store.ts'

const otlpHeaders = (): Record<string, string> => {
  const raw = process.env['OTEL_EXPORTER_OTLP_TRACES_HEADERS'] ?? process.env['OTEL_EXPORTER_OTLP_HEADERS'] ?? ''
  return Object.fromEntries(
    raw
      .split(',')
      .map((pair) => pair.split('='))
      .filter(([key, ...value]) => key !== undefined && key.trim() !== '' && value.length > 0)
      .map(([key, ...value]) => [
        decodeURIComponent((key as string).trim()),
        decodeURIComponent(value.join('=').trim())
      ])
  )
}

export const exportRun = async (io: Io, values: Values, [ref = '@']: string[]): Promise<void> => {
  const dir = runsDir(io, values)
  const run = await loadRun(join(dir, await resolveRun(dir, ref)), values['score-set'])
  const records = new Map(run.records.map((record) => [record.trialId, record]))
  const required = (run.scoreSet?.checks ?? []).filter((check) => check.required).map((check) => check.name)
  const trials = run.trials.filter((trial) => {
    const verdict = records.get(trial.id)?.verdict
    return (
      (values.case === undefined || values.case.includes(trial.caseId)) &&
      (values.subject === undefined || values.subject.includes(trial.variant)) &&
      (!values.failed || trial.status !== 'ok' || verdict === 'fail' || verdict === 'error')
    )
  })
  const requests = trials.map((trial) => trialRequest(run.meta.task, trial, records.get(trial.id), required))
  const endpoint = values.endpoint
  if (endpoint === undefined) {
    io.out(requests.map((request) => JSON.stringify(request)).join('\n'))
    return
  }
  const url = `${endpoint.replace(/\/$/, '')}/v1/traces`
  const headers = { ...otlpHeaders(), 'content-type': 'application/x-protobuf' }
  for (const request of requests) {
    const response = await fetch(url, { method: 'POST', headers, body: Buffer.from(encodeOtlpTraces(request)) })
    if (!response.ok) {
      throw new Error(`${url} answered ${response.status} ${response.statusText}`)
    }
  }
  const lines = trials.map(
    (trial) =>
      `${traceIdOf(trial)}  ${trial.caseId}  ${trial.variant}#${trial.repeat}  ${records.get(trial.id)?.verdict ?? trial.status}`
  )
  io.out([`exported ${requests.length} trials of run ${run.meta.id} to ${url}`, ...lines].join('\n'))
}
