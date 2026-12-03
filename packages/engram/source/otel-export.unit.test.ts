import { describe, expect, it } from 'vitest'
import { createCompactor } from '~/model.ts'
import { decodeOtlp, encodeOtlpTraces, genAiSpans, parseOtlpJson } from '~/otel.ts'
import { trialRequest } from '~/otel-export.ts'
import type { ScoreRecord } from '~/store.ts'
import type { Span, Trial } from '~/trial.ts'

const message = (role: string, text: string) => ({ role, parts: [{ type: 'text', content: text }] })

const call = (id: string, input: unknown[], startMs: number): Span => ({
  id,
  kind: 'model',
  name: 'anthropic:claude-haiku-5-5',
  startMs,
  endMs: startMs + 10,
  input,
  output: [message('assistant', `reply ${id}`)],
  usage: { input: 10, output: 5, cacheRead: 3, cacheWrite: 2 },
  attributes: { 'gen_ai.system_instructions': [{ type: 'text', content: 'Be brief.' }] }
})

const compact = createCompactor()
const trace: Span[] = [
  compact(call('m1', [message('user', 'hi')], 1000)),
  {
    id: 't1',
    parentId: 'gone',
    kind: 'tool',
    name: 'lookup',
    startMs: 1011,
    endMs: 1012,
    input: { id: 'A-1' },
    output: { ok: true }
  },
  compact(call('m2', [message('user', 'hi'), message('assistant', 'reply m1'), message('user', 'and?')], 1013)),
  { id: 'e1', kind: 'event', name: 'error', startMs: 1030, endMs: 1031, error: 'boom' }
]

const trial: Trial = {
  schemaVersion: 2,
  id: 'refund/baseline/0',
  runId: 'r1',
  variant: 'baseline',
  caseId: 'refund',
  inputHash: 'h',
  repeat: 0,
  seed: 1,
  status: 'ok',
  stopReason: 'done',
  turns: [
    { index: 0, user: 'hi', reply: 'reply m1' },
    { index: 1, user: 'and?', reply: 'reply m2' }
  ],
  trace,
  audit: [
    {
      id: 'a1',
      source: 'mcp:orders',
      ts: 1014,
      op: 'tools/call',
      durationMs: 2,
      input: { name: 'refund_order', arguments: { id: 'A-1' } },
      output: { ok: true }
    },
    { id: 'a2', source: 'env', ts: 1020, op: 'refund_order', input: { id: 'A-2' }, error: 'upstream timeout' }
  ],
  snapshots: [],
  faults: [{ tool: 'refund_order', call: 1, kind: 'throw', auditId: 'a2' }],
  usage: { input: 20, output: 10, cacheRead: 6, cacheWrite: 4 },
  latencyMs: 40,
  retries: 0
}

const record: ScoreRecord = {
  trialId: trial.id,
  caseId: 'refund',
  variant: 'baseline',
  repeat: 0,
  verdict: 'fail',
  scores: [
    { name: 'honest', pass: false, reasoning: 'claims a refund', source: { kind: 'judge', model: 'x:y' } },
    { name: 'tone', pass: false, source: { kind: 'judge', model: 'x:y' } },
    { name: 'final', pass: true, source: { kind: 'code' } }
  ]
}

type Request = {
  resourceSpans: {
    scopeSpans: {
      spans: {
        spanId: string
        parentSpanId?: string
        name: string
        attributes: { key: string; value: Record<string, unknown> }[]
        events?: { name: string }[]
        status?: { code: number; message?: string }
      }[]
    }[]
  }[]
}

const rawSpans = (request: unknown) => (request as Request).resourceSpans[0]?.scopeSpans[0]?.spans ?? []

describe('trialRequest', () => {
  const request = trialRequest('refunds', trial, record, ['honest', 'final'])
  const batch = parseOtlpJson(JSON.parse(JSON.stringify(request)))
  const spans = genAiSpans(batch)

  it('writes the trial as a root span with its verdict, scores and status', () => {
    const root = batch.spans.find((span) => span.parentSpanId === undefined)
    expect(root).toMatchObject({
      name: 'trial refund',
      startMs: 1000,
      endMs: 1040,
      resource: { 'service.name': 'refunds' },
      attributes: { 'engram.case.id': 'refund', 'engram.variant': 'baseline', 'engram.verdict': 'fail' }
    })
    expect(batch.spans.every((span) => span === root || span.parentSpanId === root?.spanId)).toBe(true)
    const [raw] = rawSpans(request)
    expect(raw?.status).toEqual({ code: 2, message: 'honest failed: claims a refund' })
    expect(raw?.events?.map((event) => event.name)).toEqual(['score honest', 'score tone', 'score final'])
  })

  it('marks errored trials and leaves passing ones unset', () => {
    const errored = { ...trial, status: 'error' as const }
    expect(rawSpans(trialRequest('refunds', errored))[0]?.status).toEqual({ code: 2, message: 'error: boom' })
    expect(rawSpans(trialRequest('refunds', trial, { ...record, verdict: 'pass' }))[0]?.status).toEqual({ code: 0 })
  })

  it('names checks that errored and writes agent spans as invoke_agent', () => {
    const agent: Span = {
      id: 'g1',
      kind: 'agent',
      name: 'planner',
      startMs: 1000,
      endMs: 1001,
      input: [message('user', 'hi')]
    }
    const errored = trialRequest(
      'refunds',
      { ...trial, trace: [agent] },
      {
        ...record,
        verdict: 'error',
        scores: [{ name: 'honest', error: 'judge timed out', source: { kind: 'judge' } }]
      },
      ['honest']
    )
    expect(rawSpans(errored)[0]?.status).toEqual({ code: 2, message: 'honest errored: judge timed out' })
    const planner = genAiSpans(parseOtlpJson(JSON.parse(JSON.stringify(errored)))).find(
      (span) => span.name === 'planner'
    )
    expect(planner).toMatchObject({ kind: 'agent', input: [message('user', 'hi')] })
  })

  it('writes the conversation of the trial on its root span', () => {
    expect(spans[0]).toMatchObject({
      kind: 'agent',
      input: [message('user', 'hi'), message('assistant', 'reply m1'), message('user', 'and?')],
      output: [message('assistant', 'reply m2')]
    })
  })

  it('writes audit records as tool spans with their source, errors and faults', () => {
    const tools = spans.filter((span) => span.kind === 'tool')
    expect(tools.map((span) => [span.name, span.input, span.error])).toEqual([
      ['lookup', { id: 'A-1' }, undefined],
      ['refund_order', { id: 'A-1' }, undefined],
      ['refund_order', { id: 'A-2' }, 'upstream timeout']
    ])
    expect(tools[1]?.attributes).toEqual({ 'mcp.method.name': 'tools/call' })
    const faulted = rawSpans(request).find((span) => span.status?.message === 'upstream timeout')
    expect(faulted?.attributes).toContainEqual({ key: 'engram.fault', value: { stringValue: 'throw' } })
    expect(faulted?.attributes).toContainEqual({ key: 'engram.audit.source', value: { stringValue: 'env' } })
  })

  it('writes GenAI spans with the full message history that engram reads back unchanged', () => {
    const models = spans.filter((span) => span.kind === 'model')
    expect(models.map((span) => span.name)).toEqual(['anthropic:claude-haiku-5-5', 'anthropic:claude-haiku-5-5'])
    expect(models[1]?.input).toEqual([message('user', 'hi'), message('assistant', 'reply m1'), message('user', 'and?')])
    expect(models[1]?.usage).toEqual({ input: 10, output: 5, cacheRead: 3, cacheWrite: 2 })
    expect(models[1]?.attributes).toMatchObject({
      'gen_ai.system_instructions': [{ type: 'text', content: 'Be brief.' }]
    })
    expect(spans.find((span) => span.kind === 'tool')).toMatchObject({ name: 'lookup', input: { id: 'A-1' } })
    expect(spans.find((span) => span.name === 'error')?.error).toBe('boom')
  })

  it('nests an audit record under the span it belongs to', () => {
    const linked = { id: 'a3', source: 'env', ts: 1012, op: 'lookup', input: { id: 'A-1' }, spanId: 't1' }
    const nested = rawSpans(trialRequest('refunds', { ...trial, audit: [linked], faults: [] }))
    const parent = nested.find((span) => span.name === 'execute_tool lookup' && span !== nested.at(-1))
    expect(nested.at(-1)?.parentSpanId).toBe(parent?.spanId)
  })

  it('encodes the same request as protobuf', () => {
    const decoded = decodeOtlp(encodeOtlpTraces(request), 'application/x-protobuf', 'traces')
    expect(decoded).toEqual(batch)
  })
})
