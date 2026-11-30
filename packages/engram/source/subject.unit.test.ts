import { describe, expect, it } from 'vitest'
import { fromFunction, type TrialContext } from '~/subject.ts'

const config = { runtime: { name: 'test' }, models: [], prompts: {}, tools: [], components: [], limits: {} }

const context = (input: number): TrialContext<number> => ({
  input,
  seed: 1,
  now: () => 0,
  id: () => 'id',
  signal: new AbortController().signal,
  model: () => {
    throw new Error('no model in this test')
  },
  record: () => {},
  audit: () => {},
  snapshot: () => {},
  stop: () => {}
})

describe('fromFunction', () => {
  it('runs the function as a one-turn session', async () => {
    const subject = fromFunction<number, number>(
      () => config,
      async (ctx) => ctx.input * 2
    )
    const session = await subject.start(context(21))
    expect(await session.send(undefined)).toEqual({ output: 42, done: true })
    await expect(session.close()).resolves.toBeUndefined()
  })

  it('returns the subject description', () => {
    const subject = fromFunction<number, number>(
      () => config,
      async () => 0
    )
    expect(subject.describe().runtime.name).toBe('test')
  })
})
