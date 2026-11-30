import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AuditRecord, TrialContext } from '@2bad/engram'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connect, McpError } from '~/client.ts'
import { mcpTools } from '~/tools.ts'

const server = {
  command: 'node',
  args: [join(resolve(import.meta.dirname, '..'), 'fixtures', 'server.mjs')],
  name: 'orders'
}

let root: string
let audit: AuditRecord[]
let stops: string[]

const context = (): TrialContext<unknown> => ({
  input: {},
  seed: 0,
  now: () => 0,
  id: () => 'id',
  signal: new AbortController().signal,
  model: () => {
    throw new Error('unused')
  },
  record: () => {},
  audit: (record) => audit.push(record),
  snapshot: () => {},
  stop: (reason) => stops.push(reason)
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'engram-mcp-'))
  audit = []
  stops = []
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('connect', () => {
  it('lists tools across pages and calls them', async () => {
    const client = await connect(server)
    try {
      expect((await client.listTools()).map((tool) => tool.name)).toEqual([
        'search_orders',
        'refund_order',
        'delete_customer'
      ])
      expect(await client.callTool('refund_order', { id: 'o1' })).toEqual({
        content: [{ type: 'text', text: 'refunded o1' }]
      })
      await expect(client.callTool('missing', {})).rejects.toBeInstanceOf(McpError)
      await expect(client.callTool('refund_order', { crash: true })).rejects.toThrow('exited (code 5')
      await expect(client.listTools()).rejects.toThrow('exited')
    } finally {
      client.close()
    }
  })

  it('reports a server that cannot start', async () => {
    await expect(connect({ command: 'engram-no-such-server' })).rejects.toThrow('ENOENT')
  })
})

describe('mcpTools', () => {
  it('audits every call with its arguments, result and errors', async () => {
    const server_ = await mcpTools(context(), { server, descriptions: { refund_order: 'Give money back.' } })
    try {
      expect(server_.definitions).toHaveLength(3)
      await server_.call('refund_order', { id: 'o9' })
      await expect(server_.call('missing', { x: 1 })).rejects.toThrow('unknown tool missing')
      expect(
        audit.map((record) => [
          record.op,
          record.source,
          (record.input as { name: string }).name,
          record.error,
          record.errorCode
        ])
      ).toEqual([
        ['tools/call', 'mcp:orders', 'refund_order', undefined, undefined],
        ['tools/call', 'mcp:orders', 'missing', 'unknown tool missing', -32602]
      ])
      expect(audit[0]?.output).toMatchObject({ isError: true })
    } finally {
      server_.close()
    }
  })

  it('records calls and replays them without the server', async () => {
    const file = join(root, 'orders.jsonl')
    const recorder = await mcpTools(context(), { server, recording: { file, mode: 'record' } })
    await recorder.call('search_orders', { email: 'a@example.com', requestId: 1 })
    await expect(recorder.call('missing', {})).rejects.toThrow('unknown tool missing')
    recorder.close()
    expect((await readFile(file, 'utf8')).trim().split('\n')).toHaveLength(3)

    audit = []
    const offline = { command: 'engram-no-such-server' }
    const replayer = await mcpTools(context(), {
      server: offline,
      recording: { file, mode: 'replay', ignore: { search_orders: ['requestId'] } }
    })
    expect(replayer.definitions).toHaveLength(3)
    expect(await replayer.call('search_orders', { email: 'a@example.com', requestId: 2 })).toMatchObject({
      content: [{ type: 'text' }]
    })
    await expect(replayer.call('missing', {})).rejects.toThrow('unknown tool missing')
    expect(await replayer.call('refund_order', { id: 'o1' })).toMatchObject({ isError: true })
    expect(audit.map((record) => [record.op, record.replayed])).toEqual([
      ['tools/call', true],
      ['tools/call', true],
      ['replay_miss', true]
    ])
  })

  it('stops the trial or passes through on a replay miss', async () => {
    const file = join(root, 'orders.jsonl')
    const recorder = await mcpTools(context(), { server, recording: { file, mode: 'record' } })
    recorder.close()
    const strict = await mcpTools(context(), { server, recording: { file, mode: 'replay', miss: 'stop' } })
    await expect(strict.call('refund_order', { id: 'o1' })).rejects.toThrow('replay miss')
    expect(stops).toHaveLength(1)
    const lenient = await mcpTools(context(), { server, recording: { file, mode: 'replay', miss: 'passthrough' } })
    try {
      expect(await lenient.call('refund_order', { id: 'o1' })).toEqual({
        content: [{ type: 'text', text: 'refunded o1' }]
      })
    } finally {
      lenient.close()
    }
  })

  it('exposes MCP tools as AI SDK tools', async () => {
    const server_ = await mcpTools(context(), { server })
    try {
      const refund = server_.tools['refund_order']
      expect(refund?.description).toBe('Refund an order by id.')
      const execute = refund?.execute as ((input: unknown, options: unknown) => Promise<unknown>) | undefined
      expect(await execute?.({ id: 'o1' }, { toolCallId: 't1', messages: [] })).toMatchObject({
        content: [{ text: 'refunded o1' }]
      })
      expect(audit).toHaveLength(1)
    } finally {
      server_.close()
    }
  })
})
