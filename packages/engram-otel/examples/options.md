# Options

```ts
import { fromTraces } from '@2bad/engram-otel'

const production = fromTraces({
  files: ['traces', 'exports/latest.jsonl'], // trace files and directories, relative to the project

  // optional, values are the defaults
  name: 'traces', // suite name in reports

  // optional, off by default
  sample: 0.2, // fraction of traces or conversations to keep
  limit: 500, // keep at most this many
  redact: (text) => text.replaceAll(/\d{4}(?: ?\d{4}){3}/g, '<card>'), // runs on every string before it is stored
  input: (message) => ({ request: message }), // user message to task input
  output: (reply) => ({ text: reply }) // reply to task output
})
```

## Sampling

A trace or conversation is kept when a hash of its id falls under `sample`.
Overlapping imports keep the same traces. `limit` takes the first ones in hash order.

## Redaction

`redact` sees every string of a trace: messages, tool arguments, results and the system prompt.
Nothing it has not seen reaches the runs directory or a promoted case.

## Input and output

Without `input` and `output`, the task's input and output are the message text.
Use them when the task's schemas are objects.
