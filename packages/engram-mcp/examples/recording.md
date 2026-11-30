# Recording

```ts
import { mcpTools } from '@2bad/engram-mcp'
import type { TrialContext } from '@2bad/engram'

const mode = process.env['RECORD'] === '1' ? 'record' : 'replay'

export const orders = (ctx: TrialContext<unknown>) =>
  mcpTools(ctx, {
    server: { command: 'node', args: ['server.mjs'], name: 'orders' },
    recording: { file: 'recordings/orders.jsonl', mode, ignore: { create_order: ['requestId'] } }
  })
```

In `record` mode every tool list and call goes to the file. In `replay` mode calls are answered from it and the server never starts.
Replayed calls are marked `replayed` in the audit log.

## Matching

A call matches a recording by tool name and arguments.
`ignore` lists argument fields to leave out of the match, per tool or `*` for every tool.
The same call recorded several times replays in order, then repeats the last answer.

## Misses

```ts
import type { Recording } from '@2bad/engram-mcp'

const strict: Recording = { file: 'recordings/orders.jsonl', mode: 'replay', miss: 'stop' }
```

`miss` sets what happens when a call has no recording.

```text
error         the agent gets an error result, default
stop          the trial stops
passthrough   the call goes to the real server
```

With `error` and `stop`, each miss is an audit record with op `replay_miss`.
