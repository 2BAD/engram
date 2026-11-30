import { randomUUID } from 'node:crypto'
import type { AuditRecord, TrialContext } from '@2bad/engram'
import { dynamicTool, jsonSchema, type ToolSet } from 'ai'
import {
  type CallResult,
  connect,
  type McpClient,
  McpError,
  type McpServer,
  serverName,
  type ToolDefinition
} from '~/client.ts'
import { appendEntry, callKey, loadTape, type Recording, type Tape } from '~/recording.ts'

export type McpToolsOptions = {
  server: McpServer
  recording?: Recording
  descriptions?: Record<string, string>
}

export type McpTools = {
  tools: ToolSet
  definitions: ToolDefinition[]
  call: (name: string, args: unknown) => Promise<CallResult>
  close: () => void
}

export const withDescriptions = (
  definitions: ToolDefinition[],
  descriptions?: Record<string, string>
): ToolDefinition[] =>
  definitions.map((definition) => {
    const description = descriptions?.[definition.name]
    return description === undefined ? definition : { ...definition, description }
  })

const missResult = (key: string): CallResult => ({
  content: [{ type: 'text', text: `engram replay miss: ${key}` }],
  isError: true
})

export const mcpTools = async <Input>(ctx: TrialContext<Input>, options: McpToolsOptions): Promise<McpTools> => {
  const source = `mcp:${serverName(options.server)}`
  const recording = options.recording
  const tape: Tape | undefined = recording?.mode === 'replay' ? await loadTape(recording) : undefined
  let client: McpClient | undefined
  const live = async (): Promise<McpClient> => {
    client ??= await connect(options.server)
    return client
  }

  const definitions = tape?.definitions ?? (await (await live()).listTools())
  if (recording?.mode === 'record') {
    await appendEntry(recording.file, { kind: 'tools', definitions })
  }

  const audit = (record: Omit<AuditRecord, 'id' | 'source'>): void => ctx.audit({ id: randomUUID(), source, ...record })

  const call = async (name: string, args: unknown): Promise<CallResult> => {
    const ts = Date.now()
    const started = performance.now()
    const input = { name, arguments: args }
    const key = callKey(name, args, recording?.ignore)
    const replayed = tape?.next(key)
    if (replayed !== undefined) {
      audit({
        ts,
        op: 'tools/call',
        input,
        replayed: true,
        durationMs: performance.now() - started,
        ...(replayed.result === undefined ? {} : { output: replayed.result }),
        ...(replayed.error === undefined ? {} : { error: replayed.error.message, errorCode: replayed.error.code })
      })
      if (replayed.error !== undefined) {
        throw new McpError(replayed.error.code, replayed.error.message)
      }
      return replayed.result as CallResult
    }
    if (tape !== undefined && recording?.miss !== 'passthrough') {
      audit({ ts, op: 'replay_miss', input, replayed: true, error: `no recording for ${key}` })
      if (recording?.miss === 'stop') {
        ctx.stop(`replay miss: ${key}`)
        throw new Error(`replay miss: ${key}`)
      }
      return missResult(key)
    }
    try {
      const result = await (await live()).callTool(name, args)
      audit({ ts, op: 'tools/call', input, output: result, durationMs: performance.now() - started })
      if (recording?.mode === 'record') {
        await appendEntry(recording.file, { kind: 'call', key, tool: name, args, result })
      }
      return result
    } catch (error) {
      const code = error instanceof McpError ? error.code : undefined
      audit({
        ts,
        op: 'tools/call',
        input,
        error: (error as Error).message,
        durationMs: performance.now() - started,
        ...(code === undefined ? {} : { errorCode: code })
      })
      if (recording?.mode === 'record' && code !== undefined) {
        await appendEntry(recording.file, {
          kind: 'call',
          key,
          tool: name,
          args,
          error: { code, message: (error as Error).message }
        })
      }
      throw error
    }
  }

  const tools: ToolSet = Object.fromEntries(
    withDescriptions(definitions, options.descriptions).map((definition) => [
      definition.name,
      dynamicTool({
        description: definition.description ?? '',
        inputSchema: jsonSchema(definition.inputSchema),
        execute: (args) => call(definition.name, args)
      })
    ])
  )

  return { tools, definitions, call, close: () => client?.close() }
}
