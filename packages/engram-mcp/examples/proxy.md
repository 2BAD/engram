# Proxy

```json
{
  "mcpServers": {
    "orders": {
      "command": "npx",
      "args": ["engram-mcp-proxy", "--name", "orders", "--", "node", "server.mjs"]
    }
  }
}
```

`engram-mcp-proxy` sits between an agent and an MCP server over stdio. Use it for agents that start their own servers.
It writes each call as an audit record to `--audit <file>`, or to the file in `ENGRAM_AUDIT_FILE`.

## Reading the records

```ts
import { readAuditFile } from '@2bad/engram-mcp'
import { join } from 'node:path'
import type { TrialContext } from '@2bad/engram'

export const collect = async (ctx: TrialContext<unknown>, dir: string) => {
  for (const record of await readAuditFile(join(dir, 'audit.jsonl'))) {
    ctx.audit(record)
  }
}
```

Add the records to the trial so tool checks read them.

## Options

```text
--name <name>             server name in the audit source, default the command
--audit <file>            audit file, default ENGRAM_AUDIT_FILE
--replay <file>           answer calls from a recording
--miss error|passthrough  what a call without a recording does, default error
```
