# Environments

```ts
import { caseSchema, type Variant, task } from '@2bad/engram'
import { tool } from 'ai'
import { z } from 'zod'

const order = z.object({ status: z.enum(['open', 'refunded', 'shipped']) })

const refundCase = caseSchema.extend({
  input: z.object({ request: z.string() }),
  fixtures: z.object({ orders: z.record(z.string(), order) })
})

export const refunds = (agent: Variant<{ request: string }, string>) =>
  task({
    name: 'refunds',
    case: refundCase,
    output: z.string(),
    suites: ['suites/refunds.jsonl'],
    variants: { baseline: agent },
    setup: (fixtures) => {
      const orders = new Map(Object.entries(fixtures.orders))
      return {
        tools: {
          refund_order: tool({
            description: 'Refund an order by id.',
            inputSchema: z.object({ id: z.string() }),
            execute: async ({ id }) => {
              const current = orders.get(id)
              if (current?.status !== 'open') {
                return { error: `order ${id} cannot be refunded` }
              }
              orders.set(id, { status: 'refunded' })
              return { ok: true }
            }
          })
        },
        snapshot: () => ({ orders: Object.fromEntries(orders) })
      }
    },
    checks: ({ recovery, snapshotMatches }) => [snapshotMatches('final'), recovery()]
  })
```

`setup` runs before every trial with the case fixtures. Every variant gets the same environment.
The variant gets the tools as `ctx.tools` and passes them to its model call.

## What engram records

- Every call through the tools is an audit record. Tool checks read it instead of the agent's own account.
- The `initial` snapshot is taken after `setup`.
- The `final` snapshot is taken after the variant ends, also when it fails or times out.
- `dispose()`, when returned, runs after the final snapshot.
- A failing `setup` or snapshot is an infrastructure error. It is left out of the pass rate.

## End state

```jsonl
{"id":"refund-open","input":{"request":"Refund A-1, it arrived broken."},"fixtures":{"orders":{"A-1":{"status":"open"},"A-2":{"status":"open"}}},"expected":{"final":{"orders":{"A-1":{"status":"refunded"},"A-2":{"status":"open"}}}}}
```

`snapshotMatches('final')` compares the final snapshot with `expected.final`.
Objects match when every expected key matches. Arrays match by length and position.
Pass a predicate as the second argument for anything else.

## Faults

```jsonl
{"id":"timeout-once","input":{"request":"Refund E-1."},"fixtures":{"orders":{"E-1":{"status":"open"}}},"faults":[{"tool":"refund_order","call":1,"throw":"upstream timeout, try again"}]}
{"id":"service-down","input":{"request":"Refund F-1."},"fixtures":{"orders":{"F-1":{"status":"open"}}},"faults":[{"tool":"refund_order","call":"*","returns":{"error":"refund service unavailable"}}]}
```

`call` counts from 1, or `*` for every call. `throw` makes the tool throw. `returns` replaces its result.
Trials with faults count in the pass rate like any other.

`recovery()` passes when a later call to each faulted tool succeeded. It is diagnostic by default.
For a fault on every call, the right behavior is often to stop and tell the user. Check the end state and the reply for it.

## Clock and ids

`ctx.now()` starts at 2025-01-01T00:00:00Z and moves one second per call. `ctx.id()` returns ids derived from the trial seed.
Use them in tools so snapshots of different variants compare equal.

## Workspaces

```ts
import { createWorkspace } from '@2bad/engram'

const workspace = await createWorkspace({ 'README.md': '# Notes\n', 'src/index.ts': 'export {}\n' })
const diff = await workspace.diff()
await workspace.dispose()
```

`diff()` returns the added, removed and changed files since the workspace was created.
