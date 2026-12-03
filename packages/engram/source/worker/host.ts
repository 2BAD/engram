import { type LanguageModelMiddleware, wrapLanguageModel } from 'ai'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { Case } from '~/case.ts'
import type { AnyTask, EngramConfig } from '~/config.ts'
import { describedConfig } from '~/system-config.ts'
import { createCompactor, createRecorder, isInfraError } from '~/model.ts'
import { type Acquire, limitMiddleware } from '~/limiter.ts'
import { costOf } from '~/pricing.ts'
import { orderChecks, scoreTrial, trialVerdict } from '~/scoring.ts'
import { loadSuite, type Suite } from '~/suite.ts'
import { type Environment, trialClock, wrapTools } from '~/environment.ts'
import type { TrialContext } from '~/subject.ts'
import type { ScoreContext } from '~/task.ts'
import type { SimulatedUser } from '~/simulator.ts'
import type { Span, Trial } from '~/trial.ts'
import { findNonJson } from '~/worker/json-value.ts'
import type { Request, Response, TaskInfo, TrialEvent, TrialRequest, TrialResult } from '~/worker/protocol.ts'

type TrialEventBody = TrialEvent extends infer E ? (E extends { id: number } ? Omit<E, 'id'> : never) : never

const labelMismatches = (task: AnyTask, suites: Suite<Case>[]): string[] => {
  const cases = suites.flatMap((suite) => suite.cases)
  const unkeyed = cases
    .filter(
      ({ expected }) =>
        expected !== undefined && (expected === null || typeof expected !== 'object' || Array.isArray(expected))
    )
    .map((testCase) => testCase.id)
  if (unkeyed.length === 0) {
    return []
  }
  return (task.checks as AnyTask['checks'])
    .filter((check) => check.expectedKey !== undefined)
    .map(
      (check) =>
        `check '${check.name}' reads expected.${check.expectedKey}, but the expected value of these cases is not an object: ${unkeyed.join(', ')}`
    )
}

const describeTask = (task: AnyTask): TaskInfo => ({
  name: task.name,
  suites: task.suites.map((suite) => (typeof suite === 'string' ? suite : suite.name)),
  subjects: Object.fromEntries(
    Object.entries(task.subjects).map(([name, subject]) => [name, describedConfig(subject.describe?.() ?? {})])
  ),
  checks: orderChecks(task.checks).map((check) => ({
    name: check.name,
    version: check.version ?? '1',
    ...(check.group === undefined ? {} : { group: check.group }),
    required: check.required ?? typeof check.target !== 'object',
    needs: check.needs ?? []
  })),
  crossTables: task.crossTables ?? [],
  ...(task.user === undefined ? {} : { simulator: task.user.describe() })
})

const languageModel = (config: EngramConfig, id: string, acquire?: Acquire, middleware?: LanguageModelMiddleware) => {
  if (config.models === undefined) {
    throw new Error('using a model needs models in engram.config.ts')
  }
  const raw = config.models.languageModel(id as `${string}:${string}`)
  const model = middleware === undefined ? raw : wrapLanguageModel({ model: raw, middleware })
  const limit = config.concurrency?.[id]
  return limit === undefined || acquire === undefined
    ? model
    : wrapLanguageModel({ model, middleware: limitMiddleware(id, limit, acquire) })
}

const trialCost = (config: EngramConfig, spans: Span[], kind: 'model' | 'user'): number | undefined => {
  let total = 0
  for (const span of spans) {
    if (span.kind !== kind || span.usage === undefined) {
      continue
    }
    const cost = costOf(config.prices?.[span.name], span.usage)
    if (cost === undefined) {
      return undefined
    }
    total += cost
  }
  return total
}

const createScoreContext = (config: EngramConfig, configPath: string, acquire?: Acquire): ScoreContext => {
  const cacheDir = join(dirname(configPath), '.cache', 'judge')
  return {
    model: (id) => languageModel(config, id, acquire),
    decisionModel: (id) => {
      if (config.models === undefined || !('decisionModel' in config.models)) {
        throw new Error('classifiers need models from experimental_createProviderRegistry in engram.config.ts')
      }
      return config.models.decisionModel(id as `${string}:${string}`)
    },
    cost: (id, usage) => costOf(config.prices?.[id], usage),
    cache: {
      get: async (key) => {
        try {
          return JSON.parse(await readFile(join(cacheDir, `${key}.json`), 'utf8')) as unknown
        } catch {
          return undefined
        }
      },
      set: async (key, value) => {
        await mkdir(cacheDir, { recursive: true })
        await writeFile(join(cacheDir, `${key}.json`), JSON.stringify(value))
      }
    }
  }
}

const failure = (status: Exclude<TrialResult['status'], 'ok'>, error: string, retries: number): TrialResult => ({
  status,
  stopReason: 'crash',
  turns: [],
  retries,
  error
})

const runTrial = async (
  config: EngramConfig,
  task: AnyTask,
  request: TrialRequest,
  emit: (event: TrialEventBody) => void,
  acquire?: Acquire
): Promise<TrialResult> => {
  let turn: number | undefined = request.scenario === undefined ? undefined : 0
  const compact = createCompactor()
  const record = (span: Span): void =>
    emit({ type: 'span', span: compact(turn === undefined || span.turn !== undefined ? span : { ...span, turn }) })
  const subject = task.subjects[request.subject]
  if (subject === undefined) {
    throw new Error(`task '${task.name}' has no subject '${request.subject}'`)
  }
  if (task.setup === undefined && (request.faults?.length ?? 0) > 0) {
    throw new Error(`task '${task.name}' has cases with faults but no setup to inject them into`)
  }
  if (task.user === undefined && request.scenario?.instructions !== undefined) {
    throw new Error(`task '${task.name}' has cases with scenario instructions but no simulated user`)
  }
  const controller = new AbortController()
  let stopped = false
  const recorder = createRecorder(record)
  const userRecorder = createRecorder(record, 'user')
  const simulator = (instructions: string, turns: Trial['turns']) =>
    (task.user as SimulatedUser).next({
      instructions,
      turns,
      signal: controller.signal,
      model: (id) => languageModel(config, id, acquire, userRecorder.middlewareFor(id))
    })
  const ctx: TrialContext<unknown> = {
    input: request.input,
    ...(request.fixtures === undefined ? {} : { fixtures: request.fixtures }),
    seed: request.seed,
    ...trialClock(request.seed),
    signal: controller.signal,
    model: (id) => languageModel(config, id, acquire, recorder.middlewareFor(id)),
    record,
    audit: (auditRecord) => emit({ type: 'audit', record: auditRecord }),
    snapshot: (name, value) => emit({ type: 'snapshot', name, value }),
    stop: (reason) => {
      stopped = true
      record({
        id: `stop-${Date.now()}`,
        kind: 'event',
        name: 'stop',
        startMs: Date.now(),
        endMs: Date.now(),
        output: reason
      })
    }
  }

  let environment: Environment | undefined
  try {
    environment = await task.setup?.(request.fixtures, ctx)
  } catch (error) {
    return failure('infra_error', `environment setup failed: ${(error as Error).message}`, 0)
  }
  if (environment !== undefined) {
    try {
      ctx.tools = wrapTools(environment.tools, request.faults ?? [], ctx.audit, (fault) =>
        emit({ type: 'fault', fault })
      )
    } catch (error) {
      await environment.dispose?.()
      throw error
    }
    try {
      if (environment.snapshot !== undefined) {
        ctx.snapshot('initial', await environment.snapshot())
      }
    } catch (error) {
      await environment.dispose?.()
      return failure('infra_error', `environment snapshot failed: ${(error as Error).message}`, 0)
    }
  }

  const scenario = request.scenario
  const runSubject = async (): Promise<TrialResult> => {
    const timer = setTimeout(() => controller.abort(new Error('trial timed out')), request.timeoutMs)
    const turns: Trial['turns'] = []
    const partial = (status: Exclude<TrialResult['status'], 'ok'>, error: string): TrialResult => ({
      ...failure(status, error, recorder.retries()),
      stopReason: stopped ? 'stopped' : 'crash',
      turns
    })
    try {
      const session = await subject.start(ctx)
      try {
        let message: unknown = request.input
        while (true) {
          const reply = await session.send(message)
          const parsed = task.output.safeParse(reply.output)
          if (!parsed.success) {
            return partial('error', `output does not match the task output schema: ${z.prettifyError(parsed.error)}`)
          }
          const problem = findNonJson(reply.output)
          if (problem !== undefined) {
            return partial('error', `output is not plain JSON: ${problem}`)
          }
          turns.push({ index: turns.length, user: message, reply: reply.output })
          const ended = (stopReason: TrialResult['stopReason']): TrialResult => ({
            status: 'ok',
            output: reply.output,
            stopReason,
            retries: recorder.retries(),
            turns
          })
          if (stopped) {
            return ended('stopped')
          }
          if (reply.done === true || scenario === undefined) {
            return ended('done')
          }
          const scripted = scenario.script?.[turns.length - 1]
          const { instructions } = scenario
          if (scripted === undefined && instructions === undefined) {
            return ended('done')
          }
          if (turns.length >= scenario.maxTurns) {
            return ended('max_turns')
          }
          turn = turns.length
          if (scripted !== undefined || instructions === undefined) {
            message = scripted
            continue
          }
          let next: string | undefined
          try {
            next = await simulator(instructions, turns)
          } catch (error) {
            return partial('sim_error', `simulated user failed: ${(error as Error).message}`)
          }
          if (next === undefined) {
            return ended('done')
          }
          message = next
        }
      } finally {
        await session.close()
      }
    } catch (error) {
      return partial(isInfraError(error) ? 'infra_error' : 'error', (error as Error).message)
    } finally {
      clearTimeout(timer)
    }
  }

  const result = await runSubject()
  if (environment === undefined) {
    return result
  }
  try {
    try {
      if (environment.snapshot !== undefined) {
        ctx.snapshot('final', await environment.snapshot())
      }
    } finally {
      await environment.dispose?.()
    }
    return result
  } catch (error) {
    return failure('infra_error', `environment teardown failed: ${(error as Error).message}`, result.retries)
  }
}

export const createHost = (
  config: EngramConfig,
  configPath: string,
  send: (response: Response) => void,
  acquire?: Acquire
) => {
  const scoreContext = createScoreContext(config, configPath, acquire)
  const findTask = (name: string): AnyTask => {
    const task = config.tasks.find((candidate) => candidate.name === name)
    if (task === undefined) {
      throw new Error(`unknown task '${name}'`)
    }
    return task
  }

  const handle = async (request: Request): Promise<Response> => {
    switch (request.type) {
      case 'describe': {
        return { id: request.id, type: 'described', tasks: config.tasks.map(describeTask) }
      }
      case 'cases': {
        const task = findTask(request.task)
        const suites = await Promise.all(
          task.suites.map((suite) => loadSuite<Case>(suite, task.case, dirname(configPath)))
        )
        const problems = labelMismatches(task, suites)
        if (problems.length > 0) {
          throw new Error(`task '${task.name}': ${problems.join('; ')}`)
        }
        return { id: request.id, type: 'cases', suites }
      }
      case 'trial': {
        const spans: Span[] = []
        const result = await runTrial(
          config,
          findTask(request.task),
          request,
          (event) => {
            if (event.type === 'span') {
              spans.push(event.span)
            }
            send({ id: request.id, ...event } as Response)
          },
          acquire
        )
        const costUsd = trialCost(config, spans, 'model')
        const simulatorCostUsd = spans.some((span) => span.kind === 'user')
          ? trialCost(config, spans, 'user')
          : undefined
        return {
          id: request.id,
          type: 'result',
          ...result,
          ...(costUsd === undefined ? {} : { costUsd }),
          ...(simulatorCostUsd === undefined ? {} : { simulatorCostUsd })
        }
      }
      case 'evaluate': {
        const task = findTask(request.task)
        const check = task.checks.find((candidate) => candidate.name === request.check)
        if (check === undefined) {
          throw new Error(`task '${task.name}' has no check '${request.check}'`)
        }
        const single = [{ ...check, needs: [] }]
        const scores = await scoreTrial(single, request.trial, request.case, scoreContext)
        return { id: request.id, type: 'scores', scores, verdict: trialVerdict(single, scores) }
      }
      case 'score': {
        const task = findTask(request.task)
        const scores = await scoreTrial(task.checks, request.trial, request.case, scoreContext)
        return { id: request.id, type: 'scores', scores, verdict: trialVerdict(task.checks, scores, task.passWhen) }
      }
    }
  }

  return async (request: Request): Promise<void> => {
    try {
      send(await handle(request))
    } catch (error) {
      send({ id: request.id, type: 'failed', message: (error as Error).message })
    }
  }
}
