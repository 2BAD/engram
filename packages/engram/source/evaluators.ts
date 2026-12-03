import { experimental_decide, generateText, Output } from 'ai'
import { z } from 'zod'
import type { Case } from '~/case.ts'
import { contentHash } from '~/hash.ts'
import { fromResultUsage } from '~/model.ts'
import type { Score } from '~/score.ts'
import { isRequired } from '~/scoring.ts'
import type { Check, ScoreContext, TypedTrial } from '~/task.ts'
import type { Span, Trial } from '~/trial.ts'

type CheckOptions = Pick<Check<Case, unknown>, 'group' | 'required' | 'needs' | 'version'>

const optional = (options: CheckOptions): CheckOptions => ({
  ...(options.group === undefined ? {} : { group: options.group }),
  ...(options.required === undefined ? {} : { required: options.required }),
  ...(options.needs === undefined ? {} : { needs: options.needs }),
  ...(options.version === undefined ? {} : { version: options.version })
})

type Verdict = { reasoning: string; verdict: string; costUsd?: number }

const judgeTemplate = 'judge-v1'

const judgeSystem = (rubric: string, labels: string[]): string =>
  [
    'You are an evaluator. Judge the material against one criterion.',
    '',
    'Criterion:',
    rubric,
    '',
    `Give your reasoning first, then a verdict. The verdict must be one of: ${labels.join(', ')}.`
  ].join('\n')

const callJudge = async (
  ctx: ScoreContext,
  model: string,
  system: string,
  prompt: string,
  labels: string[]
): Promise<Verdict & { cached: boolean }> => {
  const key = contentHash({ template: judgeTemplate, model, system, prompt, labels })
  const cached = (await ctx.cache.get(key)) as Verdict | undefined
  if (cached !== undefined) {
    return { ...cached, cached: true }
  }
  const schema = z.object({ reasoning: z.string(), verdict: z.enum(labels as [string, ...string[]]) })
  const result = await generateText({ model: ctx.model(model), system, prompt, output: Output.object({ schema }) })
  const costUsd = ctx.cost(model, fromResultUsage(result.totalUsage))
  const verdict: Verdict = { ...result.output, ...(costUsd === undefined ? {} : { costUsd }) }
  await ctx.cache.set(key, verdict)
  return { ...verdict, cached: false }
}

export type JudgeOptions<C extends Case, Output> = CheckOptions & {
  name: string
  model: string
  rubric: string | ((testCase: C) => string | undefined)
  labels?: string[]
  passLabels?: string[]
  view?: (trial: TypedTrial<Output>, testCase: C) => unknown
  spans?: { filter: (span: Span) => boolean; view?: (span: Span, trial: TypedTrial<Output>, testCase: C) => unknown }
  turns?: { view?: (turn: Trial['turns'][number], trial: TypedTrial<Output>, testCase: C) => unknown }
}

export const judge = <C extends Case, Output>(options: JudgeOptions<C, Output>): Check<C, Output> => {
  const labels = options.labels ?? ['pass', 'fail']
  const passLabels = options.passLabels ?? (options.labels === undefined ? ['pass'] : undefined)
  const source = (verdict: Verdict & { cached: boolean }): Score['source'] => ({
    kind: 'judge',
    model: options.model,
    cached: verdict.cached,
    ...(verdict.costUsd === undefined ? {} : { costUsd: verdict.costUsd })
  })

  const score = async (ctx: ScoreContext, rubric: string, view: unknown, extra: Partial<Score>): Promise<Score> => {
    try {
      const verdict = await callJudge(
        ctx,
        options.model,
        judgeSystem(rubric, labels),
        `Material to judge:\n${JSON.stringify(view, null, 2)}`,
        labels
      )
      return {
        name: options.name,
        label: verdict.verdict,
        ...(passLabels === undefined ? {} : { pass: passLabels.includes(verdict.verdict) }),
        reasoning: verdict.reasoning,
        source: source(verdict),
        ...extra
      }
    } catch (error) {
      return {
        name: options.name,
        error: (error as Error).message,
        source: { kind: 'judge', model: options.model },
        ...extra
      }
    }
  }

  return {
    name: options.name,
    ...optional(options),
    required: options.required ?? false,
    ...(options.spans === undefined ? {} : { target: { spans: options.spans.filter } }),
    run: async (trial, testCase, ctx) => {
      const rubric = typeof options.rubric === 'string' ? options.rubric : options.rubric(testCase)
      if (rubric === undefined) {
        return [
          {
            name: options.name,
            skipped: true,
            reasoning: 'no rubric for this case',
            source: { kind: 'judge', model: options.model }
          }
        ]
      }
      const turns = options.turns
      if (turns !== undefined) {
        return Promise.all(
          trial.turns.map((turn) =>
            score(ctx, rubric, turns.view?.(turn, trial, testCase) ?? turn, { target: { turn: turn.index } })
          )
        )
      }
      const spans = options.spans
      if (spans === undefined) {
        const view = options.view?.(trial, testCase) ?? { input: testCase.input, output: trial.output }
        return [await score(ctx, rubric, view, {})]
      }
      const matching = trial.trace.filter(spans.filter)
      return Promise.all(
        matching.map((span) =>
          score(ctx, rubric, spans.view?.(span, trial, testCase) ?? span, {
            target: { spanId: span.id },
            evidence: { spanIds: [span.id] }
          })
        )
      )
    }
  }
}

export type ClassifierOptions<C extends Case, Output> = CheckOptions & {
  name: string
  model: string
  labels: Record<string, string | null>
  instructions?: string
  passLabels?: string[]
  view?: (trial: TypedTrial<Output>, testCase: C) => unknown
}

type Decision = { label: string; probs?: Record<string, number>; costUsd?: number }

export const classifier = <C extends Case, Output>(options: ClassifierOptions<C, Output>): Check<C, Output> => ({
  name: options.name,
  ...optional(options),
  required: options.required ?? false,
  run: async (trial, testCase, ctx) => {
    const view = options.view?.(trial, testCase) ?? { input: testCase.input, output: trial.output }
    const state = JSON.stringify(view)
    const key = contentHash({
      template: 'classifier-v1',
      model: options.model,
      state,
      labels: options.labels,
      instructions: options.instructions ?? null
    })
    let decision = (await ctx.cache.get(key)) as Decision | undefined
    const cached = decision !== undefined
    try {
      if (decision === undefined) {
        const result = await experimental_decide({
          model: ctx.decisionModel(options.model),
          state,
          questions: {
            verdict: {
              type: 'choice',
              criteria: options.labels,
              ...(options.instructions === undefined ? {} : { instructions: options.instructions })
            }
          }
        })
        const answer = result.answers.verdict
        const costUsd = ctx.cost(options.model, {
          input: result.usage.inputTokens ?? 0,
          output: result.usage.outputTokens ?? 0,
          cacheRead: 0,
          cacheWrite: 0
        })
        decision = {
          label: answer.choice,
          ...(answer.probabilities === undefined ? {} : { probs: answer.probabilities as Record<string, number> }),
          ...(costUsd === undefined ? {} : { costUsd })
        }
        await ctx.cache.set(key, decision)
      }
    } catch (error) {
      return [
        { name: options.name, error: (error as Error).message, source: { kind: 'classifier', model: options.model } }
      ]
    }
    const confidence = decision.probs?.[decision.label]
    return [
      {
        name: options.name,
        label: decision.label,
        ...(decision.probs === undefined ? {} : { probs: decision.probs }),
        ...(confidence === undefined ? {} : { confidence }),
        ...(options.passLabels === undefined ? {} : { pass: options.passLabels.includes(decision.label) }),
        source: {
          kind: 'classifier',
          model: options.model,
          cached,
          ...(decision.costUsd === undefined ? {} : { costUsd: decision.costUsd })
        }
      }
    ]
  }
})

const totalCost = (scores: Score[]): number | undefined => {
  const costs = scores.map((score) => score.source.costUsd).filter((cost) => cost !== undefined)
  return costs.length === 0 ? undefined : costs.reduce((sum, cost) => sum + cost, 0)
}

export type EnsembleRule = 'majority' | 'all' | 'any'

export const ensemble = <C extends Case, Output>(
  options: CheckOptions & { name: string; rule: EnsembleRule },
  checks: Check<C, Output>[]
): Check<C, Output> => ({
  name: options.name,
  ...optional(options),
  required: options.required ?? checks.every(isRequired),
  run: async (trial, testCase, ctx) => {
    const parts = (await Promise.all(checks.map(async (check) => (await check.run(trial, testCase, ctx))[0]))).filter(
      (score) => score !== undefined
    )
    const decided = parts.filter(
      (score) => score.skipped !== true && score.error === undefined && score.pass !== undefined
    )
    if (decided.length === 0) {
      return [
        {
          name: options.name,
          skipped: true,
          reasoning: 'no member produced a verdict',
          parts,
          source: { kind: 'code' }
        }
      ]
    }
    const passes = decided.filter((score) => score.pass === true).length
    const pass =
      options.rule === 'all'
        ? passes === decided.length
        : options.rule === 'any'
          ? passes > 0
          : passes * 2 > decided.length
    const costUsd = totalCost(parts)
    return [
      {
        name: options.name,
        pass,
        value: passes / decided.length,
        parts,
        source: { kind: 'code', ...(costUsd === undefined ? {} : { costUsd }) }
      }
    ]
  }
})
