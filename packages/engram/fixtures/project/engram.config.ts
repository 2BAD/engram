import { caseSchema, field, fromFunction, task } from '../../source/index.ts'

const describe = () => ({
  runtime: { name: 'fixture' },
  models: [],
  prompts: {},
  tools: [],
  components: [],
  limits: {}
})

const greet = fromFunction<{ name: string }, { greeting: string }>(describe, async (ctx) => {
  console.log('subject output on stdout')
  ctx.record({ id: 'step-1', kind: 'event', name: 'greet', startMs: 0, endMs: 1 })
  return { greeting: `Hello, ${ctx.input.name}` }
})

const shouts = fromFunction<{ name: string }, { greeting: string }>(describe, async (ctx) => ({
  greeting: `HELLO, ${ctx.input.name.toUpperCase()}`
}))

const evidence = fromFunction<{ name: string }, { greeting: string }>(describe, async (ctx) => {
  ctx.audit({ id: 'a1', source: 'fixture', ts: 0, op: 'tools/call', input: { name: 'greet' } })
  ctx.snapshot('small', { name: ctx.input.name })
  ctx.snapshot('large', 'x'.repeat(70_000))
  return { greeting: `Hello, ${ctx.input.name}` }
})

const exits = fromFunction<{ name: string }, { greeting: string }>(describe, async () => {
  process.exit(3)
})

const hangs = fromFunction<{ name: string }, { greeting: string }>(describe, () => new Promise(() => {}))

export default {
  tasks: [
    task({
      name: 'greeting',
      case: caseSchema,
      output: caseSchema.shape.expected,
      suites: ['suites/basic.jsonl'],
      subjects: { greet, shouts, evidence, exits, hangs },
      checks: [field('greeting')]
    })
  ]
}
