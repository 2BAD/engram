import { contentHash, type Subject, type SystemConfig } from '@2bad/engram'
import { generateText, jsonSchema, type ToolSet, tool } from 'ai'
import type { McpServer } from '~/client.ts'
import type { Recording } from '~/recording.ts'
import { mcpTools, withDescriptions } from '~/tools.ts'

export type ToolSelection = { tool: string; args: Record<string, unknown> }

export type ToolSelectionOptions = {
  server: McpServer
  model: string
  system?: string
  descriptions?: Record<string, string>
  recording?: Recording
}

const defaultSystem = 'You help users by calling one of the available tools. Call no tool when none fits the request.'

export const approximateTokens = (value: unknown): number => Math.ceil((JSON.stringify(value) ?? '').length / 4)

export const toolSelectionSubject = (options: ToolSelectionOptions): Subject<{ request: string }, ToolSelection> => {
  const system = options.system ?? defaultSystem
  const describe = (): SystemConfig => ({
    runtime: { name: 'engram-mcp tool selection' },
    models: [{ role: 'selector', id: options.model }],
    prompts: { system },
    tools: [],
    components:
      options.descriptions === undefined
        ? []
        : [{ kind: 'tool-descriptions', name: 'overrides', hash: contentHash(options.descriptions) }],
    limits: {}
  })
  return {
    describe,
    start: async (ctx) => ({
      send: async () => {
        const server = await mcpTools(ctx, {
          server: options.server,
          ...(options.recording === undefined ? {} : { recording: { ...options.recording, miss: 'error' } })
        })
        try {
          const definitions = withDescriptions(server.definitions, options.descriptions)
          ctx.snapshot('tools/list', { definitions, approximateTokens: approximateTokens(definitions) })
          const offered: ToolSet = Object.fromEntries(
            definitions.map((definition) => [
              definition.name,
              tool({ description: definition.description ?? '', inputSchema: jsonSchema(definition.inputSchema) })
            ])
          )
          const result = await generateText({
            model: ctx.model(options.model),
            system,
            prompt: ctx.input.request,
            tools: offered,
            abortSignal: ctx.signal
          })
          const [first] = result.toolCalls
          return {
            output:
              first === undefined
                ? { tool: 'none', args: {} }
                : { tool: first.toolName, args: (first.input ?? {}) as Record<string, unknown> },
            done: true
          }
        } finally {
          server.close()
        }
      },
      close: async () => {}
    })
  }
}
