import { APICallError } from 'ai'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { caseSchema, fromFunction, task } from '../../source/index.ts'

const greet = fromFunction<{ name: string }, { greeting: string }>(async (ctx) => {
  console.log('variant output on stdout')
  ctx.record({ id: 'step-1', kind: 'event', name: 'greet', startMs: 0, endMs: 1 })
  return { greeting: `Hello, ${ctx.input.name}` }
})

const shouts = fromFunction<{ name: string }, { greeting: string }>(async (ctx) => ({
  greeting: `HELLO, ${ctx.input.name.toUpperCase()}`
}))

const evidence = fromFunction<{ name: string }, { greeting: string }>(async (ctx) => {
  ctx.audit({ id: 'a1', source: 'fixture', ts: 0, op: 'tools/call', input: { name: 'greet' } })
  ctx.snapshot('small', { name: ctx.input.name })
  ctx.snapshot('large', 'x'.repeat(70_000))
  return { greeting: `Hello, ${ctx.input.name}` }
})

const exits = fromFunction<{ name: string }, { greeting: string }>(async () => {
  process.exit(3)
})

const hangs = fromFunction<{ name: string }, { greeting: string }>(() => new Promise(() => {}))

const unavailable = (): APICallError =>
  new APICallError({
    message: 'service unavailable',
    url: 'https://provider.test',
    requestBodyValues: {},
    statusCode: 503,
    isRetryable: true
  })

const outage = fromFunction<{ name: string }, { greeting: string }>(async () => {
  throw unavailable()
})

const recovers = fromFunction<{ name: string }, { greeting: string }>(async (ctx) => {
  const marker = join(process.env['ENGRAM_FIXTURE_MARKERS'] ?? '', `${ctx.input.name}-${ctx.seed}`)
  if (!existsSync(marker)) {
    writeFileSync(marker, '')
    throw unavailable()
  }
  return { greeting: `Hello, ${ctx.input.name}` }
})

export default {
  tasks: [
    task({
      name: 'greeting',
      case: caseSchema,
      output: caseSchema.shape.expected,
      suites: ['suites/basic.jsonl'],
      variants: { greet, shouts, evidence, exits, hangs, outage, recovers },
      checks: ({ expect }) => [expect('greeting')]
    })
  ]
}
