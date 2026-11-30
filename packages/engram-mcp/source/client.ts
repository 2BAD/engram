import { type ChildProcess, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export type McpServer = {
  command: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  name?: string
}

export type ToolDefinition = {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
} & Record<string, unknown>

export type CallResult = { content?: unknown[]; isError?: boolean } & Record<string, unknown>

export class McpError extends Error {
  readonly code: number
  readonly data: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = 'McpError'
    this.code = code
    this.data = data
  }
}

export type McpClient = {
  listTools: () => Promise<ToolDefinition[]>
  callTool: (name: string, args: unknown) => Promise<CallResult>
  close: () => void
}

type Message = {
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

const protocolVersion = '2025-11-25'

export const serverName = (server: McpServer): string =>
  server.name ?? [server.command, ...(server.args ?? [])].join(' ')

export const connect = async (server: McpServer): Promise<McpClient> => {
  const child: ChildProcess = spawn(server.command, server.args ?? [], {
    cwd: server.cwd,
    env: { ...process.env, ...server.env },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-2000)
  })
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  let nextId = 1
  let closed: Error | undefined

  const write = (message: Message): void => {
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }

  createInterface({ input: child.stdout as NonNullable<ChildProcess['stdout']> }).on('line', (line) => {
    let message: Message
    try {
      message = JSON.parse(line) as Message
    } catch {
      return
    }
    if (message.method !== undefined) {
      if (message.id !== undefined) {
        write(
          message.method === 'ping'
            ? { id: message.id, result: {} }
            : { id: message.id, error: { code: -32601, message: `engram does not support ${message.method}` } }
        )
      }
      return
    }
    const waiter = typeof message.id === 'number' ? pending.get(message.id) : undefined
    if (waiter === undefined) {
      return
    }
    pending.delete(message.id as number)
    if (message.error === undefined) {
      waiter.resolve(message.result)
    } else {
      waiter.reject(new McpError(message.error.code, message.error.message, message.error.data))
    }
  })

  const fail = (error: Error): void => {
    closed ??= error
    for (const waiter of pending.values()) {
      waiter.reject(closed)
    }
    pending.clear()
  }
  child.on('error', fail)
  child.on('exit', (code, signal) => {
    fail(
      new Error(
        `MCP server ${serverName(server)} exited (code ${code ?? 'none'}, signal ${signal ?? 'none'})${stderr === '' ? '' : `\n${stderr}`}`
      )
    )
  })

  const request = (method: string, params?: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (closed !== undefined) {
        reject(closed)
        return
      }
      const id = nextId++
      pending.set(id, { resolve, reject })
      write({ id, method, ...(params === undefined ? {} : { params }) })
    })

  await request('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'engram', version: '0' } })
  write({ method: 'notifications/initialized' })

  return {
    listTools: async () => {
      const tools: ToolDefinition[] = []
      let cursor: string | undefined
      do {
        const page = (await request('tools/list', cursor === undefined ? {} : { cursor })) as {
          tools: ToolDefinition[]
          nextCursor?: string
        }
        tools.push(...page.tools)
        cursor = page.nextCursor
      } while (cursor !== undefined)
      return tools
    },
    callTool: async (name, args) => (await request('tools/call', { name, arguments: args })) as CallResult,
    close: () => {
      closed ??= new Error('MCP client closed')
      child.stdin?.end()
      child.kill()
    }
  }
}
