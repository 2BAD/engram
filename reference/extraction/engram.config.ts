import { caseSchema, field, fromFunction, judge, task } from '@2bad/engram'
import { anthropic } from '@ai-sdk/anthropic'
import { experimental_createProviderRegistry, generateText, Output } from 'ai'
import { z } from 'zod'

const topics = ['billing', 'shipping', 'account', 'other'] as const

const ticketSchema = z.object({ topic: z.enum(topics), sentiment: z.enum(['positive', 'neutral', 'negative']) })

const ticketCase = caseSchema.extend({
  input: z.object({ text: z.string() }),
  expected: ticketSchema.partial().optional()
})

const prompt = 'Classify the support ticket by topic and sentiment.'

const classify = (model: string) =>
  fromFunction<{ text: string }, z.infer<typeof ticketSchema>>(
    () => ({
      runtime: { name: 'ai-sdk' },
      models: [{ role: 'classifier', id: model, params: { temperature: 0 } }],
      prompts: { system: prompt },
      tools: [],
      components: [],
      limits: {}
    }),
    async (ctx) => {
      const result = await generateText({
        model: ctx.model(model),
        system: prompt,
        prompt: ctx.input.text,
        output: Output.object({ schema: ticketSchema }),
        abortSignal: ctx.signal
      })
      return result.output
    }
  )

const ticketView = (trial: { output?: z.infer<typeof ticketSchema> }, testCase: z.infer<typeof ticketCase>) => ({
  ticket: testCase.input.text,
  predictedSentiment: trial.output?.sentiment
})

const sentimentFits = judge({
  name: 'sentiment-fits',
  model: 'anthropic:claude-sonnet-5-5',
  rubric: 'The predicted sentiment describes how the customer feels in the ticket.',
  view: ticketView
})

export default {
  models: experimental_createProviderRegistry({ anthropic }),
  prices: {
    'anthropic:claude-haiku-5-5': {
      input: 0.1,
      output: 0.5,
      cacheRead: 0.01,
      cacheWrite: 0.125,
      tiers: [{ above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }]
    },
    'anthropic:claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }
  },
  concurrency: { 'anthropic:claude-haiku-5-5': 4, 'anthropic:claude-sonnet-5-5': 2 },
  tasks: [
    task({
      name: 'ticket-classification',
      case: ticketCase,
      output: ticketSchema,
      suites: ['suites/tickets.jsonl'],
      subjects: {
        small: classify('anthropic:claude-haiku-5-5'),
        large: classify('anthropic:claude-sonnet-5-5')
      },
      checks: [field('topic'), field('sentiment'), sentimentFits]
    })
  ]
}
