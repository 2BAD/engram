import type { LanguageModel, ToolSet } from 'ai'
import type { SubjectDescription } from '~/system-config.ts'
import type { AuditRecord, Span } from '~/trial.ts'

export type TrialContext<Input> = {
  input: Input
  fixtures?: Record<string, unknown>
  seed: number
  now: () => number
  id: () => string
  signal: AbortSignal
  model: (id: string) => LanguageModel
  record: (span: Span) => void
  audit: (record: AuditRecord) => void
  snapshot: (name: string, value: unknown) => void
  stop: (reason: string) => void
  tools?: ToolSet
}

export type Reply<Output> = { output: Output; done?: boolean }

export type Session<Output> = {
  send: (message: unknown) => Promise<Reply<Output>>
  close: () => Promise<void>
}

export type Subject<Input, Output> = {
  describe?: () => SubjectDescription
  start: (ctx: TrialContext<Input>) => Promise<Session<Output>>
}

export const fromFunction = <Input, Output>(
  run: (ctx: TrialContext<Input>) => Promise<Output>,
  describe?: () => SubjectDescription
): Subject<Input, Output> => ({
  ...(describe === undefined ? {} : { describe }),
  start: async (ctx) => ({
    send: async () => ({ output: await run(ctx), done: true }),
    close: async () => {}
  })
})
