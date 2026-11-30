import type { Tool, ToolSet } from 'ai'
import type { FaultRule } from '~/case.ts'
import { contentHash } from '~/hash.ts'
import type { AuditRecord, Fault } from '~/trial.ts'

export type Environment = {
  tools: ToolSet
  snapshot?: () => unknown
  dispose?: () => Promise<void> | void
}

const epoch = Date.UTC(2025, 0, 1)

export const trialClock = (seed: number): { now: () => number; id: () => string } => {
  let ticks = 0
  let ids = 0
  return {
    now: () => epoch + 1000 * ticks++,
    id: () => contentHash([seed, ids++]).slice(0, 16)
  }
}

type Outcome = Pick<AuditRecord, 'output' | 'error'>

export const wrapTools = (
  tools: ToolSet,
  rules: FaultRule[],
  audit: (record: AuditRecord) => void,
  fault: (injected: Fault) => void
): ToolSet => {
  const unknown = rules.filter((rule) => tools[rule.tool] === undefined).map((rule) => rule.tool)
  if (unknown.length > 0) {
    throw new Error(`faults name tools the environment does not have: ${[...new Set(unknown)].join(', ')}`)
  }
  const calls = new Map<string, number>()
  const wrap = (name: string, tool: Tool): Tool => {
    const execute = tool.execute
    if (execute === undefined) {
      return tool
    }
    return {
      ...tool,
      execute: async (input: unknown, options: Parameters<typeof execute>[1]) => {
        const call = (calls.get(name) ?? 0) + 1
        calls.set(name, call)
        const id = `env:${name}:${call}`
        const ts = Date.now()
        const started = performance.now()
        const record = (outcome: Outcome): void =>
          audit({ id, source: 'env', ts, op: name, input, durationMs: performance.now() - started, ...outcome })
        const rule = rules.find(
          (candidate) => candidate.tool === name && (candidate.call === '*' || candidate.call === call)
        )
        if (rule !== undefined) {
          fault({ tool: name, call, kind: rule.throw === undefined ? 'returns' : 'throw', auditId: id })
          if (rule.throw !== undefined) {
            record({ error: rule.throw })
            throw new Error(rule.throw)
          }
          record({ output: rule.returns })
          return rule.returns
        }
        try {
          const output: unknown = await execute(input, options)
          record({ output })
          return output
        } catch (error) {
          record({ error: (error as Error).message })
          throw error
        }
      }
    } as Tool
  }
  return Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, wrap(name, tool as Tool)]))
}
