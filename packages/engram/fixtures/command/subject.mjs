import { appendFileSync, readFileSync } from 'node:fs'

const mode = process.argv[2]
const input = JSON.parse(readFileSync(0, 'utf8'))
const span = (name) => JSON.stringify({ id: name, kind: 'event', name, startMs: 0, endMs: 1 })

if (mode === 'greet') {
  console.error('debug output on stderr')
  appendFileSync(process.env.ENGRAM_TRACE, `${span('greet')}\n`)
  console.log(JSON.stringify({ greeting: `Hello, ${input.name}`, seed: process.env.ENGRAM_SEED }))
} else if (mode === 'turns') {
  console.log(JSON.stringify({ turn: process.env.ENGRAM_TURN, stdin: input }))
} else if (mode === 'fixtures') {
  console.log(readFileSync(process.env.ENGRAM_FIXTURES, 'utf8'))
} else if (mode === 'crash') {
  appendFileSync(process.env.ENGRAM_TRACE, `${span('before-crash')}\n`)
  console.error('cannot greet')
  process.exitCode = 4
} else if (mode === 'not-json') {
  console.log('hello there')
} else if (mode === 'bad-span') {
  appendFileSync(process.env.ENGRAM_TRACE, '{"id":1}\n')
  console.log('{}')
}
