# @2bad/engram-otel

Production traces for engram: OpenTelemetry GenAI traces scored with the same checks as your evals.

- OTLP JSON files as suites, no collector or server
- Traces sharing a conversation id replayed as one multi-turn trial
- The model, prompt and tools of production stored as the variant configuration
- Sampling and redaction before anything is stored

## Install

```sh
npm install --save-dev @2bad/engram @2bad/engram-otel zod
```

Node.js 26 or later. ESM only.

## Quick start

```ts
// engram.config.ts
import { caseSchema, judge, policy, task } from '@2bad/engram'
import { fromTraces } from '@2bad/engram-otel'
import { z } from 'zod'

const production = fromTraces({
  files: ['traces'],
  name: 'production',
  sample: 0.2,
  redact: (text) => text.replaceAll(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>')
})

export default {
  tasks: [
    task({
      name: 'production',
      case: caseSchema.extend({ input: z.string() }),
      output: z.string(),
      suites: [production.suite],
      subjects: { production: production.subject },
      checks: [
        policy({ order: ['get_order', 'refund_order'] }, { name: 'looks-up-before-refunding' }),
        judge({
          name: 'asks-before-acting',
          model: 'anthropic:claude-sonnet-5-5',
          rubric: 'The reply asks for missing information.',
          turns: {}
        })
      ]
    })
  ]
}
```

```sh
npx engram run --task production
npx engram score
npx engram cases promote @ --to suites/promoted.jsonl
```

`files` lists trace files and directories, relative to the project.
Use checks that need no labels. Production traces have none.

## Examples

- [Telemetry](examples/telemetry.md): write traces that engram reads
- [Windows](examples/windows.md): score each new window and compare it with the last one
- [Options](examples/options.md): sampling, redaction and mapping to the task's input and output

## API

```ts
fromTraces(options: FromTracesOptions<Input, Output>): { suite: SuiteSource; subject: Subject<Input, Output> }
```

The suite and the subject read the files once, on first use.

## License

MIT
