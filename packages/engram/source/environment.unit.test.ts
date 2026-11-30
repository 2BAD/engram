import { tool } from 'ai'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { faultRuleSchema } from '~/case.ts'
import { trialClock, wrapTools } from '~/environment.ts'
import type { AuditRecord, Fault } from '~/trial.ts'

const options = { toolCallId: 't', messages: [] }

const setup = (rules: unknown[] = []) => {
  const audit: AuditRecord[] = []
  const faults: Fault[] = []
  const tools = wrapTools(
    {
      lookup: tool({ inputSchema: z.object({ id: z.string() }), execute: async ({ id }) => ({ id, ok: true }) }),
      broken: tool({
        inputSchema: z.object({}),
        execute: async (): Promise<unknown> => {
          throw new Error('backend down')
        }
      })
    },
    rules.map((rule) => faultRuleSchema.parse(rule)),
    (record) => audit.push(record),
    (fault) => faults.push(fault)
  )
  const call = (name: string, input: unknown) =>
    (tools[name] as { execute: (input: unknown, options: unknown) => Promise<unknown> }).execute(input, options)
  return { audit, faults, call }
}

describe('wrapTools', () => {
  it('writes every call to audit with the tool name as op', async () => {
    const { audit, call } = setup()
    expect(await call('lookup', { id: 'a' })).toEqual({ id: 'a', ok: true })
    await expect(call('broken', {})).rejects.toThrow('backend down')
    expect(audit.map(({ id, source, op, input, output, error }) => ({ id, source, op, input, output, error }))).toEqual(
      [
        { id: 'env:lookup:1', source: 'env', op: 'lookup', input: { id: 'a' }, output: { id: 'a', ok: true } },
        { id: 'env:broken:1', source: 'env', op: 'broken', input: {}, error: 'backend down' }
      ]
    )
  })

  it('injects a thrown fault on the given call and records it', async () => {
    const { audit, faults, call } = setup([{ tool: 'lookup', call: 2, throw: 'rate limited' }])
    await call('lookup', { id: 'a' })
    await expect(call('lookup', { id: 'a' })).rejects.toThrow('rate limited')
    await call('lookup', { id: 'a' })
    expect(faults).toEqual([{ tool: 'lookup', call: 2, kind: 'throw', auditId: 'env:lookup:2' }])
    expect(audit.map((record) => record.error)).toEqual([undefined, 'rate limited', undefined])
  })

  it('returns a fixed value on every call for a wildcard fault', async () => {
    const { faults, call } = setup([{ tool: 'lookup', call: '*', returns: { error: 'not found' } }])
    expect(await call('lookup', { id: 'a' })).toEqual({ error: 'not found' })
    expect(await call('lookup', { id: 'b' })).toEqual({ error: 'not found' })
    expect(faults.map((fault) => [fault.call, fault.kind])).toEqual([
      [1, 'returns'],
      [2, 'returns']
    ])
  })

  it('rejects faults for tools the environment does not have', () => {
    expect(() => setup([{ tool: 'refund', call: 1, throw: 'x' }])).toThrow(
      'faults name tools the environment does not have: refund'
    )
  })
})

describe('faultRuleSchema', () => {
  it('needs exactly one of throw or returns', () => {
    expect(faultRuleSchema.safeParse({ tool: 'a', call: 1 }).success).toBe(false)
    expect(faultRuleSchema.safeParse({ tool: 'a', call: 1, throw: 'x', returns: 1 }).success).toBe(false)
    expect(faultRuleSchema.safeParse({ tool: 'a', call: 0, throw: 'x' }).success).toBe(false)
    expect(faultRuleSchema.safeParse({ tool: 'a', call: '*', returns: null }).success).toBe(true)
  })
})

describe('trialClock', () => {
  it('gives the same times and ids for the same seed', () => {
    const first = trialClock(7)
    const second = trialClock(7)
    expect([first.now(), first.now()]).toEqual([second.now(), second.now()])
    const before = first.now()
    expect(first.now() - before).toBe(1000)
    expect([first.id(), first.id()]).toEqual([second.id(), second.id()])
    expect(trialClock(8).id()).not.toBe(trialClock(7).id())
    expect(new Date(trialClock(1).now()).toISOString()).toBe('2025-01-01T00:00:00.000Z')
  })
})
