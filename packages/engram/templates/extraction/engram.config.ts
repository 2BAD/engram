import { anthropic } from '@ai-sdk/anthropic'
import { caseSchema, field, fromFunction, judge, task } from '@2bad/engram'
import { experimental_createProviderRegistry, generateText, Output } from 'ai'
import { z } from 'zod'

const model = 'anthropic:claude-haiku-5-5'
const system = 'Classify the support ticket by topic and sentiment.'

const ticket = z.object({
  topic: z.enum(['billing', 'shipping', 'account', 'other']),
  sentiment: z.enum(['positive', 'neutral', 'negative'])
})

const ticketCase = caseSchema.extend({
  input: z.object({ text: z.string() }),
  expected: ticket.partial().optional()
})

const classify = fromFunction<{ text: string }, z.infer<typeof ticket>>(
  () => ({
    runtime: { name: 'ai-sdk' },
    models: [{ role: 'classifier', id: model }],
    prompts: { system },
    tools: [],
    components: [],
    limits: {}
  }),
  async (ctx) => {
    const result = await generateText({
      model: ctx.model(model),
      system,
      prompt: ctx.input.text,
      output: Output.object({ schema: ticket }),
      abortSignal: ctx.signal
    })
    return result.output
  }
)

export default {
  models: experimental_createProviderRegistry({ anthropic }),
  prices: { [model]: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } },
  tasks: [
    task({
      name: 'tickets',
      case: ticketCase,
      output: ticket,
      suites: ['suites/tickets.jsonl'],
      subjects: { baseline: classify },
      checks: [
        field('topic'),
        field('sentiment'),
        judge<z.infer<typeof ticketCase>, z.infer<typeof ticket>>({
          name: 'sentiment-fits',
          model: 'anthropic:claude-sonnet-5-5',
          required: false,
          rubric: 'The predicted sentiment describes how the customer feels in the ticket.',
          view: (trial, testCase) => ({ ticket: testCase.input.text, sentiment: trial.output?.sentiment })
        })
      ]
    })
  ]
}
