import { describe, expect, it } from 'vitest'
import { systemConfigSchema } from '~/system-config.ts'
import { trialSchema } from '~/trial.ts'

const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }

const trial = {
  schemaVersion: 2,
  id: 't1',
  runId: 'r1',
  variant: 'baseline',
  caseId: 'refund-1',
  inputHash: 'abc',
  repeat: 0,
  seed: 42,
  status: 'ok',
  stopReason: 'done',
  output: { topic: 'billing' },
  turns: [{ index: 0, user: 'refund please', reply: 'done' }],
  trace: [
    { id: 's1', kind: 'agent', name: 'agent', startMs: 0, endMs: 20 },
    {
      id: 's2',
      parentId: 's1',
      kind: 'tool',
      name: 'refund',
      startMs: 5,
      endMs: 9,
      tool: { source: 'mcp', server: 'billing' }
    }
  ],
  audit: [{ id: 'a1', source: 'billing', ts: 6, op: 'refund', input: { amount: 10 }, spanId: 's2' }],
  snapshots: [{ name: 'final', hash: 'def', bytes: 12, inline: { refunded: true } }],
  faults: [],
  usage,
  costUsd: 0.001,
  latencyMs: 20,
  retries: 0
}

describe('trialSchema', () => {
  it('accepts a trial with all evidence channels', () => {
    expect(trialSchema.parse(trial).audit[0]?.spanId).toBe('s2')
  })

  it('rejects trials from older versions with a message to rerun', () => {
    const result = trialSchema.safeParse({ ...trial, schemaVersion: 1 })
    expect(result.error?.issues[0]?.message).toBe('stored by an older engram, rerun it')
  })

  it('rejects an unknown status', () => {
    expect(trialSchema.safeParse({ ...trial, status: 'skipped' }).success).toBe(false)
  })
})

describe('systemConfigSchema', () => {
  it('accepts a described subject', () => {
    const config = systemConfigSchema.parse({
      runtime: { name: 'claude-agent-sdk', version: '1.0.0' },
      models: [{ role: 'agent', id: 'model-a', params: { temperature: 0 } }],
      prompts: { system: 'You are a support agent.' },
      tools: [{ name: 'refund', source: 'mcp', server: 'billing', definition: {} }],
      components: [{ kind: 'skill', name: 'refunds', hash: 'abc' }],
      limits: { maxSteps: 20, timeoutMs: 60_000 }
    })
    expect(config.limits.maxSteps).toBe(20)
  })

  it('rejects non-positive limits', () => {
    const result = systemConfigSchema.safeParse({
      runtime: { name: 'x' },
      models: [],
      prompts: {},
      tools: [],
      components: [],
      limits: { maxSteps: 0 }
    })
    expect(result.success).toBe(false)
  })
})
