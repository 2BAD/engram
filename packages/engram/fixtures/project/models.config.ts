import { customProvider, experimental_createProviderRegistry, generateText } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { caseSchema, fromFunction, task } from '../../source/index.ts'

const slow = new MockLanguageModelV4({
  doGenerate: async () => {
    await new Promise((resolve) => setTimeout(resolve, 150))
    return {
      content: [{ type: 'text', text: 'ok' }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 100, text: 100, reasoning: 0 }
      },
      warnings: []
    }
  }
})

const describe = () => ({
  runtime: { name: 'fixture' },
  models: [],
  prompts: {},
  tools: [],
  components: [],
  limits: {}
})

const callsModel = fromFunction<unknown, { text: string }>(describe, async (ctx) => {
  const result = await generateText({ model: ctx.model('mock:slow'), prompt: 'hi' })
  return { text: result.text }
})

export default {
  models: experimental_createProviderRegistry({ mock: customProvider({ languageModels: { slow } }) }),
  prices: { 'mock:slow': { input: 1, output: 10 } },
  concurrency: { 'mock:slow': 1 },
  tasks: [
    task({
      name: 'models',
      case: caseSchema,
      output: caseSchema.shape.expected,
      suites: ['suites/basic.jsonl'],
      subjects: { callsModel },
      checks: []
    })
  ]
}
