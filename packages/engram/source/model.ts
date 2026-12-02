import { randomUUID } from 'node:crypto'
import { APICallError, type LanguageModelMiddleware, type LanguageModelUsage, RetryError } from 'ai'
import type { Span, Usage } from '~/trial.ts'

type ProviderUsage = {
  inputTokens: {
    total?: number | undefined
    noCache?: number | undefined
    cacheRead?: number | undefined
    cacheWrite?: number | undefined
  }
  outputTokens: { total?: number | undefined }
}

export const normalizeUsage = (usage: ProviderUsage): Usage => {
  const cacheRead = usage.inputTokens.cacheRead ?? 0
  const cacheWrite = usage.inputTokens.cacheWrite ?? 0
  return {
    input: usage.inputTokens.noCache ?? Math.max(0, (usage.inputTokens.total ?? 0) - cacheRead - cacheWrite),
    output: usage.outputTokens.total ?? 0,
    cacheRead,
    cacheWrite
  }
}

export const isInfraError = (error: unknown): boolean => {
  if (RetryError.isInstance(error)) {
    return isInfraError(error.lastError)
  }
  return APICallError.isInstance(error) && error.isRetryable
}

type Part = Record<string, unknown>
type Message = { role: string; parts: Part[]; finish_reason?: string }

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

const unwrapFile = (data: unknown): unknown => {
  if (data === null || typeof data !== 'object' || data instanceof Uint8Array || data instanceof URL) {
    return data
  }
  const wrapped = data as { type?: string; data?: unknown; url?: unknown; text?: unknown }
  return wrapped.type === 'url' ? wrapped.url : wrapped.type === 'text' ? wrapped.text : wrapped.data
}

const filePart = (data: unknown, mediaType: unknown): Part => {
  const raw = unwrapFile(data)
  if (raw instanceof URL || (typeof raw === 'string' && /^https?:\/\//.test(raw))) {
    return { type: 'uri', mime_type: mediaType, uri: String(raw) }
  }
  return {
    type: 'blob',
    mime_type: mediaType,
    content: raw instanceof Uint8Array ? Buffer.from(raw).toString('base64') : String(raw)
  }
}

const toolResponse = (output: unknown): unknown => {
  const typed = output as { type?: string; value?: unknown } | undefined
  return typed !== undefined &&
    typed !== null &&
    ['text', 'json', 'error-text', 'error-json'].includes(typed.type ?? '')
    ? typed.value
    : output
}

const toPart = (part: Record<string, unknown>): Part => {
  switch (part['type']) {
    case 'text':
      return { type: 'text', content: part['text'] }
    case 'reasoning':
      return { type: 'reasoning', content: part['text'] }
    case 'tool-call':
      return { type: 'tool_call', id: part['toolCallId'], name: part['toolName'], arguments: parseJson(part['input']) }
    case 'tool-result':
      return {
        type: 'tool_call_response',
        id: part['toolCallId'],
        response: toolResponse(part['output'] ?? part['result'])
      }
    case 'file':
      return filePart(part['data'], part['mediaType'])
    default:
      return { type: String(part['type']) }
  }
}

const hasContent = (part: Part): boolean => part['type'] !== 'reasoning' || (part['content'] ?? '') !== ''

const finishReasons: Record<string, string> = {
  stop: 'stop',
  length: 'length',
  'content-filter': 'content_filter',
  'tool-calls': 'tool_call',
  error: 'error'
}

type Prompt = { role: string; content: string | Record<string, unknown>[] }[]

const promptMessages = (prompt: Prompt): { system: Part[]; messages: Message[] } => ({
  system: prompt
    .filter((message) => message.role === 'system')
    .map((message) => ({ type: 'text', content: message.content })),
  messages: prompt
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role,
      parts:
        typeof message.content === 'string'
          ? [{ type: 'text', content: message.content }]
          : message.content.map(toPart).filter(hasContent)
    }))
})

const outputMessages = (content: Record<string, unknown>[], finishReason: string | undefined): Message[] => [
  {
    role: 'assistant',
    parts: content
      .filter((part) => part['type'] !== 'source')
      .map(toPart)
      .filter(hasContent),
    ...(finishReason === undefined ? {} : { finish_reason: finishReasons[finishReason] ?? 'stop' })
  }
]

const streamedContent = (parts: Record<string, unknown>[]): Record<string, unknown>[] => {
  const content: Record<string, unknown>[] = []
  const open = new Map<string, Record<string, unknown>>()
  for (const part of parts) {
    const delta = /^(text|reasoning)-delta$/.exec(String(part['type']))
    if (delta !== null) {
      const key = `${delta[1]}:${String(part['id'])}`
      let entry = open.get(key)
      if (entry === undefined) {
        entry = { type: delta[1], text: '' }
        open.set(key, entry)
        content.push(entry)
      }
      entry['text'] = `${String(entry['text'])}${String(part['delta'])}`
    } else if (['tool-call', 'tool-result', 'file'].includes(String(part['type']))) {
      content.push(part)
    }
  }
  return content
}

const requestAttributes = (params: Record<string, unknown>, system: Part[]): Record<string, unknown> => {
  const tools = (params['tools'] as Record<string, unknown>[] | undefined)?.map((tool) =>
    tool['type'] === 'function'
      ? { type: 'function', name: tool['name'], description: tool['description'], inputSchema: tool['inputSchema'] }
      : { type: tool['type'], name: tool['name'], id: tool['id'] }
  )
  const settings = {
    'gen_ai.request.max_tokens': params['maxOutputTokens'],
    'gen_ai.request.temperature': params['temperature'],
    'gen_ai.request.top_p': params['topP'],
    'gen_ai.request.top_k': params['topK'],
    'gen_ai.request.stop_sequences': params['stopSequences'],
    'gen_ai.request.presence_penalty': params['presencePenalty'],
    'gen_ai.request.frequency_penalty': params['frequencyPenalty'],
    'gen_ai.request.seed': params['seed'],
    'gen_ai.system_instructions': system.length === 0 ? undefined : system,
    'gen_ai.tool.definitions': tools === undefined || tools.length === 0 ? undefined : tools
  }
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined))
}

export type Recorder = {
  middlewareFor: (id: string) => LanguageModelMiddleware
  retries: () => number
}

export const createRecorder = (record: (span: Span) => void, kind: 'model' | 'user' = 'model'): Recorder => {
  let retries = 0

  const request = (params: { prompt: unknown }): Pick<Span, 'input' | 'attributes'> => {
    const { system, messages } = promptMessages(params.prompt as Prompt)
    const attributes = requestAttributes(params as Record<string, unknown>, system)
    return { input: messages, ...(Object.keys(attributes).length === 0 ? {} : { attributes }) }
  }

  const emit = (modelId: string, startMs: number, fields: Partial<Span>): void => {
    record({ id: randomUUID(), kind, name: modelId, startMs, endMs: Date.now(), ...fields })
  }

  const failed = (modelId: string, startMs: number, sent: Partial<Span>, error: unknown): never => {
    if (isInfraError(error)) {
      retries++
    }
    emit(modelId, startMs, { ...sent, error: (error as Error).message })
    throw error
  }

  const middlewareFor = (id: string): LanguageModelMiddleware => ({
    specificationVersion: 'v4',
    wrapGenerate: async ({ doGenerate, params }) => {
      const startMs = Date.now()
      const sent = request(params)
      try {
        const result = await doGenerate()
        emit(id, startMs, {
          ...sent,
          output: outputMessages(result.content as Record<string, unknown>[], result.finishReason.unified),
          usage: normalizeUsage(result.usage)
        })
        return result
      } catch (error) {
        return failed(id, startMs, sent, error)
      }
    },
    wrapStream: async ({ doStream, params }) => {
      const startMs = Date.now()
      const sent = request(params)
      let streamed: Awaited<ReturnType<typeof doStream>>
      try {
        streamed = await doStream()
      } catch (error) {
        return failed(id, startMs, sent, error)
      }
      const parts: Record<string, unknown>[] = []
      let usage: Usage | undefined
      let finishReason: string | undefined
      const recorded = streamed.stream.pipeThrough(
        new TransformStream({
          transform: (part, controller) => {
            if (part.type === 'finish') {
              usage = normalizeUsage(part.usage)
              finishReason = part.finishReason.unified
            } else {
              parts.push(part as Record<string, unknown>)
            }
            controller.enqueue(part)
          },
          flush: () => {
            emit(id, startMs, {
              ...sent,
              output: outputMessages(streamedContent(parts), finishReason),
              ...(usage === undefined ? {} : { usage })
            })
          }
        })
      )
      return { ...streamed, stream: recorded }
    }
  })

  return { middlewareFor, retries: () => retries }
}

const repeatedAttributes = ['gen_ai.system_instructions', 'gen_ai.tool.definitions']

export const createCompactor = (): ((span: Span) => Span) => {
  const previous = new Map<string, { messages: string[]; attributes: Record<string, string> }>()
  return (span) => {
    if ((span.kind !== 'model' && span.kind !== 'user') || !Array.isArray(span.input)) {
      return span
    }
    const key = `${span.kind}:${span.name}`
    const last = previous.get(key) ?? { messages: [], attributes: {} }
    const messages = span.input.map((message) => JSON.stringify(message))
    let keep = 0
    while (keep < last.messages.length && keep < messages.length && last.messages[keep] === messages[keep]) {
      keep++
    }
    const attributes: Record<string, unknown> = {}
    const seen = { ...last.attributes }
    for (const [name, value] of Object.entries(span.attributes ?? {})) {
      const text = JSON.stringify(value)
      if (repeatedAttributes.includes(name) && seen[name] === text) {
        continue
      }
      if (repeatedAttributes.includes(name)) {
        seen[name] = text
      }
      attributes[name] = value
    }
    previous.set(key, { messages, attributes: seen })
    const { attributes: _, ...rest } = span
    return {
      ...rest,
      input: { keep, messages: span.input.slice(keep) },
      ...(Object.keys(attributes).length === 0 ? {} : { attributes })
    }
  }
}

export const fromResultUsage = (usage: LanguageModelUsage): Usage => {
  const cacheRead = usage.inputTokenDetails?.cacheReadTokens ?? 0
  const cacheWrite = usage.inputTokenDetails?.cacheWriteTokens ?? 0
  return {
    input: usage.inputTokenDetails?.noCacheTokens ?? Math.max(0, (usage.inputTokens ?? 0) - cacheRead - cacheWrite),
    output: usage.outputTokens ?? 0,
    cacheRead,
    cacheWrite
  }
}

export const expandSpans = (spans: Span[]): Span[] => {
  const previous = new Map<string, { messages: unknown[]; attributes: Record<string, unknown> }>()
  return spans.map((span) => {
    const input = span.input as { keep?: unknown; messages?: unknown } | undefined
    if ((span.kind !== 'model' && span.kind !== 'user') || typeof input?.keep !== 'number') {
      return span
    }
    const key = `${span.kind}:${span.name}`
    const last = previous.get(key) ?? { messages: [], attributes: {} }
    const messages = [...last.messages.slice(0, input.keep), ...(Array.isArray(input.messages) ? input.messages : [])]
    const attributes = { ...last.attributes, ...span.attributes }
    previous.set(key, {
      messages,
      attributes: Object.fromEntries(Object.entries(attributes).filter(([name]) => repeatedAttributes.includes(name)))
    })
    return { ...span, input: messages, ...(Object.keys(attributes).length === 0 ? {} : { attributes }) }
  })
}
