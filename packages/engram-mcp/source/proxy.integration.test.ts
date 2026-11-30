import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { AuditRecord } from '@2bad/engram'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createProxy, readAuditFile } from '~/proxy-core.ts'
import { callKey, loadTape } from '~/recording.ts'

const packageDir = resolve(import.meta.dirname, '..')
const fixture = join(packageDir, 'fixtures', 'server.mjs')

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'engram-proxy-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const proxyOf = (extra: Partial<Parameters<typeof createProxy>[0]> = {}) => {
  const audit: AuditRecord[] = []
  const toAgent: string[] = []
  const toServer: string[] = []
  const proxy = createProxy({
    source: 'mcp:orders',
    miss: 'error',
    audit: (record) => audit.push(record),
    toAgent: (line) => toAgent.push(line),
    toServer: (line) => toServer.push(line),
    ...extra
  })
  return { proxy, audit, toAgent, toServer }
}

describe('createProxy', () => {
  it('forwards messages unchanged and audits answered requests in both directions', () => {
    const { proxy, audit, toAgent, toServer } = proxyOf()
    const call = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'refund_order', arguments: { id: 'o1' } }
    })
    proxy.fromAgent(call)
    proxy.fromServer(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [] } }))
    proxy.fromServer(JSON.stringify({ jsonrpc: '2.0', id: 's1', method: 'sampling/createMessage', params: {} }))
    proxy.fromAgent(JSON.stringify({ jsonrpc: '2.0', id: 's1', error: { code: -1, message: 'no' } }))
    proxy.fromAgent('not json')
    expect(toServer[0]).toBe(call)
    expect(toServer.at(-1)).toBe('not json')
    expect(toAgent).toHaveLength(2)
    expect(audit.map((record) => [record.op, record.error])).toEqual([
      ['tools/call', undefined],
      ['sampling/createMessage', 'no']
    ])
  })

  it('replays recorded calls and answers misses with an error result', async () => {
    const file = join(root, 'tape.jsonl')
    await writeFile(
      file,
      `${JSON.stringify({ kind: 'call', key: callKey('refund_order', { id: 'o1' }), tool: 'refund_order', args: { id: 'o1' }, result: { content: [{ type: 'text', text: 'ok' }] } })}\n${JSON.stringify({ kind: 'call', key: 'x', tool: 'search_orders', args: {}, error: { code: -32602, message: 'bad' } })}\n`
    )
    const { proxy, audit, toAgent, toServer } = proxyOf({ tape: await loadTape({ file, mode: 'replay' }) })
    const message = (id: number, name: string, args: unknown) =>
      JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
    proxy.fromAgent(message(1, 'refund_order', { id: 'o1' }))
    proxy.fromAgent(message(2, 'search_orders', {}))
    proxy.fromAgent(message(3, 'delete_customer', {}))
    expect(toServer).toEqual([])
    expect(
      toAgent.map((line) => JSON.parse(line) as { result?: { isError?: boolean }; error?: unknown })
    ).toMatchObject([
      { result: { content: [{ text: 'ok' }] } },
      { error: { code: -32602 } },
      { result: { isError: true } }
    ])
    expect(audit.map((record) => record.op)).toEqual(['tools/call', 'tools/call', 'replay_miss'])
    const passthrough = proxyOf({ tape: await loadTape({ file, mode: 'replay' }), miss: 'passthrough' })
    passthrough.proxy.fromAgent(message(4, 'delete_customer', {}))
    expect(passthrough.toServer).toHaveLength(1)
  })
})

describe('engram-mcp-proxy', () => {
  it('sits between an agent and a real server and writes an audit file', async () => {
    const auditFile = join(root, 'audit.jsonl')
    const proxy = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        join(packageDir, 'source', 'proxy.ts'),
        '--name',
        'orders',
        '--audit',
        auditFile,
        '--',
        'node',
        fixture
      ],
      {
        cwd: packageDir,
        stdio: ['pipe', 'pipe', 'inherit']
      }
    )
    const replies = createInterface({ input: proxy.stdout })
    const next = (): Promise<{ id?: unknown; method?: string; result?: unknown }> =>
      new Promise((resolve) => {
        const onLine = (line: string): void => {
          const message = JSON.parse(line) as { id?: unknown; method?: string; result?: unknown }
          if (message.method === undefined) {
            replies.off('line', onLine)
            resolve(message)
          }
        }
        replies.on('line', onLine)
      })
    const send = (message: object): void => {
      proxy.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    }
    send({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } }
    })
    expect(await next()).toMatchObject({ id: 1, result: { serverInfo: { name: 'orders' } } })
    send({ id: 2, method: 'tools/call', params: { name: 'delete_customer', arguments: { email: 'a@example.com' } } })
    expect(await next()).toMatchObject({ id: 2, result: { content: [{ text: 'deleted a@example.com' }] } })
    proxy.stdin.end()
    await new Promise((resolve) => proxy.on('exit', resolve))
    const records = await readAuditFile(auditFile)
    expect(records.map((record) => [record.op, record.source])).toEqual([
      ['initialize', 'mcp:orders'],
      ['tools/call', 'mcp:orders']
    ])
    expect(await readAuditFile(join(root, 'missing.jsonl'))).toEqual([])
  }, 30_000)
})
