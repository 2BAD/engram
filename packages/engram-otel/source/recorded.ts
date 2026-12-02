import {
  contentHash,
  genAiSpans,
  type OtlpBatch,
  type OtlpEvent,
  type OtlpSpan,
  observedConfig,
  type Span,
  type SystemConfig
} from '@2bad/engram'

export type RecordedTurn = { user: string; reply: string; spans: Span[]; error?: string }

export type RecordedTrial = { id: string; key: string; turns: RecordedTurn[] }

export type Recorded = { trials: RecordedTrial[]; skipped: Record<string, number>; config: SystemConfig }

type Message = { role?: string; parts?: { type?: string; content?: unknown }[] }

const textOf = (message: Message | undefined): string =>
  (message?.parts ?? [])
    .filter((part) => part.type === 'text' && typeof part.content === 'string')
    .map((part) => part.content)
    .join('')

const messageList = (value: unknown): Message[] => (Array.isArray(value) ? (value as Message[]) : [])

const isCall = (span: Span): boolean => span.kind === 'model' || span.kind === 'agent'

const toTurn = (batch: OtlpBatch): RecordedTurn | undefined => {
  const spans = genAiSpans(batch)
  const byId = new Map(spans.map((span) => [span.id, span]))
  const hasCallAncestor = (span: Span): boolean => {
    for (let parent = span.parentId === undefined ? undefined : byId.get(span.parentId); parent !== undefined;) {
      if (isCall(parent)) {
        return true
      }
      parent = parent.parentId === undefined ? undefined : byId.get(parent.parentId)
    }
    return false
  }
  const calls = spans.filter((span) => isCall(span) && !hasCallAncestor(span))
  const first = calls.toSorted((left, right) => left.startMs - right.startMs)[0]
  const last = calls.toSorted((left, right) => left.endMs - right.endMs).at(-1)
  if (first === undefined || last === undefined) {
    return undefined
  }
  const user = messageList(first.input).findLast((message) => message.role === 'user')
  const error = spans.find((span) => span.parentId === undefined && span.error !== undefined)?.error ?? last.error
  return {
    user: textOf(user),
    reply: textOf(messageList(last.output).at(-1)),
    spans,
    ...(error === undefined ? {} : { error })
  }
}

const systemConfig = (batch: OtlpBatch): SystemConfig => {
  const resource = batch.spans[0]?.resource ?? {}
  const version = resource['service.version']
  return {
    runtime: {
      name: String(resource['service.name'] ?? 'unknown'),
      ...(typeof version === 'string' ? { version } : {})
    },
    ...observedConfig(genAiSpans(batch)),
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

export const recordTraces = (batch: OtlpBatch): Recorded => {
  const traces = new Map<string, OtlpSpan[]>()
  for (const span of batch.spans) {
    traces.set(span.traceId, [...(traces.get(span.traceId) ?? []), span])
  }
  const events = new Map<string, OtlpEvent[]>()
  for (const event of batch.events) {
    if (event.traceId !== undefined) {
      events.set(event.traceId, [...(events.get(event.traceId) ?? []), event])
    }
  }
  const skipped: Record<string, number> = {}
  const skip = (reason: string, amount = 1): void => {
    skipped[reason] = (skipped[reason] ?? 0) + amount
  }
  const groups = new Map<string, { key: string; turns: (RecordedTurn | undefined)[]; startMs: number[] }>()
  for (const [traceId, traceSpans] of traces) {
    const ids = new Set(traceSpans.map((span) => span.spanId))
    const complete = traceSpans.every((span) => span.parentSpanId === undefined || ids.has(span.parentSpanId))
    const turn = complete ? toTurn({ spans: traceSpans, events: events.get(traceId) ?? [] }) : undefined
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
  return { trials, skipped, config: systemConfig(batch) }
}
