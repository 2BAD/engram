import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gunzipSync } from 'node:zlib'
import { decodeOtlp, type OtlpBatch } from '~/otel.ts'

export type OtlpEndpoint = {
  env: Record<string, string>
  collect: () => OtlpBatch
  close: () => void
}

type Collector = { batches: OtlpBatch[]; errors: string[] }

const collectors = new Map<string, Collector>()
let listening: Promise<number> | undefined

const route = /^\/([\w-]+)\/v1\/(traces|logs)$/

const listen = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const match = route.exec(request.url ?? '')
      const collector = match === null ? undefined : collectors.get(match[1] as string)
      if (match === null || collector === undefined || request.method !== 'POST') {
        response.writeHead(404).end()
        request.resume()
        return
      }
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        const contentType = request.headers['content-type'] ?? ''
        try {
          const raw = Buffer.concat(chunks)
          const body = request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw
          collector.batches.push(decodeOtlp(body, contentType, match[2] as 'traces' | 'logs'))
          response.writeHead(200, { 'content-type': contentType }).end(contentType.includes('json') ? '{}' : '')
        } catch (error) {
          collector.errors.push((error as Error).message)
          response.writeHead(400).end()
        }
      })
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.unref()
      resolve((server.address() as AddressInfo).port)
    })
  })

export const openOtlpEndpoint = async (): Promise<OtlpEndpoint> => {
  listening ??= listen()
  const base = `http://127.0.0.1:${await listening}`
  const token = randomUUID()
  const collector: Collector = { batches: [], errors: [] }
  collectors.set(token, collector)
  return {
    env: {
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${base}/${token}/v1/traces`,
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${base}/${token}/v1/logs`,
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
      OTEL_TRACES_EXPORTER: 'otlp',
      OTEL_LOGS_EXPORTER: 'otlp',
      OTEL_METRICS_EXPORTER: 'none',
      OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT: 'true'
    },
    collect: () => {
      if (collector.errors.length > 0) {
        throw new Error(`the variant sent OTLP that engram cannot read: ${collector.errors.join('; ')}`)
      }
      return {
        spans: collector.batches.flatMap((batch) => batch.spans),
        events: collector.batches.flatMap((batch) => batch.events)
      }
    },
    close: () => {
      collectors.delete(token)
    }
  }
}
