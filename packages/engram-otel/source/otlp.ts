import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { z } from 'zod'

export type OtlpSpan = {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  startMs: number
  endMs: number
  attributes: Record<string, unknown>
  resource: Record<string, unknown>
  error?: string
}

type AnyValue = {
  stringValue?: string | undefined
  boolValue?: boolean | undefined
  intValue?: number | string | undefined
  doubleValue?: number | undefined
  arrayValue?: { values?: AnyValue[] | undefined } | undefined
  kvlistValue?: { values?: { key: string; value: AnyValue }[] | undefined } | undefined
}

const anyValue: z.ZodType<AnyValue> = z.lazy(() =>
  z.object({
    stringValue: z.string().optional(),
    boolValue: z.boolean().optional(),
    intValue: z.union([z.number(), z.string()]).optional(),
    doubleValue: z.number().optional(),
    arrayValue: z.object({ values: z.array(anyValue).optional() }).optional(),
    kvlistValue: z.object({ values: z.array(z.object({ key: z.string(), value: anyValue })).optional() }).optional()
  })
)

const attributes = z.array(z.object({ key: z.string(), value: anyValue })).optional()

const nanos = z.union([z.string(), z.number()])

const requestSchema = z.object({
  resourceSpans: z.array(
    z.object({
      resource: z.object({ attributes }).optional(),
      scopeSpans: z.array(
        z.object({
          spans: z.array(
            z.object({
              traceId: z.string(),
              spanId: z.string(),
              parentSpanId: z.string().nullish(),
              name: z.string(),
              startTimeUnixNano: nanos,
              endTimeUnixNano: nanos,
              attributes,
              status: z.object({ code: z.number().optional(), message: z.string().optional() }).optional()
            })
          )
        })
      )
    })
  )
})

const decode = (value: AnyValue): unknown => {
  if (value.stringValue !== undefined) {
    return value.stringValue
  }
  if (value.boolValue !== undefined) {
    return value.boolValue
  }
  if (value.intValue !== undefined) {
    return Number(value.intValue)
  }
  if (value.doubleValue !== undefined) {
    return value.doubleValue
  }
  if (value.arrayValue !== undefined) {
    return (value.arrayValue.values ?? []).map(decode)
  }
  if (value.kvlistValue !== undefined) {
    return Object.fromEntries((value.kvlistValue.values ?? []).map((entry) => [entry.key, decode(entry.value)]))
  }
  return undefined
}

const toRecord = (list: z.infer<typeof attributes>): Record<string, unknown> =>
  Object.fromEntries((list ?? []).map((entry) => [entry.key, decode(entry.value)]))

const toMs = (value: string | number): number =>
  typeof value === 'number' ? Math.floor(value / 1_000_000) : Number(BigInt(value) / 1_000_000n)

const documents = (text: string, file: string): unknown[] => {
  try {
    return [JSON.parse(text)]
  } catch {
    return text.split('\n').flatMap((line, index) => {
      if (line.trim() === '') {
        return []
      }
      try {
        return [JSON.parse(line)]
      } catch (error) {
        throw new Error(`${file}:${index + 1}: invalid JSON (${(error as Error).message})`)
      }
    })
  }
}

const traceFiles = (path: string): string[] =>
  statSync(path).isDirectory()
    ? readdirSync(path)
        .filter((file) => extname(file) === '.json' || extname(file) === '.jsonl')
        .toSorted()
        .map((file) => join(path, file))
    : [path]

export const readSpans = (paths: string[]): OtlpSpan[] =>
  paths.flatMap(traceFiles).flatMap((file) =>
    documents(readFileSync(file, 'utf8'), file).flatMap((document, index) => {
      const parsed = requestSchema.safeParse(document)
      if (!parsed.success) {
        throw new Error(`${file}: request ${index + 1} is not OTLP JSON: ${z.prettifyError(parsed.error)}`)
      }
      return parsed.data.resourceSpans.flatMap((resourceSpans) => {
        const resource = toRecord(resourceSpans.resource?.attributes)
        return resourceSpans.scopeSpans.flatMap((scope) =>
          scope.spans.map((span): OtlpSpan => ({
            traceId: span.traceId,
            spanId: span.spanId,
            ...(span.parentSpanId === undefined || span.parentSpanId === null || span.parentSpanId === ''
              ? {}
              : { parentSpanId: span.parentSpanId }),
            name: span.name,
            startMs: toMs(span.startTimeUnixNano),
            endMs: toMs(span.endTimeUnixNano),
            attributes: toRecord(span.attributes),
            resource,
            ...(span.status?.code === 2 ? { error: span.status.message ?? 'error' } : {})
          }))
        )
      })
    })
  )
