#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { createProxy } from '~/proxy-core.ts'
import { loadTape } from '~/recording.ts'

const split = process.argv.indexOf('--')
const own = split === -1 ? process.argv.slice(2) : process.argv.slice(2, split)
const [command, ...args] = split === -1 ? [] : process.argv.slice(split + 1)
const { values } = parseArgs({
  args: own,
  options: {
    name: { type: 'string' },
    audit: { type: 'string' },
    replay: { type: 'string' },
    miss: { type: 'string', default: 'error' }
  }
})

if (command === undefined) {
  process.stderr.write(
    'usage: engram-mcp-proxy [--name n] [--audit file] [--replay file] [--miss error|passthrough] -- <server command>\n'
  )
  process.exitCode = 2
} else {
  const auditFile = values.audit ?? process.env['ENGRAM_AUDIT_FILE']
  const server = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'] })
  const proxy = createProxy({
    source: `mcp:${values.name ?? [command, ...args].join(' ')}`,
    ...(values.replay === undefined ? {} : { tape: await loadTape({ file: values.replay, mode: 'replay' }) }),
    miss: values.miss === 'passthrough' ? 'passthrough' : 'error',
    audit: (record) => {
      if (auditFile !== undefined) {
        appendFileSync(auditFile, `${JSON.stringify(record)}\n`)
      }
    },
    toAgent: (line) => process.stdout.write(`${line}\n`),
    toServer: (line) => server.stdin.write(`${line}\n`)
  })
  createInterface({ input: process.stdin })
    .on('line', proxy.fromAgent)
    .on('close', () => server.stdin.end())
  createInterface({ input: server.stdout }).on('line', proxy.fromServer)
  server.on('exit', (code) => {
    process.exitCode = code ?? 0
    process.stdin.destroy()
  })
}
