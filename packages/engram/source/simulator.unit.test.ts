import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { defaultUserPrompt, simulatedUser, stopToken } from '~/simulator.ts'

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 }
}

const userModel = (text: string, calls: unknown[] = []) =>
  new MockLanguageModelV4({
    doGenerate: async (options) => {
      calls.push(options.prompt)
      return {
        content: [{ type: 'text' as const, text }],
        finishReason: { unified: 'stop', raw: 'stop' } as const,
        usage,
        warnings: []
      }
    }
  })

const turns = [{ index: 0, user: 'I want a refund', reply: { text: 'Which order?' } }]

const next = (text: string, calls: unknown[] = []) =>
  simulatedUser({ model: 'mock:user' }).next({
    instructions: 'You want order A-1 refunded.',
    turns,
    model: () => userModel(text, calls),
    signal: new AbortController().signal
  })

describe('simulatedUser', () => {
  it('describes its model and the default prompt', () => {
    expect(simulatedUser({ model: 'mock:user' }).describe()).toEqual({ model: 'mock:user', prompt: defaultUserPrompt })
    expect(simulatedUser({ model: 'mock:user', prompt: 'Be terse.' }).describe().prompt).toBe('Be terse.')
  })

  it('plays the user side: its own messages as assistant, the replies as user', async () => {
    const calls: unknown[] = []
    expect(await next('  It is A-1.  ', calls)).toBe('It is A-1.')
    expect(calls[0]).toEqual([
      { role: 'system', content: `${defaultUserPrompt}\n\nInstructions:\nYou want order A-1 refunded.` },
      { role: 'assistant', content: [{ type: 'text', text: 'I want a refund' }] },
      { role: 'user', content: [{ type: 'text', text: '{"text":"Which order?"}' }] }
    ])
  })

  it('removes reasoning from its message and replaces empty replies', async () => {
    const calls: unknown[] = []
    expect(await next('<think>\nI should give the id.\n</think>\n\nIt is A-1.')).toBe('It is A-1.')
    await simulatedUser({ model: 'mock:user' }).next({
      instructions: 'x',
      turns: [{ index: 0, user: 'hi', reply: '' }],
      model: () => userModel('ok', calls),
      signal: new AbortController().signal
    })
    expect((calls[0] as { content: unknown }[])[2]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: '(empty message)' }]
    })
  })

  it('stops on the stop token and fails on an empty message', async () => {
    expect(await next(`Thanks! ${stopToken}`)).toBeUndefined()
    await expect(next('   ')).rejects.toThrow('the simulated user returned an empty message')
  })
})
