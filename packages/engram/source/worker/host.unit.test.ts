import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { caseSchema } from '~/case.ts'
import type { EngramConfig } from '~/config.ts'
import { type SimulatedUser, simulatedUser, stopToken } from '~/simulator.ts'
import { fromFunction, type Subject, type TrialContext } from '~/subject.ts'
import { task } from '~/task.ts'
import type { Trial } from '~/trial.ts'
import { createHost } from '~/worker/host.ts'
import { customProvider, experimental_createProviderRegistry, tool } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { z } from 'zod'
import type { Request, Response } from '~/worker/protocol.ts'

let seenContext: TrialContext<unknown> | undefined

const subjects = {
  echo: fromFunction<unknown, unknown>(async (ctx) => {
    seenContext = ctx
    ctx.record({ id: 's1', kind: 'event', name: 'echo', startMs: 0, endMs: 1 })
    return { greeting: ctx.input }
  }),
  stops: fromFunction<unknown, unknown>(async (ctx) => {
    ctx.stop('first decision')
    return { greeting: 'partial' }
  }),
  throws: fromFunction<unknown, unknown>(async () => {
    throw new Error('provider refused')
  }),
  map: fromFunction<unknown, unknown>(async () => ({ ids: new Map() })),
  model: fromFunction<unknown, unknown>(async (ctx) => ctx.model('anthropic:x')),
  evidence: fromFunction<unknown, unknown>(async (ctx) => {
    ctx.audit({ id: 'a1', source: 'mcp', ts: 1, op: 'tools/call', input: { name: 'refund' } })
    ctx.snapshot('final', { refunded: true })
    return { greeting: 'done' }
  })
}

const config: EngramConfig = {
  tasks: [
    task({
      name: 'greeting',
      case: caseSchema,
      output: caseSchema.shape.expected,
      suites: ['suite.jsonl'],
      subjects,
      checks: (checks) => [
        checks.expect('greeting'),
        { name: 'audit', group: 'risk', target: { spans: () => true }, run: () => [] }
      ]
    })
  ]
}

let root: string
let sent: Response[]
let handle: (request: Request) => Promise<void>

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'engram-host-'))
  await writeFile(join(root, 'suite.jsonl'), '{"id":"a","input":"hi","expected":{"greeting":"hi"}}\n')
  sent = []
  seenContext = undefined
  handle = createHost(config, join(root, 'engram.config.ts'), (response) => sent.push(response))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const trial = (subject: string, extra: Partial<Request> = {}) =>
  handle({
    id: 1,
    type: 'trial',
    task: 'greeting',
    subject,
    input: 'hi',
    seed: 1,
    timeoutMs: 1000,
    ...extra
  } as Request)

describe('createHost', () => {
  it('describes tasks with subject configs and check metadata', async () => {
    await handle({ id: 1, type: 'describe' })
    expect(sent[0]).toMatchObject({
      type: 'described',
      tasks: [
        {
          name: 'greeting',
          suites: ['suite.jsonl'],
          checks: [
            { name: 'greeting', version: '1', required: true, needs: [] },
            { name: 'audit', group: 'risk', required: false }
          ]
        }
      ]
    })
    expect(Object.keys((sent[0] as { tasks: { subjects: object }[] }).tasks[0]?.subjects ?? {})).toContain('echo')
  })

  it('loads suites relative to the config file', async () => {
    await handle({ id: 2, type: 'cases', task: 'greeting' })
    expect(sent[0]).toMatchObject({ id: 2, type: 'cases', suites: [{ name: 'suite', cases: [{ id: 'a' }] }] })
  })

  it('refuses cases whose expected value is not an object when a check reads a named label', async () => {
    await writeFile(
      join(root, 'suite.jsonl'),
      '{"id":"a","input":"x","expected":"Paris"}\n{"id":"b","input":"y","expected":["A"]}\n{"id":"c","input":"z"}\n'
    )
    await handle({ id: 2, type: 'cases', task: 'greeting' })
    expect(sent[0]).toEqual({
      id: 2,
      type: 'failed',
      message:
        "task 'greeting': check 'greeting' reads expected.greeting, but the expected value of these cases is not an object: a, b"
    })
  })

  it('runs a trial, streams spans and returns the output', async () => {
    await trial('echo')
    expect(sent).toEqual([
      { id: 1, type: 'span', span: { id: 's1', kind: 'event', name: 'echo', startMs: 0, endMs: 1 } },
      {
        id: 1,
        type: 'result',
        status: 'ok',
        output: { greeting: 'hi' },
        stopReason: 'done',
        retries: 0,
        costUsd: 0,
        turns: [{ index: 0, user: 'hi', reply: { greeting: 'hi' } }]
      }
    ])
  })

  it('gives the subject only input, fixtures and runtime helpers', async () => {
    await trial('echo', { fixtures: { user: 'u1' } })
    expect(Object.keys(seenContext ?? {}).toSorted()).toEqual([
      'audit',
      'fixtures',
      'id',
      'input',
      'model',
      'now',
      'record',
      'seed',
      'signal',
      'snapshot',
      'stop'
    ])
    expect(JSON.stringify(seenContext)).not.toContain('expected')
  })

  it('streams audit records and snapshots', async () => {
    await trial('evidence')
    expect(sent.slice(0, 2)).toEqual([
      { id: 1, type: 'audit', record: { id: 'a1', source: 'mcp', ts: 1, op: 'tools/call', input: { name: 'refund' } } },
      { id: 1, type: 'snapshot', name: 'final', value: { refunded: true } }
    ])
  })

  it('records a stop with its reason', async () => {
    await trial('stops')
    expect(sent[0]).toMatchObject({ type: 'span', span: { kind: 'event', name: 'stop', output: 'first decision' } })
    expect(sent[1]).toMatchObject({ type: 'result', stopReason: 'stopped' })
  })

  it('returns subject errors as a crash result', async () => {
    await trial('throws')
    expect(sent[0]).toEqual({
      id: 1,
      type: 'result',
      status: 'error',
      stopReason: 'crash',
      turns: [],
      retries: 0,
      costUsd: 0,
      error: 'provider refused'
    })
  })

  it('rejects output that is not plain JSON', async () => {
    await trial('map')
    expect(sent[0]).toMatchObject({ stopReason: 'crash', error: 'output is not plain JSON: $.ids is Map' })
  })

  it('explains a missing model registry', async () => {
    await trial('model')
    expect(sent[0]).toMatchObject({ stopReason: 'crash', error: 'using a model needs models in engram.config.ts' })
  })

  it('fails requests for unknown tasks and subjects', async () => {
    await handle({ id: 5, type: 'cases', task: 'missing' })
    await trial('missing')
    expect(sent).toEqual([
      { id: 5, type: 'failed', message: "unknown task 'missing'" },
      { id: 1, type: 'failed', message: "task 'greeting' has no subject 'missing'" }
    ])
  })

  it('evaluates one check without its dependencies', async () => {
    const stored = { output: { greeting: 'hi' }, trace: [] } as unknown as Trial
    const testCase = caseSchema.parse({ id: 'a', input: 'hi', expected: { greeting: 'hi' } })
    await handle({ id: 4, type: 'evaluate', task: 'greeting', check: 'greeting', trial: stored, case: testCase })
    await handle({ id: 5, type: 'evaluate', task: 'greeting', check: 'missing', trial: stored, case: testCase })
    expect(sent[0]).toMatchObject({ id: 4, type: 'scores', verdict: 'pass' })
    expect(sent[1]).toEqual({ id: 5, type: 'failed', message: "task 'greeting' has no check 'missing'" })
  })

  it('scores a stored trial against its case', async () => {
    const stored = { output: { greeting: 'hi' }, trace: [] } as unknown as Trial
    const testCase = caseSchema.parse({ id: 'a', input: 'hi', expected: { greeting: 'hello' } })
    await handle({ id: 3, type: 'score', task: 'greeting', trial: stored, case: testCase })
    expect(sent[0]).toEqual({
      id: 3,
      type: 'scores',
      scores: [{ name: 'greeting', pass: false, source: { kind: 'code' } }],
      verdict: 'fail'
    })
  })
})

describe('createHost with an environment', () => {
  const disposed: string[] = []
  const callRefund = (ctx: TrialContext<unknown>) =>
    (
      (ctx.tools as Record<string, unknown>)['refund'] as {
        execute: (input: unknown, options: unknown) => Promise<unknown>
      }
    ).execute({ id: 'A-1' }, { toolCallId: 't', messages: [] })
  const refund = fromFunction<unknown, unknown>(async (ctx) => {
    try {
      await callRefund(ctx)
    } catch {
      await callRefund(ctx)
    }
    return { done: true }
  })
  const crashes = fromFunction<unknown, unknown>(async (ctx) => {
    await callRefund(ctx)
    throw new Error('agent crashed')
  })
  const environmentConfig = (setupFails = false): EngramConfig => ({
    tasks: [
      task({
        name: 'refunds',
        case: caseSchema,
        output: z.unknown(),
        suites: [],
        subjects: { refund, crashes },
        setup: (fixtures, ctx) => {
          if (setupFails) {
            throw new Error('no database')
          }
          const orders = new Map(Object.entries((fixtures?.['orders'] ?? {}) as Record<string, string>))
          return {
            tools: {
              refund: tool({
                inputSchema: z.object({ id: z.string() }),
                execute: async ({ id }) => {
                  orders.set(id, `refunded at ${ctx.now()}`)
                  return { ok: true }
                }
              })
            },
            snapshot: () => Object.fromEntries(orders),
            dispose: () => {
              disposed.push(String(ctx.seed))
            }
          }
        },
        checks: () => []
      }),
      task({ name: 'plain', case: caseSchema, output: z.unknown(), suites: [], subjects: { refund }, checks: () => [] })
    ]
  })

  const runTrial = async (configured: EngramConfig, extra: Record<string, unknown>) => {
    const responses: Response[] = []
    await createHost(configured, join(root, 'engram.config.ts'), (response) => responses.push(response))({
      id: 1,
      type: 'trial',
      task: 'refunds',
      subject: 'refund',
      input: 'refund A-1',
      fixtures: { orders: { 'A-1': 'open' } },
      seed: 3,
      timeoutMs: 1000,
      ...extra
    } as Request)
    return responses
  }

  beforeEach(() => {
    disposed.length = 0
  })

  it('passes env tools to the subject and stores initial and final snapshots', async () => {
    const responses = await runTrial(environmentConfig(), {})
    expect(responses.map((response) => response.type)).toEqual(['snapshot', 'audit', 'snapshot', 'result'])
    expect(responses[0]).toMatchObject({ name: 'initial', value: { 'A-1': 'open' } })
    expect(responses[1]).toMatchObject({ record: { id: 'env:refund:1', op: 'refund', output: { ok: true } } })
    expect(responses[2]).toMatchObject({ name: 'final', value: { 'A-1': 'refunded at 1735689600000' } })
    expect(responses[3]).toMatchObject({ status: 'ok' })
    expect(disposed).toEqual(['3'])
  })

  it('streams injected faults and keeps the trial in n', async () => {
    const responses = await runTrial(environmentConfig(), { faults: [{ tool: 'refund', call: 1, throw: 'timeout' }] })
    expect(responses.find((response) => response.type === 'fault')).toEqual({
      id: 1,
      type: 'fault',
      fault: { tool: 'refund', call: 1, kind: 'throw', auditId: 'env:refund:1' }
    })
    expect(responses.at(-1)).toMatchObject({ type: 'result', status: 'ok' })
  })

  it('takes the final snapshot and disposes when the subject fails', async () => {
    const responses = await runTrial(environmentConfig(), {
      subject: 'crashes',
      faults: [{ tool: 'refund', call: 1, throw: 'timeout' }]
    })
    expect(responses.filter((response) => response.type === 'snapshot').map((response) => response.name)).toEqual([
      'initial',
      'final'
    ])
    expect(responses.at(-1)).toMatchObject({ type: 'result', status: 'error', error: 'timeout' })
    expect(disposed).toEqual(['3'])
  })

  it('reports a failing setup as an infra error', async () => {
    const responses = await runTrial(environmentConfig(true), {})
    expect(responses).toEqual([
      {
        id: 1,
        type: 'result',
        status: 'infra_error',
        stopReason: 'crash',
        turns: [],
        retries: 0,
        costUsd: 0,
        error: 'environment setup failed: no database'
      }
    ])
  })

  it('fails the request when faults cannot be injected', async () => {
    const unknownTool = await runTrial(environmentConfig(), { faults: [{ tool: 'delete', call: 1, throw: 'x' }] })
    expect(unknownTool).toEqual([
      { id: 1, type: 'failed', message: 'faults name tools the environment does not have: delete' }
    ])
    expect(disposed).toEqual(['3'])
    const noSetup = await runTrial(environmentConfig(), { task: 'plain', faults: [{ tool: 'x', call: 1, throw: 'x' }] })
    expect(noSetup).toEqual([
      { id: 1, type: 'failed', message: "task 'plain' has cases with faults but no setup to inject them into" }
    ])
  })
})

describe('createHost with conversations', () => {
  const chat: Subject<unknown, unknown> = {
    start: async (ctx) => ({
      send: async (message) => {
        ctx.record({ id: `reply-${String(message)}`, kind: 'event', name: 'reply', startMs: 0, endMs: 1 })
        return { output: `echo ${String(message)}`, done: message === 'bye' }
      },
      close: async () => {}
    })
  }
  const scriptedUser = (messages: (string | Error | undefined)[]): SimulatedUser => ({
    describe: () => ({ model: 'mock:user', prompt: 'test' }),
    next: async () => {
      const next = messages.shift()
      if (next instanceof Error) {
        throw next
      }
      return next
    }
  })
  const conversationConfig = (user?: SimulatedUser, models?: EngramConfig['models']): EngramConfig => ({
    ...(models === undefined ? {} : { models }),
    prices: { 'mock:user': { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } },
    tasks: [
      task({
        name: 'chat',
        case: caseSchema,
        output: z.string(),
        suites: [],
        subjects: { chat },
        ...(user === undefined ? {} : { user }),
        checks: () => []
      })
    ]
  })
  const converse = async (configured: EngramConfig, scenario: Record<string, unknown>) => {
    const responses: Response[] = []
    await createHost(configured, join(root, 'engram.config.ts'), (response) => responses.push(response))({
      id: 1,
      type: 'trial',
      task: 'chat',
      subject: 'chat',
      input: 'hi',
      scenario,
      seed: 1,
      timeoutMs: 1000
    } as Request)
    return { responses, result: responses.at(-1) as Extract<Response, { type: 'result' }> }
  }

  it('runs the script turn by turn and stamps spans with the turn', async () => {
    const { responses, result } = await converse(conversationConfig(), { script: ['a', 'b'], maxTurns: 5 })
    expect(result).toMatchObject({ status: 'ok', stopReason: 'done', output: 'echo b' })
    expect(result.turns).toEqual([
      { index: 0, user: 'hi', reply: 'echo hi' },
      { index: 1, user: 'a', reply: 'echo a' },
      { index: 2, user: 'b', reply: 'echo b' }
    ])
    expect(responses.flatMap((response) => (response.type === 'span' ? [response.span.turn] : []))).toEqual([0, 1, 2])
  })

  it('ends at max turns and when the subject is done', async () => {
    expect((await converse(conversationConfig(), { script: ['a', 'b'], maxTurns: 2 })).result).toMatchObject({
      stopReason: 'max_turns',
      turns: [{ user: 'hi' }, { user: 'a' }]
    })
    expect((await converse(conversationConfig(), { script: ['a'], maxTurns: 2 })).result).toMatchObject({
      stopReason: 'done'
    })
    expect((await converse(conversationConfig(), { script: ['bye', 'never'], maxTurns: 5 })).result).toMatchObject({
      stopReason: 'done',
      turns: [{ user: 'hi' }, { user: 'bye' }]
    })
  })

  it('continues with the simulated user after the script until it stops', async () => {
    const { result } = await converse(conversationConfig(scriptedUser(['from user', undefined])), {
      instructions: 'say things',
      script: ['scripted'],
      maxTurns: 5
    })
    expect(result.turns.map((turn) => turn.user)).toEqual(['hi', 'scripted', 'from user'])
    expect(result.stopReason).toBe('done')
  })

  it('reports a failing simulated user as sim_error and keeps the turns so far', async () => {
    const { result } = await converse(conversationConfig(scriptedUser([new Error('model overloaded')])), {
      instructions: 'say things',
      maxTurns: 5
    })
    expect(result).toMatchObject({
      status: 'sim_error',
      stopReason: 'crash',
      error: 'simulated user failed: model overloaded',
      turns: [{ user: 'hi', reply: 'echo hi' }]
    })
  })

  it('records simulator calls as user spans with their own cost', async () => {
    const models = experimental_createProviderRegistry({
      mock: customProvider({
        languageModels: {
          user: new MockLanguageModelV4({
            doGenerate: async () => ({
              content: [{ type: 'text' as const, text: `done ${stopToken}` }],
              finishReason: { unified: 'stop', raw: 'stop' } as const,
              usage: {
                inputTokens: { total: 1_000_000, noCache: 1_000_000, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 0, text: 0, reasoning: 0 }
              },
              warnings: []
            })
          })
        }
      })
    })
    const { responses, result } = await converse(conversationConfig(simulatedUser({ model: 'mock:user' }), models), {
      instructions: 'say things',
      maxTurns: 5
    })
    expect(responses.find((response) => response.type === 'span' && response.span.kind === 'user')).toMatchObject({
      span: { kind: 'user', name: 'mock:user', turn: 1 }
    })
    expect(result).toMatchObject({ status: 'ok', stopReason: 'done', costUsd: 0, simulatorCostUsd: 1 })
  })

  it('describes the simulated user and fails scenarios that need one', async () => {
    const responses: Response[] = []
    await createHost(conversationConfig(scriptedUser([])), join(root, 'engram.config.ts'), (response) =>
      responses.push(response)
    )({ id: 1, type: 'describe' })
    expect(responses[0]).toMatchObject({ tasks: [{ simulator: { model: 'mock:user', prompt: 'test' } }] })
    expect((await converse(conversationConfig(), { instructions: 'x', maxTurns: 2 })).responses).toEqual([
      { id: 1, type: 'failed', message: "task 'chat' has cases with scenario instructions but no simulated user" }
    ])
  })
})
