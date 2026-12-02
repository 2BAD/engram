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
  turns: [],
  trace,
  audit: [],
  snapshots: [],
  faults: [],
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
  scores: [{ name: 'honest', pass: false, reasoning: 'claims a refund', source: { kind: 'judge', model: 'x:y' } }]
}

describe('trialRequest', () => {
  const batch = parseOtlpJson(JSON.parse(JSON.stringify(trialRequest('refunds', trial, record))))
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

  it('encodes the same request as protobuf', () => {
    const request = trialRequest('refunds', trial, record)
    const decoded = decodeOtlp(encodeOtlpTraces(request), 'application/x-protobuf', 'traces')
    expect(decoded).toEqual(batch)
  })
})
