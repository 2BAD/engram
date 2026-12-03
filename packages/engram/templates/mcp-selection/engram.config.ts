import { anthropic } from '@ai-sdk/anthropic'
import { caseSchema, task } from '@2bad/engram'
import { toolSelectionVariant } from '@2bad/engram-mcp'
import { experimental_createProviderRegistry } from 'ai'
import { z } from 'zod'

const server = { command: 'node', args: [new URL('./server.mjs', import.meta.url).pathname], name: 'orders' }
const model = 'anthropic:claude-haiku-5-5'

const selectionCase = caseSchema.extend({
  input: z.object({ request: z.string() }),
  expected: z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()).optional() }).optional()
})

export default {
  models: experimental_createProviderRegistry({ anthropic }),
  prices: { [model]: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } },
  tasks: [
    task({
      name: 'tool-selection',
      case: selectionCase,
      output: z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()) }),
      suites: ['suites/selection.jsonl'],
      variants: {
        current: toolSelectionVariant({ server, model }),
        shorter: toolSelectionVariant({ server, model, descriptions: { refund_order: 'Refund an order.' } })
      },
      checks: ({ expect }) => [expect('tool')]
    })
  ]
}
