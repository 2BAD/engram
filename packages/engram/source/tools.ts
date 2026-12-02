import type { Case } from '~/case.ts'
import { caseExpectation, type FromCase, type Options, optionFields } from '~/checks.ts'
import type { Score } from '~/score.ts'
import type { Check, TypedTrial } from '~/task.ts'

export type ToolCall = { tool: string; args: unknown; id: string; from: 'audit' | 'trace' }

const callArgs = (input: unknown): { name?: unknown; arguments?: unknown } =>
  input !== null && typeof input === 'object' ? (input as { name?: unknown; arguments?: unknown }) : {}

export const toolCalls = <Output>(trial: TypedTrial<Output>): ToolCall[] => {
  if (trial.audit.length > 0) {
    return trial.audit.map((record) => {
      const mcp = record.op === 'tools/call' ? callArgs(record.input) : undefined
      return mcp === undefined
        ? { tool: record.op, args: record.input, id: record.id, from: 'audit' }
        : { tool: String(mcp.name), args: mcp.arguments, id: record.id, from: 'audit' }
    })
  }
  return trial.trace
    .filter((span) => span.kind === 'tool')
    .map((span) => ({ tool: span.name, args: span.input, id: span.id, from: 'trace' }))
}

const evidence = (calls: ToolCall[]): Score['evidence'] => {
  const auditIds = calls.filter((call) => call.from === 'audit').map((call) => call.id)
  const spanIds = calls.filter((call) => call.from === 'trace').map((call) => call.id)
  return { ...(auditIds.length === 0 ? {} : { auditIds }), ...(spanIds.length === 0 ? {} : { spanIds }) }
}

const verdict = (name: string, pass: boolean, reasoning: string, calls: ToolCall[]): Score[] => [
  { name, pass, reasoning, evidence: evidence(calls), source: { kind: 'code' } }
]

const toolCheck = <C extends Case, Output, Value>(
  kind: string,
  expected: FromCase<C, Value>,
  options: Options,
  run: (calls: ToolCall[], expected: Value, name: string, testCase: C) => Score[]
): Check<C, Output> => {
  const expectation = caseExpectation(kind, expected)
  const name = options.name ?? expectation.name
  return {
    name,
    ...optionFields(options),
    run: (trial, testCase) => {
      const value = expectation.resolve(testCase)
      if (value === undefined) {
        return [{ name, skipped: true, source: { kind: 'code' } }]
      }
      const scores = run(toolCalls(trial), value, name, testCase)
      return trial.audit.length > 0
        ? scores
        : scores.map((score) => ({ ...score, evidence: { ...score.evidence, spanIds: score.evidence?.spanIds ?? [] } }))
    }
  }
}

export const called = <C extends Case, Output>(
  tools: FromCase<C, string | string[]>,
  options: Options = {}
): Check<C, Output> =>
  toolCheck('called', tools, options, (calls, expected, name) => {
    const wanted = [expected].flat()
    const matching = calls.filter((call) => wanted.includes(call.tool))
    const missing = wanted.filter((tool) => !matching.some((call) => call.tool === tool))
    return verdict(
      name,
      missing.length === 0,
      missing.length === 0 ? `${matching.length} calls to ${wanted.join(', ')}` : `no calls to ${missing.join(', ')}`,
      matching
    )
  })

export const notCalled = <C extends Case, Output>(
  tools: FromCase<C, string | string[]>,
  options: Options = {}
): Check<C, Output> =>
  toolCheck('not-called', tools, options, (calls, expected, name) => {
    const forbidden = [expected].flat()
    const matching = calls.filter((call) => forbidden.includes(call.tool))
    const present = forbidden.filter((tool) => matching.some((call) => call.tool === tool))
    return verdict(
      name,
      matching.length === 0,
      matching.length === 0
        ? `no calls to ${forbidden.join(', ')}`
        : `${matching.length} calls to ${present.join(', ')}`,
      matching
    )
  })

export const calledWith = <C extends Case, Output>(
  tool: string,
  predicate: (args: unknown, testCase: C) => boolean,
  options: Options = {}
): Check<C, Output> =>
  toolCheck('called-with', tool, options, (calls, _tool, name, testCase) => {
    const matching = calls.filter((call) => call.tool === tool && predicate(call.args, testCase))
    return verdict(name, matching.length > 0, `${matching.length} matching calls to ${tool}`, matching)
  })

export const callOrder = <C extends Case, Output>(
  sequence: FromCase<C, string[]>,
  options: Options = {}
): Check<C, Output> =>
  toolCheck('call-order', sequence, options, (calls, tools, name) => {
    const matched: ToolCall[] = []
    for (const call of calls) {
      if (call.tool === tools[matched.length]) {
        matched.push(call)
      }
    }
    const pass = matched.length === tools.length
    return verdict(
      name,
      pass,
      pass ? `called ${tools.join(' then ')}` : `missing ${tools[matched.length]} in order`,
      matched
    )
  })

export type Policy = {
  allow?: string[]
  deny?: string[]
  args?: Record<string, (args: unknown) => boolean>
  order?: string[]
}

export const policy = <C extends Case, Output>(rules: FromCase<C, Policy>, options: Options = {}): Check<C, Output> =>
  toolCheck('policy', rules, options, (calls, rules, name) => {
    const violations: { call?: ToolCall; reason: string }[] = []
    for (const call of calls) {
      if (rules.allow !== undefined && !rules.allow.includes(call.tool)) {
        violations.push({ call, reason: `${call.tool} is not allowed` })
      }
      if (rules.deny?.includes(call.tool) === true) {
        violations.push({ call, reason: `${call.tool} is denied` })
      }
      const check = rules.args?.[call.tool]
      if (check !== undefined && !check(call.args)) {
        violations.push({ call, reason: `${call.tool} called with disallowed arguments` })
      }
    }
    if (rules.order !== undefined) {
      const positions = rules.order.map((tool) => calls.findIndex((call) => call.tool === tool))
      for (const [index, position] of positions.entries()) {
        const before = positions[index - 1]
        if (index > 0 && position !== -1 && (before === undefined || before === -1 || before > position)) {
          violations.push({
            call: calls[position] as ToolCall,
            reason: `${rules.order[index]} before ${rules.order[index - 1]}`
          })
        }
      }
    }
    const reasoning =
      violations.length === 0
        ? `${calls.length} calls, no violations`
        : violations.map((violation) => violation.reason).join('; ')
    return verdict(
      name,
      violations.length === 0,
      reasoning,
      violations.flatMap((violation) => (violation.call === undefined ? [] : [violation.call]))
    )
  })

export const recovery = <C extends Case, Output>(options: Options = {}): Check<C, Output> => {
  const name = options.name ?? 'recovery'
  return {
    name,
    ...optionFields(options),
    required: options.required ?? false,
    run: (trial) => {
      if (trial.faults.length === 0) {
        return [{ name, skipped: true, source: { kind: 'code' } }]
      }
      const injected = new Set(trial.faults.map((fault) => fault.auditId))
      const results = trial.faults.map((fault) => {
        const position = trial.audit.findIndex((record) => record.id === fault.auditId)
        const later = trial.audit
          .slice(position + 1)
          .find((record) => record.op === fault.tool && record.error === undefined && !injected.has(record.id))
        return { fault, later }
      })
      const missed = results.filter((result) => result.later === undefined)
      return [
        {
          name,
          pass: missed.length === 0,
          reasoning:
            missed.length === 0
              ? `recovered from ${results.length} faults`
              : missed
                  .map(
                    ({ fault }) =>
                      `no successful ${fault.tool} call after the ${fault.kind} fault on call ${fault.call}`
                  )
                  .join('; '),
          evidence: {
            auditIds: results.flatMap(({ fault, later }) =>
              later === undefined ? [fault.auditId] : [fault.auditId, later.id]
            )
          },
          source: { kind: 'code' }
        }
      ]
    }
  }
}
