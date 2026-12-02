import { contentHash, type Subject, type SuiteSource, type SystemConfig } from '@2bad/engram'
import { readOtlpFiles } from '~/otlp.ts'
import { type Recorded, type RecordedTrial, type RecordedTurn, recordTraces } from '~/recorded.ts'

export type FromTracesOptions<Input, Output> = {
  files: string[]
  name?: string
  sample?: number
  limit?: number
  redact?: (text: string) => string
  input?: (message: string) => Input
  output?: (reply: string) => Output
}

const redactAll = (value: unknown, redact: (text: string) => string): unknown => {
  if (typeof value === 'string') {
    return redact(value)
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactAll(item, redact))
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactAll(item, redact)]))
  }
  return value
}

const position = (key: string): number => Number.parseInt(contentHash(key).slice(0, 8), 16) / 2 ** 32

const select = (trials: RecordedTrial[], sample?: number, limit?: number): RecordedTrial[] => {
  const kept = trials
    .filter((trial) => sample === undefined || position(trial.key) < sample)
    .toSorted((left, right) => position(left.key) - position(right.key))
  return limit === undefined ? kept : kept.slice(0, limit)
}

const recordedTurns = (fixtures: Record<string, unknown> | undefined): RecordedTurn[] => {
  const trace = fixtures?.['trace'] as { turns?: RecordedTurn[] } | undefined
  if (trace?.turns === undefined) {
    throw new Error('the trace replay subject only runs cases from fromTraces')
  }
  return trace.turns
}

export const fromTraces = <Input = string, Output = string>(
  options: FromTracesOptions<Input, Output>
): { suite: SuiteSource; subject: Subject<Input, Output> } => {
  if (options.sample !== undefined && (options.sample <= 0 || options.sample > 1)) {
    throw new Error('sample is a fraction between 0 and 1')
  }
  const toInput = options.input ?? ((message: string) => message as Input)
  const toOutput = options.output ?? ((reply: string) => reply as Output)
  let loaded: Recorded | undefined
  const load = (): Recorded => {
    if (loaded === undefined) {
      const recorded = recordTraces(readOtlpFiles(options.files))
      const trials = select(recorded.trials, options.sample, options.limit)
      const redact = options.redact
      loaded =
        redact === undefined
          ? { ...recorded, trials }
          : {
              ...recorded,
              trials: trials.map((trial) => ({ ...trial, turns: redactAll(trial.turns, redact) as RecordedTurn[] })),
              config: redactAll(recorded.config, redact) as SystemConfig
            }
    }
    return loaded
  }

  return {
    suite: {
      name: options.name ?? 'traces',
      load: async () => {
        const { trials, skipped } = load()
        return {
          cases: trials.map((trial) => {
            const [first, ...later] = trial.turns
            return {
              id: trial.id,
              input: toInput(first?.user ?? ''),
              ...(later.length === 0
                ? {}
                : { scenario: { script: later.map((turn) => toInput(turn.user)), maxTurns: trial.turns.length } }),
              fixtures: { trace: { turns: trial.turns } },
              tags: ['traces'],
              origin: 'imported'
            }
          }),
          ...(Object.keys(skipped).length === 0 ? {} : { skipped })
        }
      }
    },
    subject: {
      describe: () => load().config,
      start: async (ctx) => {
        const turns = recordedTurns(ctx.fixtures)
        let next = 0
        return {
          send: async () => {
            const turn = turns[next]
            if (turn === undefined) {
              throw new Error('the recorded conversation has no more turns')
            }
            next++
            for (const span of turn.spans) {
              ctx.record(span)
            }
            if (turn.error !== undefined) {
              throw new Error(turn.error)
            }
            return { output: toOutput(turn.reply), done: next === turns.length }
          },
          close: async () => {}
        }
      }
    }
  }
}
