import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { AuditRecord } from '@2bad/engram'
import { callKey, type Tape } from '~/recording.ts'

type Message = {
  id?: number | string
  method?: string
  params?: { name?: string; arguments?: unknown } & Record<string, unknown>
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

type Pending = { method: string; params: unknown; ts: number; started: number }

export type ProxyOptions = {
  source: string
  tape?: Tape
  miss: 'passthrough' | 'error'
  audit: (record: AuditRecord) => void
  toAgent: (line: string) => void
  toServer: (line: string) => void
}

const parse = (line: string): Message | undefined => {
  try {
    return JSON.parse(line) as Message
  } catch {
    return undefined
  }
}

export const createProxy = (options: ProxyOptions) => {
  const pending = new Map<string, Pending>()
  const record = (fields: Omit<AuditRecord, 'id' | 'source'>): void =>
    options.audit({ id: randomUUID(), source: options.source, ...fields })

  const answered = (entry: Pending, message: Message): void =>
    record({
      ts: entry.ts,
      op: entry.method,
      input: entry.params,
      durationMs: performance.now() - entry.started,
      ...(message.result === undefined ? {} : { output: message.result }),
      ...(message.error === undefined ? {} : { error: message.error.message, errorCode: message.error.code })
    })

  const replay = (message: Message): boolean => {
    if (options.tape === undefined || message.method !== 'tools/call' || message.id === undefined) {
      return false
    }
    const name = String(message.params?.name)
    const key = callKey(name, message.params?.arguments)
    const entry = options.tape.next(key)
    const ts = Date.now()
    if (entry !== undefined) {
      record({
        ts,
        op: 'tools/call',
        input: message.params,
        replayed: true,
        ...(entry.result === undefined ? {} : { output: entry.result }),
        ...(entry.error === undefined ? {} : { error: entry.error.message, errorCode: entry.error.code })
      })
      options.toAgent(
        JSON.stringify(
          entry.error === undefined
            ? { jsonrpc: '2.0', id: message.id, result: entry.result }
            : { jsonrpc: '2.0', id: message.id, error: entry.error }
        )
      )
      return true
    }
    if (options.miss === 'passthrough') {
      return false
    }
    record({ ts, op: 'replay_miss', input: message.params, replayed: true, error: `no recording for ${key}` })
    options.toAgent(
      JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        result: { content: [{ type: 'text', text: `engram replay miss: ${key}` }], isError: true }
      })
    )
    return true
  }

  return {
    fromAgent: (line: string): void => {
      const message = parse(line)
      if (message !== undefined && replay(message)) {
        return
      }
      if (message?.method !== undefined && message.id !== undefined) {
        pending.set(`agent:${message.id}`, {
          method: message.method,
          params: message.params,
          ts: Date.now(),
          started: performance.now()
        })
      } else if (message?.id !== undefined && message.method === undefined) {
        const entry = pending.get(`server:${message.id}`)
        if (entry !== undefined) {
          pending.delete(`server:${message.id}`)
          answered(entry, message)
        }
      }
      options.toServer(line)
    },
    fromServer: (line: string): void => {
      const message = parse(line)
      if (message?.method !== undefined && message.id !== undefined) {
        pending.set(`server:${message.id}`, {
          method: message.method,
          params: message.params,
          ts: Date.now(),
          started: performance.now()
        })
      } else if (message?.id !== undefined && message.method === undefined) {
        const entry = pending.get(`agent:${message.id}`)
        if (entry !== undefined) {
          pending.delete(`agent:${message.id}`)
          answered(entry, message)
        }
      }
      options.toAgent(line)
    }
  }
}

export const readAuditFile = async (file: string): Promise<AuditRecord[]> => {
  try {
    return (await readFile(file, 'utf8'))
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as AuditRecord)
  } catch {
    return []
  }
}
