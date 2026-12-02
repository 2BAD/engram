import { join } from 'node:path'
import { type Io, loadRun, runsDir, type Values } from '~/cli/context.ts'
import { trialRequest } from '~/otel-export.ts'
import { encodeOtlpTraces } from '~/otel.ts'
import { resolveRun } from '~/store.ts'

export const exportRun = async (io: Io, values: Values, [ref = '@']: string[]): Promise<void> => {
  const dir = runsDir(io, values)
  const run = await loadRun(join(dir, await resolveRun(dir, ref)), values['score-set'])
  const records = new Map(run.records.map((record) => [record.trialId, record]))
  const requests = run.trials.map((trial) => trialRequest(run.meta.task, trial, records.get(trial.id)))
  const endpoint = values.endpoint
  if (endpoint === undefined) {
    io.out(requests.map((request) => JSON.stringify(request)).join('\n'))
    return
  }
  const url = `${endpoint.replace(/\/$/, '')}/v1/traces`
  for (const request of requests) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-protobuf' },
      body: Buffer.from(encodeOtlpTraces(request))
    })
    if (!response.ok) {
      throw new Error(`${url} answered ${response.status} ${response.statusText}`)
    }
  }
  io.out(`exported ${requests.length} trials of run ${run.meta.id} to ${url}`)
}
