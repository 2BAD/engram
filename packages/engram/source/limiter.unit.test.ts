import { generateText, streamText, wrapLanguageModel } from 'ai'
import { convertArrayToReadableStream, MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { createSemaphores, limitMiddleware } from '~/limiter.ts'

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 }
}
const finishReason = { unified: 'stop', raw: 'stop' } as const

describe('createSemaphores', () => {
  it('admits up to the limit and hands slots to waiters in order', async () => {
    const semaphores = createSemaphores()
    await semaphores.acquire('m', 1)
    const order: string[] = []
    const waitFor = async (name: string): Promise<void> => {
      await semaphores.acquire('m', 1)
      order.push(name)
    }
    const second = waitFor('second')
    const third = waitFor('third')
    expect(semaphores.active('m')).toBe(1)
    semaphores.release('m')
    await second
    semaphores.release('m')
    await third
    semaphores.release('m')
    expect(order).toEqual(['second', 'third'])
    expect(semaphores.active('m')).toBe(0)
    semaphores.release('unknown')
  })
})

describe('limitMiddleware', () => {
  const tracking = () => {
    const events: string[] = []
    const acquire = async (model: string) => {
      events.push(`acquire ${model}`)
      return () => events.push(`release ${model}`)
    }
    return { events, acquire }
  }

  it('holds a slot for the length of a generate call', async () => {
    const { events, acquire } = tracking()
    const model = wrapLanguageModel({
      model: new MockLanguageModelV4({
        doGenerate: { content: [{ type: 'text', text: 'x' }], finishReason, usage, warnings: [] }
      }),
      middleware: limitMiddleware('m', 1, acquire)
    })
    await generateText({ model, prompt: 'x' })
    expect(events).toEqual(['acquire m', 'release m'])
  })

  it('releases a streamed call when the stream ends or fails to start', async () => {
    const { events, acquire } = tracking()
    const streaming = wrapLanguageModel({
      model: new MockLanguageModelV4({
        doStream: {
          stream: convertArrayToReadableStream([
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: 'hi' },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason, usage }
          ])
        }
      }),
      middleware: limitMiddleware('m', 1, acquire)
    })
    expect(await streamText({ model: streaming, prompt: 'x' }).text).toBe('hi')
    const failing = wrapLanguageModel({
      model: new MockLanguageModelV4({
        doStream: async () => {
          throw new Error('down')
        }
      }),
      middleware: limitMiddleware('m', 1, acquire)
    })
    await expect(streamText({ model: failing, prompt: 'x', maxRetries: 0, onError: () => {} }).text).rejects.toThrow(
      'No output generated'
    )
    expect(events).toEqual(['acquire m', 'release m', 'acquire m', 'release m'])
  })
})
