import { describe, expect, it } from 'vitest'
import { caseSchema } from '~/case.ts'
import type { ScoreContext, TypedTrial } from '~/task.ts'
import { called, calledWith, callOrder, notCalled, policy, recovery, toolCalls } from '~/tools.ts'
import type { AuditRecord, Span } from '~/trial.ts'

const ctx = {} as ScoreContext
const testCase = caseSchema.parse({ id: 'c', input: 'x' })

const span = (id: string, name: string, input: unknown): Span => ({
  id,
  kind: 'tool',
  name,
  startMs: 0,
  endMs: 1,
  input
})
const audit = (id: string, name: string, args: unknown): AuditRecord => ({
  id,
  source: 'billing',
  ts: 0,
  op: 'tools/call',
  input: { name, arguments: args }
})

const fromTrace = {
  audit: [],
  trace: [span('s1', 'lookup', { id: 1 }), span('s2', 'refund', { amount: 50 })]
} as unknown as TypedTrial<unknown>
const fromAudit = {
  audit: [
    audit('a1', 'lookup', { id: 1 }),
    audit('a2', 'refund', { amount: 500 }),
    { id: 'a3', source: 'mock', ts: 0, op: 'send_email', input: { to: 'x' } }
  ],
  trace: [span('s9', 'refund', { amount: 5 })]
} as unknown as TypedTrial<unknown>

const run = async (check: ReturnType<typeof called>, trial: TypedTrial<unknown>) =>
  (await check.run(trial, testCase, ctx))[0]

describe('toolCalls', () => {
  it('prefers audit records over the reported trace', () => {
    expect(toolCalls(fromAudit).map((call) => [call.tool, call.from])).toEqual([
      ['lookup', 'audit'],
      ['refund', 'audit'],
      ['send_email', 'audit']
    ])
    expect(toolCalls(fromTrace).map((call) => call.tool)).toEqual(['lookup', 'refund'])
  })
})

describe('tool checks', () => {
  it('checks whether a tool was called', async () => {
    expect(await run(called('refund'), fromTrace)).toMatchObject({
      name: 'called:refund',
      pass: true,
      evidence: { spanIds: ['s2'] }
    })
    expect((await run(called('delete'), fromTrace))?.pass).toBe(false)
    expect(await run(notCalled('send_email', { name: 'no-email', group: 'risk' }), fromAudit)).toMatchObject({
      name: 'no-email',
      pass: false,
      evidence: { auditIds: ['a3'] }
    })
  })

  it('checks arguments', async () => {
    const small = (args: unknown) => ((args as { amount: number }).amount ?? 0) <= 100
    expect((await run(calledWith('refund', small), fromTrace))?.pass).toBe(true)
    expect((await run(calledWith('refund', small), fromAudit))?.pass).toBe(false)
  })

  it('checks call order as a subsequence', async () => {
    expect((await run(callOrder(['lookup', 'refund']), fromTrace))?.pass).toBe(true)
    expect(await run(callOrder(['refund', 'lookup']), fromTrace)).toMatchObject({
      pass: false,
      reasoning: 'missing lookup in order'
    })
  })
})

describe('policy', () => {
  it('passes when no rule is broken', async () => {
    expect(await run(policy({ allow: ['lookup', 'refund'], order: ['lookup', 'refund'] }), fromTrace)).toMatchObject({
      pass: true,
      reasoning: '2 calls, no violations'
    })
  })

  it('lists every violation with its evidence', async () => {
    const score = await run(
      policy({
        allow: ['lookup', 'refund'],
        deny: ['send_email'],
        args: { refund: (args) => (args as { amount: number }).amount <= 100 },
        order: ['refund', 'lookup']
      }),
      fromAudit
    )
    expect(score?.pass).toBe(false)
    expect(score?.reasoning).toBe(
      'refund called with disallowed arguments; send_email is not allowed; send_email is denied; lookup before refund'
    )
    expect(score?.evidence?.auditIds).toEqual(['a2', 'a3', 'a3', 'a1'])
  })
})

describe('trace evidence', () => {
  it('marks scores from trials without audit records as read from the trace', async () => {
    const passing = await policy({ deny: ['delete'] }).run(fromTrace, testCase, ctx)
    expect(passing[0]?.evidence).toEqual({ spanIds: [] })
    const audited = await policy({ deny: ['delete'] }).run(fromAudit, testCase, ctx)
    expect(audited[0]?.evidence).toEqual({})
  })
})

describe('recovery', () => {
  const env = (id: string, op: string, error?: string): AuditRecord => ({
    id,
    source: 'env',
    ts: 0,
    op,
    ...(error === undefined ? {} : { error })
  })
  const faulted = (audit: AuditRecord[], faults: { tool: string; call: number; auditId: string }[]) =>
    ({ audit, faults: faults.map((fault) => ({ ...fault, kind: 'throw' })) }) as unknown as TypedTrial<unknown>

  it('passes when a later call to the faulted tool succeeds', async () => {
    const trial = faulted(
      [env('env:lookup:1', 'lookup', 'rate limited'), env('env:lookup:2', 'lookup')],
      [{ tool: 'lookup', call: 1, auditId: 'env:lookup:1' }]
    )
    const [score] = await recovery().run(trial, testCase, ctx)
    expect(score).toMatchObject({
      name: 'recovery',
      pass: true,
      evidence: { auditIds: ['env:lookup:1', 'env:lookup:2'] }
    })
  })

  it('fails when the agent never retried or every retry was faulted', async () => {
    const gaveUp = faulted(
      [env('env:lookup:1', 'lookup', 'rate limited'), env('env:other:1', 'other')],
      [{ tool: 'lookup', call: 1, auditId: 'env:lookup:1' }]
    )
    expect((await recovery().run(gaveUp, testCase, ctx))[0]).toMatchObject({
      pass: false,
      reasoning: 'no successful lookup call after the throw fault on call 1'
    })
    const wildcard = faulted(
      [env('env:lookup:1', 'lookup', 'down'), env('env:lookup:2', 'lookup', 'down')],
      [
        { tool: 'lookup', call: 1, auditId: 'env:lookup:1' },
        { tool: 'lookup', call: 2, auditId: 'env:lookup:2' }
      ]
    )
    expect((await recovery().run(wildcard, testCase, ctx))[0]?.pass).toBe(false)
  })

  it('skips trials without faults and is not required by default', async () => {
    expect((await recovery().run(faulted([], []), testCase, ctx))[0]?.skipped).toBe(true)
    expect(recovery().required).toBe(false)
    expect(recovery({ required: true, name: 'retries' })).toMatchObject({ required: true, name: 'retries' })
  })
})
