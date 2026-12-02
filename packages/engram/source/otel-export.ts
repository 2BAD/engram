import { contentHash } from '~/hash.ts'
import { expandSpans } from '~/model.ts'
import type { ScoreRecord } from '~/store.ts'
import type { Span, Trial } from '~/trial.ts'

type AnyValue = { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean }
type KeyValue = { key: string; value: AnyValue }

const anyValue = (value: unknown): AnyValue => {
  if (typeof value === 'string') {
    return { stringValue: value }
  }
  if (typeof value === 'boolean') {
    return { boolValue: value }
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value }
  }
  return { stringValue: JSON.stringify(value) }
}

const attributes = (values: Record<string, unknown>): KeyValue[] =>
  Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({ key, value: anyValue(value) }))

const spanId = (id: string): string => contentHash(['span', id]).slice(0, 16)

const nanos = (ms: number): string => String(BigInt(Math.round(ms)) * 1_000_000n)

const modelAttributes = (span: Span): Record<string, unknown> => {
  const separator = span.name.indexOf(':')
  return {
    'gen_ai.operation.name': 'chat',
    ...(separator === -1
      ? { 'gen_ai.request.model': span.name }
      : {
          'gen_ai.provider.name': span.name.slice(0, separator),
          'gen_ai.request.model': span.name.slice(separator + 1)
        }),
    ...(span.usage === undefined
      ? {}
      : {
          'gen_ai.usage.input_tokens': span.usage.input + span.usage.cacheRead + span.usage.cacheWrite,
          'gen_ai.usage.output_tokens': span.usage.output,
          'gen_ai.usage.cache_read.input_tokens': span.usage.cacheRead,
          'gen_ai.usage.cache_creation.input_tokens': span.usage.cacheWrite
        }),
    'gen_ai.input.messages': span.input,
    'gen_ai.output.messages': span.output,
    ...(span.kind === 'user' ? { 'engram.simulated_user': true } : {})
  }
}

const spanAttributes = (span: Span): { name: string; values: Record<string, unknown> } => {
  switch (span.kind) {
    case 'model':
    case 'user':
      return { name: `chat ${span.name}`, values: modelAttributes(span) }
    case 'tool':
      return {
        name: `execute_tool ${span.name}`,
        values: {
          'gen_ai.operation.name': 'execute_tool',
          'gen_ai.tool.name': span.name,
          'gen_ai.tool.call.arguments': span.input,
          'gen_ai.tool.call.result': span.output
        }
      }
    case 'agent':
      return {
        name: span.name,
        values: {
          'gen_ai.operation.name': 'invoke_agent',
          'gen_ai.input.messages': span.input,
          'gen_ai.output.messages': span.output
        }
      }
    default:
      return {
        name: span.name,
        values: { 'engram.span.kind': span.kind, 'engram.input': span.input, 'engram.output': span.output }
      }
  }
}

const scoreEvent = (score: ScoreRecord['scores'][number], timeMs: number) => ({
  timeUnixNano: nanos(timeMs),
  name: 'engram.score',
  attributes: attributes({
    'engram.score.name': score.name,
    'engram.score.pass': score.pass,
    'engram.score.value': score.value,
    'engram.score.label': score.label,
    'engram.score.skipped': score.skipped,
    'engram.score.error': score.error,
    'engram.score.reasoning': score.reasoning
  })
})

export const trialRequest = (task: string, trial: Trial, record?: ScoreRecord): unknown => {
  const traceId = contentHash(['trace', trial.runId, trial.id]).slice(0, 32)
  const rootId = spanId(`${trial.id}/trial`)
  const spans = expandSpans(trial.trace)
  const ids = new Set(spans.map((span) => span.id))
  const startMs = Math.min(...spans.map((span) => span.startMs), Number.POSITIVE_INFINITY)
  const rootStart = Number.isFinite(startMs) ? startMs : 0
  const rootEnd = Math.max(rootStart + trial.latencyMs, ...spans.map((span) => span.endMs))
  const root = {
    traceId,
    spanId: rootId,
    name: `trial ${trial.caseId}`,
    kind: 1,
    startTimeUnixNano: nanos(rootStart),
    endTimeUnixNano: nanos(rootEnd),
    attributes: attributes({
      'engram.run.id': trial.runId,
      'engram.trial.id': trial.id,
      'engram.case.id': trial.caseId,
      'engram.variant': trial.variant,
      'engram.repeat': trial.repeat,
      'engram.status': trial.status,
      'engram.stop_reason': trial.stopReason,
      'engram.verdict': record?.verdict,
      'engram.cost_usd': trial.costUsd
    }),
    events: (record?.scores ?? []).map((score) => scoreEvent(score, rootEnd)),
    status: trial.status === 'ok' ? { code: 0 } : { code: 2, message: trial.status }
  }
  const children = spans.map((span) => {
    const { name, values } = spanAttributes(span)
    const parent = span.parentId !== undefined && ids.has(span.parentId) ? spanId(span.parentId) : rootId
    return {
      traceId,
      spanId: spanId(span.id),
      parentSpanId: parent,
      name,
      kind: 1,
      startTimeUnixNano: nanos(span.startMs),
      endTimeUnixNano: nanos(span.endMs),
      attributes: attributes({ ...values, ...span.attributes, 'engram.turn': span.turn }),
      ...(span.error === undefined ? {} : { status: { code: 2, message: span.error } })
    }
  })
  return {
    resourceSpans: [
      {
        resource: { attributes: attributes({ 'service.name': task }) },
        scopeSpans: [{ scope: { name: 'engram' }, spans: [root, ...children] }]
      }
    ]
  }
}
