import type { LanguageModelMiddleware } from 'ai'

export type Acquire = (model: string, limit: number) => Promise<() => void>

type Gate = { active: number; waiting: (() => void)[] }

export const createSemaphores = () => {
  const gates = new Map<string, Gate>()

  const acquire = async (model: string, limit: number): Promise<void> => {
    const gate = gates.get(model) ?? { active: 0, waiting: [] }
    gates.set(model, gate)
    if (gate.active < limit) {
      gate.active++
      return
    }
    await new Promise<void>((resolve) => gate.waiting.push(resolve))
  }

  const release = (model: string): void => {
    const gate = gates.get(model)
    if (gate === undefined) {
      return
    }
    const next = gate.waiting.shift()
    if (next === undefined) {
      gate.active = Math.max(0, gate.active - 1)
    } else {
      next()
    }
  }

  return { acquire, release, active: (model: string) => gates.get(model)?.active ?? 0 }
}

export const limitMiddleware = (model: string, limit: number, acquire: Acquire): LanguageModelMiddleware => ({
  specificationVersion: 'v4',
  wrapGenerate: async ({ doGenerate }) => {
    const release = await acquire(model, limit)
    try {
      return await doGenerate()
    } finally {
      release()
    }
  },
  wrapStream: async ({ doStream }) => {
    const release = await acquire(model, limit)
    let released = false
    const releaseOnce = (): void => {
      if (!released) {
        released = true
        release()
      }
    }
    try {
      const streamed = await doStream()
      const reader = streamed.stream.getReader()
      const guarded = new ReadableStream<typeof streamed.stream extends ReadableStream<infer Part> ? Part : never>({
        pull: async (controller) => {
          try {
            const { done, value } = await reader.read()
            if (done) {
              releaseOnce()
              controller.close()
            } else {
              controller.enqueue(value)
            }
          } catch (error) {
            releaseOnce()
            controller.error(error)
          }
        },
        cancel: async (reason) => {
          releaseOnce()
          await reader.cancel(reason)
        }
      })
      return { ...streamed, stream: guarded }
    } catch (error) {
      releaseOnce()
      throw error
    }
  }
})
