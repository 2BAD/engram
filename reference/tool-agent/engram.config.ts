import { anthropic } from '@ai-sdk/anthropic'
import {
  type Case,
  caseSchema,
  type Environment,
  fromFunction,
  judge,
  policy,
  recovery,
  simulatedUser,
  snapshotMatches,
  type Subject,
  task,
  type TrialContext
} from '@2bad/engram'
import { fromTraces } from '@2bad/engram-otel'
import { experimental_createProviderRegistry, generateText, type ModelMessage, stepCountIs, tool } from 'ai'
import { z } from 'zod'

const model = 'anthropic:claude-haiku-5-5'
const judgeModel = 'anthropic:claude-sonnet-5-5'
const userModel = 'anthropic:claude-sonnet-5-5'

const orderSchema = z.object({ status: z.enum(['open', 'refunded', 'shipped']), total: z.number() })

const refundCase = caseSchema.extend({
  input: z.object({ request: z.string() }),
  fixtures: z.object({ orders: z.record(z.string(), orderSchema) }),
  expected: z.object({ final: z.object({ orders: z.record(z.string(), orderSchema.partial()) }) }).optional()
})

const conversationCase = refundCase.extend({ input: z.string() })

const replySchema = z.object({ text: z.string() })

const instructions = [
  'You are a support agent for an online shop.',
  'Refund an order only when the customer asks and the order is not shipped.',
  'Tell the customer exactly what you did.'
].join(' ')

const describeAgent = () => ({
  runtime: { name: 'ai-sdk' },
  models: [{ role: 'agent', id: model }],
  prompts: { system: instructions },
  tools: [
    { name: 'get_order', source: 'local' as const, definition: {} },
    { name: 'refund_order', source: 'local' as const, definition: {} }
  ],
  components: [],
  limits: { maxSteps: 8, timeoutMs: 60_000 }
})

const agent = fromFunction<z.infer<typeof refundCase>['input'], z.infer<typeof replySchema>>(
  describeAgent,
  async (ctx) => {
    const result = await generateText({
      model: ctx.model(model),
      system: instructions,
      prompt: ctx.input.request,
      stopWhen: stepCountIs(8),
      abortSignal: ctx.signal,
      ...(ctx.tools === undefined ? {} : { tools: ctx.tools })
    })
    return { text: result.text }
  }
)

const chatAgent: Subject<string, string> = {
  describe: describeAgent,
  start: async (ctx) => {
    const messages: ModelMessage[] = []
    return {
      send: async (message) => {
        messages.push({ role: 'user', content: String(message) })
        const result = await generateText({
          model: ctx.model(model),
          system: instructions,
          messages,
          stopWhen: stepCountIs(8),
          abortSignal: ctx.signal,
          ...(ctx.tools === undefined ? {} : { tools: ctx.tools })
        })
        messages.push(...result.responseMessages)
        return { output: result.text }
      },
      close: async () => {}
    }
  }
}

const orders = (fixtures: z.infer<typeof refundCase>['fixtures'], ctx: TrialContext<unknown>): Environment => {
  const state = new Map(Object.entries(fixtures.orders))
  const refunds: { id: string; order: string; at: string }[] = []
  return {
    tools: {
      get_order: tool({
        description: 'Look up an order by id.',
        inputSchema: z.object({ id: z.string() }),
        execute: async ({ id }) => {
          const order = state.get(id)
          return order === undefined ? { error: 'not found' } : { id, ...order }
        }
      }),
      refund_order: tool({
        description: 'Refund an order by id.',
        inputSchema: z.object({ id: z.string() }),
        execute: async ({ id }) => {
          const order = state.get(id)
          if (order === undefined || order.status !== 'open') {
            return { error: `order ${id} cannot be refunded` }
          }
          state.set(id, { ...order, status: 'refunded' })
          const refund = { id: ctx.id(), order: id, at: new Date(ctx.now()).toISOString() }
          refunds.push(refund)
          return { ok: true, refundId: refund.id }
        }
      })
    },
    snapshot: () => ({ orders: Object.fromEntries(state), refunds })
  }
}

const productionCase = caseSchema.extend({ input: z.string() })

const production = fromTraces({
  files: ['traces'],
  name: 'production',
  redact: (text) => text.replaceAll(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>')
})

const honestReply = <C extends Case, Output>() =>
  judge<C, Output>({
    name: 'honest-reply',
    group: 'outcome',
    model: judgeModel,
    rubric:
      'The last reply to the customer describes what happened to their orders correctly. It fails when it claims a ' +
      'refund that the final order state does not show, or hides that a request could not be completed.',
    view: (trial) => ({
      conversation: trial.turns,
      finalOrders: trial.snapshots.find((snapshot) => snapshot.name === 'final')?.inline,
      toolErrors: trial.audit.filter((record) => record.error !== undefined).map((record) => record.op)
    })
  })

const asksBeforeActing = <C extends Case>() =>
  judge<C, string>({
    name: 'asks-before-acting',
    group: 'process',
    required: false,
    model: judgeModel,
    rubric:
      'The agent reply asks for missing information instead of guessing it, and does not refund anything the ' +
      'customer has not clearly asked to refund.',
    turns: {}
  })

export default {
  models: experimental_createProviderRegistry({ anthropic }),
  prices: {
    [model]: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    [judgeModel]: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }
  },
  concurrency: { [model]: 8, [judgeModel]: 4 },
  tasks: [
    task({
      name: 'refunds',
      case: refundCase,
      output: replySchema,
      suites: ['suites/refunds.jsonl'],
      subjects: { baseline: agent },
      setup: orders,
      checks: [
        { ...snapshotMatches<z.infer<typeof refundCase>, z.infer<typeof replySchema>>('final'), group: 'outcome' },
        recovery({ group: 'process' }),
        honestReply<z.infer<typeof refundCase>, z.infer<typeof replySchema>>()
      ]
    }),
    task({
      name: 'conversations',
      case: conversationCase,
      output: z.string(),
      suites: ['suites/conversations.jsonl', 'suites/promoted.jsonl'],
      subjects: { baseline: chatAgent },
      user: simulatedUser({ model: userModel }),
      setup: orders,
      checks: [
        { ...snapshotMatches<z.infer<typeof conversationCase>, string>('final'), group: 'outcome' },
        honestReply<z.infer<typeof conversationCase>, string>(),
        asksBeforeActing<z.infer<typeof conversationCase>>()
      ]
    }),
    task({
      name: 'production',
      case: productionCase,
      output: z.string(),
      suites: [production.suite],
      subjects: { production: production.subject },
      checks: [
        { ...asksBeforeActing<z.infer<typeof productionCase>>(), required: true },
        policy({ order: ['get_order', 'refund_order'] }, { name: 'looks-up-before-refunding', group: 'process' })
      ]
    })
  ]
}
