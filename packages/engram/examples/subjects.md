# Subjects

```ts
import { fromFunction } from '@2bad/engram'
import { generateText } from 'ai'

const model = 'anthropic:claude-haiku-5-5'

const summarize = fromFunction<{ text: string }, string>(
  () => ({
    runtime: { name: 'ai-sdk' },
    models: [{ role: 'writer', id: model }],
    prompts: { system: 'Summarize in one sentence.' },
    tools: [],
    components: [],
    limits: {}
  }),
  async (ctx) => {
    const result = await generateText({
      model: ctx.model(model),
      system: 'Summarize in one sentence.',
      prompt: ctx.input.text
    })
    return result.text
  }
)
```

A subject is one way to run a task. A task's `subjects` map names its variants.
One run compares them on the same cases.

## Configuration

The first argument describes the variant: runtime, models, prompts, tools, components and limits.
Every run stores it. `compare` lists what changed between two variants or runs.
Put everything that changes behavior in it.

## Trial context

```ts
import { fromFunction } from '@2bad/engram'

const agent = fromFunction<{ request: string }, string>(
  () => ({ runtime: { name: 'agent' }, models: [], prompts: {}, tools: [], components: [], limits: {} }),
  async (ctx) => {
    ctx.record({ id: 'plan', kind: 'component', name: 'planner', startMs: Date.now(), endMs: Date.now() })
    ctx.audit({ id: 'a1', source: 'billing', ts: Date.now(), op: 'refund', input: { order: 'A-1' } })
    ctx.snapshot('cart', { items: 2 })
    return `done at ${new Date(ctx.now()).toISOString()} with id ${ctx.id()}`
  }
)
```

- `ctx.input` and `ctx.fixtures`: the case, without its labels
- `ctx.model(id)`: a model from the config registry that records usage, cost and retries
- `ctx.record(span)`: adds a span to the trace
- `ctx.audit(record)`: adds an audit record from a boundary the subject does not control
- `ctx.snapshot(name, value)`: stores state for end-state checks
- `ctx.stop(reason)`: ends the trial early as `stopped`
- `ctx.seed`, `ctx.now()` and `ctx.id()`: the same values for every variant of a case and repeat
- `ctx.signal`: aborts at the trial timeout

## Sessions

```ts
import type { Subject } from '@2bad/engram'
import { generateText, type ModelMessage } from 'ai'

const model = 'anthropic:claude-haiku-5-5'

const chat: Subject<string, string> = {
  describe: () => ({
    runtime: { name: 'ai-sdk' },
    models: [{ role: 'agent', id: model }],
    prompts: {},
    tools: [],
    components: [],
    limits: {}
  }),
  start: async (ctx) => {
    const messages: ModelMessage[] = []
    return {
      send: async (message) => {
        messages.push({ role: 'user', content: String(message) })
        const result = await generateText({ model: ctx.model(model), messages, abortSignal: ctx.signal })
        messages.push(...result.responseMessages)
        return { output: result.text }
      },
      close: async () => {}
    }
  }
}
```

A session gets one `send` per turn. Return `done: true` to end the conversation.
`fromFunction` is a one-turn session.

## Programs in any language

```ts
import { commandSubject } from '@2bad/engram'

const agent = commandSubject({ cmd: ['python', 'agent.py', '--model', 'gpt-5-mini'] })
```

The program reads the case input as one JSON document on stdin and writes the output as one JSON document on stdout.
stderr is for logs. A non-zero exit fails the trial with the end of stderr.

The program can read these environment variables.

```text
ENGRAM_SEED       trial seed
ENGRAM_FIXTURES   path to a JSON file with the case fixtures
ENGRAM_TURN       turn index, from 0
```

From the second turn on, stdin is `{ "history": [{ "user": ..., "reply": ... }], "message": ... }`.

## Traces from programs

```ts
import { commandSubject } from '@2bad/engram'

const agent = commandSubject({ cmd: ['opentelemetry-instrument', 'python', 'agent.py'] })
```

engram records the OpenTelemetry GenAI traces the program sends.
Each run gets the standard `OTEL_*` variables, message content capture included.
An instrumented program needs no engram code.

In Python, install `opentelemetry-distro`, `opentelemetry-exporter-otlp-proto-http` and an instrumentation such as
`opentelemetry-instrumentation-openai-v2`. Start the program with `opentelemetry-instrument`.

In Node.js, call `shutdown()` on the tracer provider before the program exits. Spans not sent by then are lost.

## Checking one case

```sh
npx engram subject check --subject baseline --case double-charge
```

```text
baseline on case double-charge: ok (done), 1 spans
output: {"topic":"billing"}
```
