import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { contentHash } from '@2bad/engram'
import type { CallResult, ToolDefinition } from '~/client.ts'

export type Recording = {
  file: string
  mode: 'record' | 'replay'
  miss?: 'passthrough' | 'error' | 'stop'
  ignore?: Record<string, string[]>
}

type Entry =
  | { kind: 'tools'; definitions: ToolDefinition[] }
  | {
      kind: 'call'
      key: string
      tool: string
      args: unknown
      result?: CallResult
      error?: { code: number; message: string }
    }

const withoutIgnored = (tool: string, args: unknown, ignore: Recording['ignore']): unknown => {
  const fields = [...(ignore?.[tool] ?? []), ...(ignore?.['*'] ?? [])]
  if (fields.length === 0 || args === null || typeof args !== 'object') {
    return args
  }
  return Object.fromEntries(Object.entries(args).filter(([key]) => !fields.includes(key)))
}

export const callKey = (tool: string, args: unknown, ignore?: Recording['ignore']): string =>
  `${tool} ${contentHash(withoutIgnored(tool, args, ignore))}`

export type Tape = {
  definitions?: ToolDefinition[]
  next: (key: string) => Extract<Entry, { kind: 'call' }> | undefined
}

export const loadTape = async (recording: Recording): Promise<Tape> => {
  const text = await readFile(recording.file, 'utf8')
  const entries = text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Entry)
  const calls = new Map<string, { entries: Extract<Entry, { kind: 'call' }>[]; used: number }>()
  let definitions: ToolDefinition[] | undefined
  for (const entry of entries) {
    if (entry.kind === 'tools') {
      definitions = entry.definitions
      continue
    }
    const key = callKey(entry.tool, entry.args, recording.ignore)
    const slot = calls.get(key) ?? { entries: [], used: 0 }
    slot.entries.push(entry)
    calls.set(key, slot)
  }
  return {
    ...(definitions === undefined ? {} : { definitions }),
    next: (key) => {
      const slot = calls.get(key)
      if (slot === undefined) {
        return undefined
      }
      const entry = slot.entries[Math.min(slot.used, slot.entries.length - 1)]
      slot.used++
      return entry
    }
  }
}

export const appendEntry = async (file: string, entry: Entry): Promise<void> => {
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, `${JSON.stringify(entry)}\n`)
}
