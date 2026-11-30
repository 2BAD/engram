# Telemetry

```ts
import { OpenTelemetry } from '@ai-sdk/otel'
import { context, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { registerTelemetry } from 'ai'

context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
registerTelemetry(new OpenTelemetry())

const tracer = trace.getTracer('shop')

export const handle = (conversationId: string, reply: () => Promise<string>) =>
  tracer.startActiveSpan('chat turn', { attributes: { 'gen_ai.conversation.id': conversationId } }, async (span) => {
    try {
      return await reply()
    } finally {
      span.end()
    }
  })
```

engram reads the OpenTelemetry GenAI conventions that AI SDK's `OpenTelemetry` integration writes.
It does not read the `ai.*` attributes of `LegacyOpenTelemetry`.

## Conversations

Set `gen_ai.conversation.id` on a span around each turn. Traces with the same id become one trial with one turn per trace.
Without a context manager the AI SDK spans start their own trace and lose the id.

## Files

Export spans as OTLP JSON: one request per file, or one per line as the collector file exporter writes them.
Pass files or directories to `files`. Directories are read for `.json` and `.jsonl` files.

## Skipped traces

```text
run #1 20261127-124158856-66dc: 4 trials
suite production skipped 2 incomplete traces
```

A trace with a span whose parent is missing is incomplete. It is usually still running, or split across two files.
A conversation with an incomplete trace is skipped whole. Traces without a GenAI call are skipped too.

## What a trial contains

- Model spans named `<provider>:<model>`, priced from `prices` in the config
- Tool spans with parsed arguments and results
- No audit records or snapshots. Tool checks read the trace. The report names them

Trial latency is the replay time, not the production latency.
