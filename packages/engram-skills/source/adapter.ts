import type { Span, TrialContext, Usage } from '@2bad/engram'

type Block = { type: string; id?: string; name?: string; input?: unknown; text?: string }
type ResultBlock = { type: string; tool_use_id?: string; content?: unknown; is_error?: boolean }
type RawUsage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}
type ModelUsage = {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
}

export type AgentMessage =
  | { type: 'assistant'; message: { id: string; model: string; content: Block[]; usage?: RawUsage } }
  | { type: 'user'; isSynthetic?: boolean; message: { content: string | ResultBlock[] } }
  | { type: 'result'; subtype: string; result?: string; modelUsage?: Record<string, ModelUsage> }
  | { type: string }

export type AgentOutcome = { text: string; loadedSkills: string[]; decision?: string; finished: boolean }

const provider = 'anthropic'

const toUsage = (usage: RawUsage | undefined): Usage => ({
  input: usage?.input_tokens ?? 0,
  output: usage?.output_tokens ?? 0,
  cacheRead: usage?.cache_read_input_tokens ?? 0,
  cacheWrite: usage?.cache_creation_input_tokens ?? 0
})

export const createAdapter = <Input>(ctx: TrialContext<Input>) => {
  const models = new Map<string, Span & { raw?: RawUsage }>()
  const tools = new Map<string, Span>()
  const loaded: string[] = []
  const text: string[] = []
  let decision: string | undefined
  let result: Extract<AgentMessage, { type: 'result' }> | undefined

  const decide = (value: string): boolean => {
    if (decision !== undefined) {
      return false
    }
    decision = value
    return true
  }

  const assistant = (message: Extract<AgentMessage, { type: 'assistant' }>['message']): boolean => {
    const now = Date.now()
    const span = models.get(message.id) ?? {
      id: message.id,
      kind: 'model' as const,
      name: `${provider}:${message.model}`,
      startMs: now,
      endMs: now
    }
    span.endMs = now
    if (message.usage !== undefined) {
      span.raw = message.usage
    }
    models.set(message.id, span)
    let decided = false
    for (const block of message.content) {
      if (block.type === 'text' && block.text !== undefined) {
        text.push(block.text)
        decided = decide('none') || decided
      } else if (block.type === 'tool_use' && block.id !== undefined) {
        const skill =
          block.name === 'Skill' ? String((block.input as { skill?: unknown } | undefined)?.skill) : undefined
        if (skill !== undefined) {
          loaded.push(skill)
          decided = decide(skill) || decided
        }
        tools.set(block.id, {
          id: block.id,
          parentId: message.id,
          kind: skill === undefined ? 'tool' : 'component',
          name: skill ?? block.name ?? 'tool',
          startMs: now,
          endMs: now,
          input: skill === undefined ? block.input : (block.input as { args?: unknown } | undefined)?.args
        })
      }
    }
    return decided
  }

  const user = (content: string | ResultBlock[]): void => {
    if (typeof content === 'string') {
      return
    }
    for (const block of content) {
      const span =
        block.type === 'tool_result' && block.tool_use_id !== undefined ? tools.get(block.tool_use_id) : undefined
      if (span !== undefined) {
        span.endMs = Date.now()
        span.output = block.content
        if (block.is_error === true) {
          span.error = typeof block.content === 'string' ? block.content : 'tool error'
        }
      }
    }
  }

  return {
    forced: (skill: string): void => {
      loaded.push(skill)
      const now = Date.now()
      tools.set(`forced-${skill}`, {
        id: `forced-${skill}`,
        kind: 'component',
        name: skill,
        startMs: now,
        endMs: now,
        input: { forced: true }
      })
    },
    handle: (message: AgentMessage): boolean => {
      if (message.type === 'assistant' && 'message' in message) {
        return assistant(message.message as Extract<AgentMessage, { type: 'assistant' }>['message'])
      }
      if (message.type === 'system' && 'claude_code_version' in message) {
        const now = Date.now()
        ctx.record({
          id: 'init',
          kind: 'event',
          name: 'init',
          startMs: now,
          endMs: now,
          output: { claudeCodeVersion: message.claude_code_version }
        })
      } else if (message.type === 'user' && 'message' in message) {
        user((message.message as { content: string | ResultBlock[] }).content)
      } else if (message.type === 'result') {
        result = message as Extract<AgentMessage, { type: 'result' }>
      }
      return false
    },
    finish: (): AgentOutcome => {
      const final = result
      for (const { raw, ...span } of models.values()) {
        ctx.record(final?.modelUsage === undefined ? { ...span, usage: toUsage(raw) } : span)
      }
      for (const [model, usage] of Object.entries(final?.modelUsage ?? {})) {
        const now = Date.now()
        ctx.record({
          id: `usage-${model}`,
          kind: 'model',
          name: `${provider}:${model}`,
          startMs: now,
          endMs: now,
          usage: {
            input: usage.inputTokens,
            output: usage.outputTokens,
            cacheRead: usage.cacheReadInputTokens,
            cacheWrite: usage.cacheCreationInputTokens
          }
        })
      }
      for (const span of tools.values()) {
        ctx.record(span)
      }
      return {
        text: final?.result ?? text.join('\n'),
        loadedSkills: loaded,
        ...(decision === undefined ? {} : { decision }),
        finished: final !== undefined
      }
    }
  }
}
