# @2bad/engram-mcp

MCP server evals for engram: audited tools, tool selection, record and replay.

- Every tool call written to the trial's audit log
- Tool selection scored as classification, with the tool definitions stored per run
- Calls recorded once and replayed offline
- A stdio proxy that audits any agent's MCP traffic

## Install

```sh
npm install --save-dev @2bad/engram @2bad/engram-mcp ai zod
```

Node.js 26 or later. ESM only.

## Quick start

```ts
// engram.config.ts
import { anthropic } from '@ai-sdk/anthropic'
import { caseSchema, task } from '@2bad/engram'
import { toolSelectionVariant } from '@2bad/engram-mcp'
import { experimental_createProviderRegistry } from 'ai'
import { z } from 'zod'

const server = { command: 'node', args: ['server.mjs'], name: 'orders' }
const model = 'anthropic:claude-haiku-5-5'

export default {
  models: experimental_createProviderRegistry({ anthropic }),
  tasks: [
    task({
      name: 'tool-selection',
      case: caseSchema.extend({ input: z.object({ request: z.string() }) }),
      output: z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()) }),
      suites: ['suites/selection.jsonl'],
      variants: {
        current: toolSelectionVariant({ server, model }),
        terse: toolSelectionVariant({ server, model, descriptions: { refund_order: 'Refund.' } })
      },
      checks: ({ expect }) => [expect('tool')]
    })
  ]
}
```

```jsonl
{"id":"where-is-my-order","input":{"request":"Where is my order A-1001?"},"expected":{"tool":"get_order"}}
{"id":"chit-chat","input":{"request":"Thanks, that is all."},"expected":{"tool":"none"}}
```

`npx engram init mcp-selection` writes a full project with a guide.

## Examples

- [Agents](examples/agents.md): audited MCP tools in an agent loop
- [Recording](examples/recording.md): record calls once and replay them offline
- [Proxy](examples/proxy.md): audit an agent that starts its own MCP servers

## API

```ts
toolSelectionVariant(options: { server: McpServer; model: string; system?: string; descriptions?: Record<string, string>; recording?: Recording }): Variant
mcpTools(ctx: TrialContext, options: { server: McpServer; recording?: Recording; descriptions?: Record<string, string> }): Promise<McpTools>
connect(server: McpServer): Promise<McpClient>
readAuditFile(file: string): Promise<AuditRecord[]>

type McpServer = { command: string; args?: string[]; env?: Record<string, string>; cwd?: string; name?: string }
type Recording = { file: string; mode: 'record' | 'replay'; miss?: 'passthrough' | 'error' | 'stop'; ignore?: Record<string, string[]> }
```

Servers run over stdio.

## License

MIT
