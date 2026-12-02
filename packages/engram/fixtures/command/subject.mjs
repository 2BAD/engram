import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const mode = process.argv[2]
const input = JSON.parse(readFileSync(0, 'utf8'))
const recorded = (path) => readFileSync(new URL(`../otel/${path}`, import.meta.url))

const send = async (signal, body, headers) => {
  const response = await fetch(process.env[`OTEL_EXPORTER_OTLP_${signal}_ENDPOINT`], { method: 'POST', body, headers })
  await response.arrayBuffer()
}
const json = (path) => send('TRACES', recorded(path), { 'content-type': 'application/json' })
const protobuf = (signal, path, headers = {}) =>
  send(signal, recorded(path), { 'content-type': 'application/x-protobuf', ...headers })

if (mode === 'greet') {
  console.error('debug output on stderr')
  await json('ai-sdk/traces.json')
  console.log(JSON.stringify({ greeting: `Hello, ${input.name}`, seed: process.env.ENGRAM_SEED }))
} else if (mode === 'python') {
  for (const file of ['logs-4.pb', 'logs-5.pb', 'logs-6.pb']) {
    await protobuf('LOGS', `python-openai-v2/${file}`)
  }
  await send('TRACES', gzipSync(recorded('python-openai-v2/traces-7.pb')), {
    'content-type': 'application/x-protobuf',
    'content-encoding': 'gzip'
  })
  console.log('{}')
} else if (mode === 'turns') {
  console.log(JSON.stringify({ turn: process.env.ENGRAM_TURN, stdin: input }))
} else if (mode === 'fixtures') {
  console.log(readFileSync(process.env.ENGRAM_FIXTURES, 'utf8'))
} else if (mode === 'crash') {
  await json('ai-sdk/traces.json')
  console.error('cannot greet')
  process.exitCode = 4
} else if (mode === 'not-json') {
  console.log('hello there')
} else if (mode === 'bad-otlp') {
  await send('TRACES', Buffer.from([0xff, 0xff, 0xff]), { 'content-type': 'application/x-protobuf' })
  console.log('{}')
}
