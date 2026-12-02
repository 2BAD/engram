import protobuf from 'protobufjs'
import { z } from 'zod'
import type { SystemConfig } from '~/system-config.ts'
import type { Span, Usage } from '~/trial.ts'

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

export type OtlpEvent = {
  name: string
  traceId?: string
  spanId?: string
  timeMs: number
  attributes: Record<string, unknown>
  body: unknown
}

export type OtlpBatch = { spans: OtlpSpan[]; events: OtlpEvent[] }

const otlpProto = `
syntax = "proto3";
package otlp;
message AnyValue {
  oneof value {
    string string_value = 1;
    bool bool_value = 2;
    int64 int_value = 3;
    double double_value = 4;
    ArrayValue array_value = 5;
    KeyValueList kvlist_value = 6;
    bytes bytes_value = 7;
  }
}
message ArrayValue { repeated AnyValue values = 1; }
message KeyValueList { repeated KeyValue values = 1; }
message KeyValue { string key = 1; AnyValue value = 2; }
message Resource { repeated KeyValue attributes = 1; }
message Status { string message = 2; int32 code = 3; }
message InstrumentationScope { string name = 1; string version = 2; }
message Span {
  message Event { fixed64 time_unix_nano = 1; string name = 2; repeated KeyValue attributes = 3; }
  bytes trace_id = 1;
  bytes span_id = 2;
  bytes parent_span_id = 4;
  string name = 5;
  int32 kind = 6;
  fixed64 start_time_unix_nano = 7;
  fixed64 end_time_unix_nano = 8;
  repeated KeyValue attributes = 9;
  repeated Event events = 11;
  Status status = 15;
}
message ScopeSpans { InstrumentationScope scope = 1; repeated Span spans = 2; }
message ResourceSpans { Resource resource = 1; repeated ScopeSpans scope_spans = 2; }
message ExportTraceServiceRequest { repeated ResourceSpans resource_spans = 1; }
message LogRecord {
  fixed64 time_unix_nano = 1;
  AnyValue body = 5;
  repeated KeyValue attributes = 6;
  bytes trace_id = 9;
  bytes span_id = 10;
  string event_name = 12;
}
message ScopeLogs { repeated LogRecord log_records = 2; }
message ResourceLogs { Resource resource = 1; repeated ScopeLogs scope_logs = 2; }
message ExportLogsServiceRequest { repeated ResourceLogs resource_logs = 1; }
`

const protoRoot = protobuf.parse(otlpProto).root
const requestTypes = {
  traces: protoRoot.lookupType('otlp.ExportTraceServiceRequest'),
  logs: protoRoot.lookupType('otlp.ExportLogsServiceRequest')
}

type AnyValue = {
  stringValue?: string | undefined
  boolValue?: boolean | undefined
  intValue?: number | string | undefined
  doubleValue?: number | undefined
  bytesValue?: string | undefined
  arrayValue?: { values?: AnyValue[] | undefined } | undefined
  kvlistValue?: { values?: { key: string; value?: AnyValue | undefined }[] | undefined } | undefined
}

const anyValue: z.ZodType<AnyValue> = z.lazy(() =>
  z.object({
    stringValue: z.string().optional(),
    boolValue: z.boolean().optional(),
    intValue: z.union([z.number(), z.string()]).optional(),
    doubleValue: z.number().optional(),
    bytesValue: z.string().optional(),
    arrayValue: z.object({ values: z.array(anyValue).optional() }).optional(),
    kvlistValue: z
      .object({ values: z.array(z.object({ key: z.string(), value: anyValue.optional() })).optional() })
      .optional()
  })
)

const attributesSchema = z.array(z.object({ key: z.string(), value: anyValue.optional() })).optional()

const nanos = z.union([z.string(), z.number()])

const resourceSchema = z.object({ attributes: attributesSchema }).optional()

const tracesSchema = z.object({
  resourceSpans: z.array(
    z.object({
      resource: resourceSchema,
      scopeSpans: z.array(
        z.object({
          spans: z
            .array(
              z.object({
                traceId: z.string(),
                spanId: z.string(),
                parentSpanId: z.string().nullish(),
                name: z.string(),
                startTimeUnixNano: nanos.default(0),
                endTimeUnixNano: nanos.default(0),
                attributes: attributesSchema,
                status: z.object({ code: z.number().optional(), message: z.string().optional() }).optional()
              })
            )
            .optional()
        })
      )
    })
  )
})

const logsSchema = z.object({
  resourceLogs: z.array(
    z.object({
      resource: resourceSchema,
      scopeLogs: z.array(
        z.object({
          logRecords: z
            .array(
              z.object({
                timeUnixNano: nanos.optional(),
                body: anyValue.optional(),
                attributes: attributesSchema,
                traceId: z.string().optional(),
                spanId: z.string().optional(),
                eventName: z.string().optional()
              })
            )
            .optional()
        })
      )
    })
  )
})

const decodeValue = (value: AnyValue | undefined): unknown => {
  if (value === undefined) {
    return undefined
  }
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
  if (value.bytesValue !== undefined) {
    return value.bytesValue
  }
  if (value.arrayValue !== undefined) {
    return (value.arrayValue.values ?? []).map(decodeValue)
  }
  if (value.kvlistValue !== undefined) {
    return Object.fromEntries((value.kvlistValue.values ?? []).map((entry) => [entry.key, decodeValue(entry.value)]))
  }
  return undefined
}

const toRecord = (list: z.infer<typeof attributesSchema>): Record<string, unknown> =>
  Object.fromEntries((list ?? []).map((entry) => [entry.key, decodeValue(entry.value)]))

const toMs = (value: string | number): number =>
  typeof value === 'number' ? Math.floor(value / 1_000_000) : Number(BigInt(value) / 1_000_000n)

const optionalId = (id: string | null | undefined): string | undefined =>
  id === undefined || id === null || id === '' ? undefined : id

export const parseOtlpJson = (document: unknown): OtlpBatch => {
  const traces = tracesSchema.safeParse(document)
  if (traces.success) {
    const spans = traces.data.resourceSpans.flatMap((resourceSpans) => {
      const resource = toRecord(resourceSpans.resource?.attributes)
      return resourceSpans.scopeSpans.flatMap((scope) =>
        (scope.spans ?? []).map((span): OtlpSpan => {
          const parentSpanId = optionalId(span.parentSpanId)
          return {
            traceId: span.traceId,
            spanId: span.spanId,
            ...(parentSpanId === undefined ? {} : { parentSpanId }),
            name: span.name,
            startMs: toMs(span.startTimeUnixNano),
            endMs: toMs(span.endTimeUnixNano),
            attributes: toRecord(span.attributes),
            resource,
            ...(span.status?.code === 2 ? { error: span.status.message ?? 'error' } : {})
          }
        })
      )
    })
    return { spans, events: [] }
  }
  const logs = logsSchema.safeParse(document)
  if (logs.success) {
    const events = logs.data.resourceLogs.flatMap((resourceLogs) =>
      resourceLogs.scopeLogs.flatMap((scope) =>
        (scope.logRecords ?? []).map((record): OtlpEvent => {
          const attributes = toRecord(record.attributes)
          const traceId = optionalId(record.traceId)
          const spanId = optionalId(record.spanId)
          return {
            name: record.eventName || String(attributes['event.name'] ?? ''),
            ...(traceId === undefined ? {} : { traceId }),
            ...(spanId === undefined ? {} : { spanId }),
            timeMs: record.timeUnixNano === undefined ? 0 : toMs(record.timeUnixNano),
            attributes,
            body: decodeValue(record.body)
          }
        })
      )
    )
    return { spans: [], events }
  }
  throw new Error(`not an OTLP traces or logs request: ${z.prettifyError(traces.error)}`)
}

const convertIds = (value: unknown, from: BufferEncoding, to: BufferEncoding): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => convertIds(item, from, to))
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        ['traceId', 'spanId', 'parentSpanId'].includes(key) && typeof item === 'string'
          ? Buffer.from(item, from).toString(to)
          : convertIds(item, from, to)
      ])
    )
  }
  return value
}

export const encodeOtlpTraces = (request: unknown): Uint8Array => {
  const type = requestTypes.traces
  return type.encode(type.fromObject(convertIds(request, 'hex', 'base64') as Record<string, unknown>)).finish()
}

export const decodeOtlp = (body: Uint8Array, contentType: string, signal: 'traces' | 'logs'): OtlpBatch => {
  if (contentType.includes('json')) {
    return parseOtlpJson(JSON.parse(Buffer.from(body).toString('utf8')))
  }
  const type = requestTypes[signal]
  return parseOtlpJson(convertIds(type.toObject(type.decode(body), { longs: String, bytes: String }), 'base64', 'hex'))
}

const modelOperations = new Set(['chat', 'generate_content', 'text_completion'])

const operation = (span: OtlpSpan): string | undefined => {
  const value = span.attributes['gen_ai.operation.name']
  return typeof value === 'string' ? value : undefined
}

const isModel = (span: OtlpSpan): boolean => modelOperations.has(operation(span) ?? '')

const parseJson = (value: unknown): unknown => {
  if (typeof value !== 'string') {
    return value
  }
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

type Part = Record<string, unknown>
type Message = { role: string; parts: Part[]; finish_reason?: string }

const textPart = (content: unknown): Part[] =>
  typeof content === 'string' && content !== '' ? [{ type: 'text', content }] : []

const toolCallParts = (calls: unknown): Part[] =>
  (Array.isArray(calls) ? calls : []).map(
    (call: { id?: unknown; function?: { name?: unknown; arguments?: unknown } }) => ({
      type: 'tool_call',
      id: call.id,
      name: call.function?.name,
      ...(call.function?.arguments === undefined ? {} : { arguments: parseJson(call.function.arguments) })
    })
  )

const eventMessage = (event: OtlpEvent): Message | undefined => {
  const body = (event.body ?? {}) as Record<string, unknown>
  switch (event.name) {
    case 'gen_ai.user.message':
      return { role: 'user', parts: textPart(body['content']) }
    case 'gen_ai.assistant.message':
      return { role: 'assistant', parts: [...textPart(body['content']), ...toolCallParts(body['tool_calls'])] }
    case 'gen_ai.tool.message':
      return {
        role: 'tool',
        parts:
          body['content'] === undefined
            ? []
            : [{ type: 'tool_call_response', id: body['id'], response: parseJson(body['content']) }]
      }
    default:
      return undefined
  }
}

const choiceMessage = (event: OtlpEvent): Message => {
  const body = (event.body ?? {}) as {
    finish_reason?: string
    message?: { role?: string; content?: unknown; tool_calls?: unknown }
  }
  return {
    role: body.message?.role ?? 'assistant',
    parts: [...textPart(body.message?.content), ...toolCallParts(body.message?.tool_calls)],
    ...(body.finish_reason === undefined ? {} : { finish_reason: body.finish_reason })
  }
}

const hasContent = (messages: Message[]): boolean => messages.some((message) => message.parts.length > 0)

const eventAttributes = (events: OtlpEvent[]): Record<string, unknown> => {
  const system = events
    .filter((event) => event.name === 'gen_ai.system.message')
    .flatMap((event) => textPart((event.body as { content?: unknown } | undefined)?.content))
  const input = events.map(eventMessage).filter((message) => message !== undefined)
  const output = events.filter((event) => event.name === 'gen_ai.choice').map(choiceMessage)
  return {
    ...(system.length === 0 ? {} : { 'gen_ai.system_instructions': system }),
    ...(hasContent(input) ? { 'gen_ai.input.messages': input } : {}),
    ...(hasContent(output) ? { 'gen_ai.output.messages': output } : {})
  }
}

const attachEvents = (spans: OtlpSpan[], events: OtlpEvent[]): OtlpSpan[] => {
  const bySpan = new Map<string, OtlpEvent[]>()
  for (const event of events) {
    if (event.spanId !== undefined && event.name.startsWith('gen_ai.')) {
      bySpan.set(event.spanId, [...(bySpan.get(event.spanId) ?? []), event])
    }
  }
  return spans.map((span) => {
    const attached = bySpan.get(span.spanId)
    return attached === undefined ? span : { ...span, attributes: { ...eventAttributes(attached), ...span.attributes } }
  })
}

const mergeDuplicateCalls = (spans: OtlpSpan[]): OtlpSpan[] => {
  const groups = new Map<string, OtlpSpan[]>()
  for (const span of spans) {
    const responseId = span.attributes['gen_ai.response.id']
    if (isModel(span) && typeof responseId === 'string') {
      const key = `${span.traceId}/${responseId}`
      groups.set(key, [...(groups.get(key) ?? []), span])
    }
  }
  const replaced = new Map<string, OtlpSpan>()
  for (const group of groups.values()) {
    if (group.length < 2) {
      continue
    }
    const kept = group.find((span) => span.attributes['gen_ai.input.messages'] !== undefined) ?? (group[0] as OtlpSpan)
    const merged = {
      ...kept,
      attributes: Object.assign({}, ...group.map((span) => span.attributes), kept.attributes) as Record<string, unknown>
    }
    for (const span of group) {
      replaced.set(span.spanId, merged)
    }
  }
  return spans.flatMap((span) => {
    const merged = replaced.get(span.spanId)
    if (merged !== undefined && merged.spanId !== span.spanId) {
      return []
    }
    const parent = span.parentSpanId === undefined ? undefined : replaced.get(span.parentSpanId)
    const current = merged ?? span
    return [parent === undefined ? current : { ...current, parentSpanId: parent.spanId }]
  })
}

const count = (value: unknown): number => (typeof value === 'number' ? value : 0)

const usageOf = (attributes: Record<string, unknown>): Usage | undefined => {
  const total = attributes['gen_ai.usage.input_tokens']
  const output = attributes['gen_ai.usage.output_tokens']
  if (typeof total !== 'number' && typeof output !== 'number') {
    return undefined
  }
  const cacheRead = count(attributes['gen_ai.usage.cache_read.input_tokens'])
  const cacheWrite = count(
    attributes['gen_ai.usage.cache_creation.input_tokens'] ?? attributes['gen_ai.usage.cache_write.input_tokens']
  )
  return { input: Math.max(0, count(total) - cacheRead - cacheWrite), output: count(output), cacheRead, cacheWrite }
}

const modelName = (attributes: Record<string, unknown>): string => {
  const model = String(attributes['gen_ai.request.model'] ?? attributes['gen_ai.response.model'] ?? 'unknown')
  const provider = attributes['gen_ai.provider.name'] ?? attributes['gen_ai.system']
  return typeof provider === 'string' ? `${provider}:${model}` : model
}

const mappedAttributes = new Set([
  'gen_ai.operation.name',
  'gen_ai.input.messages',
  'gen_ai.output.messages',
  'gen_ai.tool.name',
  'gen_ai.tool.call.arguments',
  'gen_ai.tool.call.result',
  'gen_ai.provider.name',
  'gen_ai.system',
  'gen_ai.request.model'
])

const jsonAttributes = new Set(['gen_ai.system_instructions', 'gen_ai.tool.definitions'])

const extraAttributes = (attributes: Record<string, unknown>): Record<string, unknown> | undefined => {
  const kept = Object.entries(attributes)
    .filter(
      ([key]) =>
        (key.startsWith('gen_ai.') || key.startsWith('mcp.')) &&
        !mappedAttributes.has(key) &&
        !key.startsWith('gen_ai.usage.')
    )
    .map(([key, value]) => [key, jsonAttributes.has(key) ? parseJson(value) : value])
  return kept.length === 0 ? undefined : Object.fromEntries(kept)
}

const toSpan = (span: OtlpSpan): Span => {
  const { attributes } = span
  const extra = extraAttributes(attributes)
  const base = {
    id: span.spanId,
    ...(span.parentSpanId === undefined ? {} : { parentId: span.parentSpanId }),
    startMs: span.startMs,
    endMs: span.endMs,
    ...(span.error === undefined ? {} : { error: span.error }),
    ...(extra === undefined ? {} : { attributes: extra })
  }
  const kind = operation(span)
  const messages = {
    input: parseJson(attributes['gen_ai.input.messages']),
    output: parseJson(attributes['gen_ai.output.messages'])
  }
  if (isModel(span)) {
    const usage = usageOf(attributes)
    return {
      ...base,
      kind: 'model',
      name: modelName(attributes),
      ...messages,
      ...(usage === undefined ? {} : { usage })
    }
  }
  if (kind === 'execute_tool') {
    return {
      ...base,
      kind: 'tool',
      name: String(attributes['gen_ai.tool.name'] ?? span.name),
      input: parseJson(attributes['gen_ai.tool.call.arguments']),
      output: parseJson(attributes['gen_ai.tool.call.result'])
    }
  }
  if (kind === 'invoke_agent') {
    return { ...base, kind: 'agent', name: span.name, ...messages }
  }
  return { ...base, kind: 'component', name: span.name }
}

export const genAiSpans = ({ spans, events }: OtlpBatch): Span[] => {
  const merged = mergeDuplicateCalls(attachEvents(spans, events))
  const parents = new Map(merged.map((span) => [span.spanId, span.parentSpanId]))
  const depth = (span: OtlpSpan): number => {
    let levels = 0
    for (let parent = span.parentSpanId; parent !== undefined; parent = parents.get(parent)) {
      levels++
    }
    return levels
  }
  return merged.toSorted((left, right) => left.startMs - right.startMs || depth(left) - depth(right)).map(toSpan)
}

const mostFrequent = (values: string[]): string | undefined => {
  const counts = new Map<string, number>()
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return [...counts.entries()].toSorted((left, right) => right[1] - left[1])[0]?.[0]
}

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const requestParams = (span: Span): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(span.attributes ?? {})
      .filter(([key]) => key.startsWith('gen_ai.request.'))
      .map(([key, value]) => [key.slice('gen_ai.request.'.length), value])
  )

export const observedConfig = (spans: Span[]): Pick<SystemConfig, 'models' | 'prompts' | 'tools'> => {
  const calls = spans.filter((span) => span.kind === 'model')
  const models = [...new Set(calls.map((span) => span.name))].toSorted().map((id) => {
    const params = mostFrequent(
      calls.filter((span) => span.name === id).map((span) => JSON.stringify(requestParams(span)))
    )
    return params === undefined || params === '{}'
      ? { id }
      : { id, params: JSON.parse(params) as Record<string, unknown> }
  })
  const instructions = mostFrequent(
    calls.flatMap((span) => {
      const text = listOf(span.attributes?.['gen_ai.system_instructions'])
        .map((part) => (part as { content?: unknown }).content)
        .filter((content) => typeof content === 'string')
        .join('\n')
      return text === '' ? [] : [text]
    })
  )
  const tools = new Map<string, unknown>()
  for (const span of spans) {
    for (const definition of listOf(span.attributes?.['gen_ai.tool.definitions'])) {
      const name = (definition as { name?: unknown }).name
      if (typeof name === 'string' && !tools.has(name)) {
        tools.set(name, definition)
      }
    }
    if (span.kind === 'tool' && !tools.has(span.name)) {
      tools.set(span.name, {})
    }
  }
  return {
    models,
    prompts: instructions === undefined ? {} : { system: instructions },
    tools: [...tools.entries()]
      .toSorted(([left], [right]) => (left < right ? -1 : 1))
      .map(([name, definition]) => ({ name, definition }))
  }
}
