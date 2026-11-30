import { generateText, type LanguageModel, type ModelMessage } from 'ai'
import { z } from 'zod'
import type { Trial } from '~/trial.ts'

export const simulatorConfigSchema = z.object({ model: z.string(), prompt: z.string() })

export type SimulatorConfig = z.infer<typeof simulatorConfigSchema>

export type SimulatorContext = {
  instructions: string
  turns: Trial['turns']
  model: (id: string) => LanguageModel
  signal: AbortSignal
}

export type SimulatedUser = {
  describe: () => SimulatorConfig
  next: (ctx: SimulatorContext) => Promise<string | undefined>
}

export const stopToken = '###STOP###'

export const defaultUserPrompt = [
  'You are playing the user in a conversation with an AI assistant. Follow the instructions below.',
  "Write only the user's next message: one short message at a time, in plain words, with no notes or reasoning.",
  'Reveal information only when the assistant asks for it or when it is needed to make progress.',
  'Never invent facts that are not in the instructions. If you are asked for something you do not know, say so.',
  "Do not do the assistant's work for it and do not act as the assistant.",
  `When your goal is met, or the assistant clearly cannot meet it, reply with only ${stopToken}.`
].join('\n')

const emptyMessage = '(empty message)'

const asText = (value: unknown): string => {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '')
  return text.trim() === '' ? emptyMessage : text
}

const withoutReasoning = (text: string): string =>
  text.replaceAll(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/g, '').trim()

export const simulatedUser = (options: { model: string; prompt?: string }): SimulatedUser => {
  const prompt = options.prompt ?? defaultUserPrompt
  return {
    describe: () => ({ model: options.model, prompt }),
    next: async (ctx) => {
      const messages: ModelMessage[] = ctx.turns.flatMap((turn): ModelMessage[] => [
        { role: 'assistant', content: asText(turn.user) },
        { role: 'user', content: asText(turn.reply) }
      ])
      const result = await generateText({
        model: ctx.model(options.model),
        system: `${prompt}\n\nInstructions:\n${ctx.instructions}`,
        messages,
        abortSignal: ctx.signal
      })
      const text = withoutReasoning(result.text)
      if (text.includes(stopToken)) {
        return undefined
      }
      if (text === '') {
        throw new Error('the simulated user returned an empty message')
      }
      return text
    }
  }
}
