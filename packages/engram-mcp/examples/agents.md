# Agents

```ts
import { fromFunction } from '@2bad/engram'
import { mcpTools } from '@2bad/engram-mcp'
import { generateText, stepCountIs } from 'ai'

const server = { command: 'node', args: ['server.mjs'], name: 'orders' }
const model = 'anthropic:claude-haiku-5-5'

const agent = fromFunction<{ request: string }, { text: string }>(
  () => ({
    runtime: { name: 'ai-sdk' },
    models: [{ role: 'agent', id: model }],
    prompts: {},
    tools: [],
    components: [],
    limits: { maxSteps: 6 }
  }),
  async (ctx) => {
    const orders = await mcpTools(ctx, { server })
    try {
      const result = await generateText({
        model: ctx.model(model),
        prompt: ctx.input.request,
        tools: orders.tools,
        stopWhen: stepCountIs(6)
      })
      return { text: result.text }
    } finally {
      orders.close()
    }
  }
)
```

`mcpTools` starts the server for the trial. `tools` holds its tools for the AI SDK.
Each call is an audit record with source `mcp:<name>` and op `tools/call`.
`called`, `notCalled`, `calledWith`, `callOrder` and `policy` read these records.

## Calling a tool directly

```ts
import type { TrialContext } from '@2bad/engram'
import { mcpTools } from '@2bad/engram-mcp'

export const lookup = async (ctx: TrialContext<{ id: string }>) => {
  const orders = await mcpTools(ctx, { server: { command: 'node', args: ['server.mjs'] } })
  try {
    return await orders.call('get_order', { id: ctx.input.id })
  } finally {
    orders.close()
  }
}
```

Use it for tests of single tools without a model.

## Descriptions

```ts
import { mcpTools } from '@2bad/engram-mcp'
import type { TrialContext } from '@2bad/engram'

export const terse = (ctx: TrialContext<unknown>) =>
  mcpTools(ctx, { server: { command: 'node', args: ['server.mjs'] }, descriptions: { refund_order: 'Refund.' } })
```

`descriptions` replaces tool descriptions by name. Compare two variants to see what a description change does.
