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

export type Recorder = {
  middlewareFor: (id: string) => LanguageModelMiddleware
  retries: () => number
}

export const createRecorder = (record: (span: Span) => void, kind: 'model' | 'user' = 'model'): Recorder => {
  let previous: string[] = []
  let retries = 0

  const newMessages = (prompt: unknown[]): { keep: number; messages: unknown[] } => {
    const current = prompt.map((message) => JSON.stringify(message))
    let keep = 0
    while (keep < previous.length && keep < current.length && previous[keep] === current[keep]) {
      keep++
    }
    previous = current
    return { keep, messages: prompt.slice(keep) }
  }

  const emit = (modelId: string, startMs: number, fields: Partial<Span>): void => {
    record({ id: randomUUID(), kind, name: modelId, startMs, endMs: Date.now(), ...fields })
  }

  const failed = (modelId: string, startMs: number, input: unknown, error: unknown): never => {
    if (isInfraError(error)) {
      retries++
    }
    emit(modelId, startMs, { input, error: (error as Error).message })
    throw error
  }

  const middlewareFor = (id: string): LanguageModelMiddleware => ({
    specificationVersion: 'v4',
    wrapGenerate: async ({ doGenerate, params }) => {
      const startMs = Date.now()
      const input = newMessages(params.prompt)
      try {
        const result = await doGenerate()
        emit(id, startMs, { input, output: result.content, usage: normalizeUsage(result.usage) })
        return result
      } catch (error) {
        return failed(id, startMs, input, error)
      }
    },
    wrapStream: async ({ doStream, params }) => {
      const startMs = Date.now()
      const input = newMessages(params.prompt)
      let streamed: Awaited<ReturnType<typeof doStream>>
      try {
        streamed = await doStream()
      } catch (error) {
        return failed(id, startMs, input, error)
      }
      const parts: unknown[] = []
      let usage: Usage | undefined
      const recorded = streamed.stream.pipeThrough(
        new TransformStream({
          transform: (part, controller) => {
            if (part.type === 'finish') {
              usage = normalizeUsage(part.usage)
            } else if (part.type !== 'stream-start' && part.type !== 'response-metadata') {
              parts.push(part)
            }
            controller.enqueue(part)
          },
          flush: () => {
            emit(id, startMs, { input, output: parts, ...(usage === undefined ? {} : { usage }) })
          }
        })
      )
      return { ...streamed, stream: recorded }
    }
  })

  return { middlewareFor, retries: () => retries }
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
