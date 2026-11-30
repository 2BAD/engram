import { contentHash, type Span, type SystemConfig, type Usage } from '@2bad/engram'
import type { OtlpSpan } from '~/otlp.ts'

export type RecordedTurn = { user: string; reply: string; spans: Span[]; error?: string }

export type RecordedTrial = { id: string; key: string; turns: RecordedTurn[] }

export type Recorded = { trials: RecordedTrial[]; skipped: Record<string, number>; config: SystemConfig }

type Message = { role?: string; parts?: { type?: string; content?: unknown }[] }

const modelOperations = new Set(['chat', 'generate_content', 'text_completion'])

const operation = (span: OtlpSpan): string | undefined => {
  const value = span.attributes['gen_ai.operation.name']
  return typeof value === 'string' ? value : undefined
}

const isGenAi = (span: OtlpSpan): boolean => {
  const name = operation(span)
  return name !== undefined && (name === 'invoke_agent' || modelOperations.has(name))
}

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

const count = (value: unknown): number => (typeof value === 'number' ? value : 0)

const usageOf = (attributes: Record<string, unknown>): Usage | undefined => {
  const total = attributes['gen_ai.usage.input_tokens']
  const output = attributes['gen_ai.usage.output_tokens']
  if (typeof total !== 'number' && typeof output !== 'number') {
    return undefined
  }
  const cacheRead = count(attributes['gen_ai.usage.cache_read.input_tokens'])
  const cacheWrite = count(attributes['gen_ai.usage.cache_creation.input_tokens'])
  return { input: Math.max(0, count(total) - cacheRead - cacheWrite), output: count(output), cacheRead, cacheWrite }
}

const modelName = (attributes: Record<string, unknown>): string => {
  const model = String(attributes['gen_ai.request.model'] ?? attributes['gen_ai.response.model'] ?? 'unknown')
  const provider = attributes['gen_ai.provider.name'] ?? attributes['gen_ai.system']
  return typeof provider === 'string' ? `${provider}:${model}` : model
}

const toSpan = (span: OtlpSpan): Span => {
  const { attributes } = span
  const base = {
    id: span.spanId,
    ...(span.parentSpanId === undefined ? {} : { parentId: span.parentSpanId }),
    startMs: span.startMs,
    endMs: span.endMs,
    ...(span.error === undefined ? {} : { error: span.error })
  }
  const kind = operation(span)
  const messages = {
    input: parseJson(attributes['gen_ai.input.messages']),
    output: parseJson(attributes['gen_ai.output.messages'])
  }
  if (kind !== undefined && modelOperations.has(kind)) {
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

const textOf = (message: Message | undefined): string =>
  (message?.parts ?? [])
    .filter((part) => part.type === 'text' && typeof part.content === 'string')
    .map((part) => part.content)
    .join('')

const messageList = (value: unknown): Message[] => {
  const parsed = parseJson(value)
  return Array.isArray(parsed) ? (parsed as Message[]) : []
}

const toTurn = (spans: OtlpSpan[]): RecordedTurn | undefined => {
  const byId = new Map(spans.map((span) => [span.spanId, span]))
  const hasGenAiAncestor = (span: OtlpSpan): boolean => {
    let parent = span.parentSpanId === undefined ? undefined : byId.get(span.parentSpanId)
    while (parent !== undefined) {
      if (isGenAi(parent)) {
        return true
      }
      parent = parent.parentSpanId === undefined ? undefined : byId.get(parent.parentSpanId)
    }
    return false
  }
  const calls = spans.filter((span) => isGenAi(span) && !hasGenAiAncestor(span))
  const first = calls.toSorted((left, right) => left.startMs - right.startMs)[0]
  const last = calls.toSorted((left, right) => left.endMs - right.endMs).at(-1)
  if (first === undefined || last === undefined) {
    return undefined
  }
  const user = messageList(first.attributes['gen_ai.input.messages']).findLast((message) => message.role === 'user')
  const error = spans.find((span) => span.parentSpanId === undefined && span.error !== undefined)?.error ?? last.error
  return {
    user: textOf(user),
    reply: textOf(messageList(last.attributes['gen_ai.output.messages']).at(-1)),
    spans: spans.toSorted((left, right) => left.startMs - right.startMs).map(toSpan),
    ...(error === undefined ? {} : { error })
  }
}

const mostFrequent = (values: string[]): string | undefined => {
  const counts = new Map<string, number>()
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return [...counts.entries()].toSorted((left, right) => right[1] - left[1])[0]?.[0]
}

const systemConfig = (spans: OtlpSpan[]): SystemConfig => {
  const resource = spans[0]?.resource ?? {}
  const models = [
    ...new Set(
      spans.filter((span) => modelOperations.has(operation(span) ?? '')).map((span) => modelName(span.attributes))
    )
  ]
  const instructions = mostFrequent(
    spans.flatMap((span) => {
      const text = messageList(span.attributes['gen_ai.system_instructions'])
        .map((part) => (part as { content?: unknown }).content)
        .filter((content) => typeof content === 'string')
        .join('\n')
      return text === '' ? [] : [text]
    })
  )
  const tools = new Map<string, unknown>()
  for (const span of spans) {
    for (const definition of messageList(span.attributes['gen_ai.tool.definitions'])) {
      const name = (definition as { name?: unknown }).name
      if (typeof name === 'string' && !tools.has(name)) {
        tools.set(name, definition)
      }
    }
    if (operation(span) === 'execute_tool') {
      const name = String(span.attributes['gen_ai.tool.name'] ?? span.name)
      if (!tools.has(name)) {
        tools.set(name, {})
      }
    }
  }
  const version = resource['service.version']
  return {
    runtime: {
      name: String(resource['service.name'] ?? 'unknown'),
      ...(typeof version === 'string' ? { version } : {})
    },
    models: models.toSorted().map((id) => ({ role: 'agent', id })),
    prompts: instructions === undefined ? {} : { system: instructions },
    tools: [...tools.entries()]
      .toSorted(([left], [right]) => (left < right ? -1 : 1))
      .map(([name, definition]) => ({ name, source: 'local' as const, definition })),
    components: [],
    limits: {}
  }
}

const conversationOf = (spans: OtlpSpan[]): string | undefined => {
  for (const span of spans) {
    const id = span.attributes['gen_ai.conversation.id']
    if (typeof id === 'string' && id !== '') {
      return id
    }
  }
  return undefined
}

export const recordTraces = (spans: OtlpSpan[]): Recorded => {
  const traces = new Map<string, OtlpSpan[]>()
  for (const span of spans) {
    traces.set(span.traceId, [...(traces.get(span.traceId) ?? []), span])
  }
  const skipped: Record<string, number> = {}
  const skip = (reason: string, amount = 1): void => {
    skipped[reason] = (skipped[reason] ?? 0) + amount
  }
  const groups = new Map<string, { key: string; turns: (RecordedTurn | undefined)[]; startMs: number[] }>()
  for (const [traceId, traceSpans] of traces) {
    const ids = new Set(traceSpans.map((span) => span.spanId))
    const complete = traceSpans.every((span) => span.parentSpanId === undefined || ids.has(span.parentSpanId))
    const turn = complete ? toTurn(traceSpans) : undefined
    if (!complete) {
      skip('incomplete traces')
    } else if (turn === undefined) {
      skip('traces without a GenAI call')
      continue
    }
    const conversation = conversationOf(traceSpans)
    const key = conversation ?? traceId
    const group = groups.get(key) ?? { key, turns: [], startMs: [] }
    group.turns.push(turn)
    group.startMs.push(Math.min(...traceSpans.map((span) => span.startMs)))
    groups.set(key, group)
  }
  const trials: RecordedTrial[] = []
  for (const group of groups.values()) {
    if (group.turns.some((turn) => turn === undefined)) {
      if (group.turns.length > 1) {
        skip('conversations with an incomplete trace')
      }
      continue
    }
    const order = group.startMs.map((startMs, index) => ({ startMs, index })).toSorted((a, b) => a.startMs - b.startMs)
    const isTrace = group.turns.length === 1 && traces.has(group.key)
    trials.push({
      id: isTrace ? group.key : `conversation-${contentHash(group.key).slice(0, 16)}`,
      key: group.key,
      turns: order.map(({ index }) => group.turns[index] as RecordedTurn)
    })
  }
  return { trials, skipped, config: systemConfig(spans) }
}
