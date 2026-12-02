import { describe, expect, it } from 'vitest'
import { fromFunction, type TrialContext } from '~/subject.ts'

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
    const subject = fromFunction<number, number>(async (ctx) => ctx.input * 2)
    const session = await subject.start(context(21))
    expect(await session.send(undefined)).toEqual({ output: 42, done: true })
    await expect(session.close()).resolves.toBeUndefined()
  })

  it('returns the subject description when there is one', () => {
    expect(fromFunction<number, number>(async () => 0).describe).toBeUndefined()
    const described = fromFunction<number, number>(
      async () => 0,
      () => ({ runtime: { name: 'test' } })
    )
    expect(described.describe?.().runtime?.name).toBe('test')
  })
})
