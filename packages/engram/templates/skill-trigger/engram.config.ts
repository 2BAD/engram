import { caseSchema, type Score, task } from '@2bad/engram'
import { skillSubject } from '@2bad/engram-skills'
import { z } from 'zod'

const skillsDir = new URL('./skills', import.meta.url).pathname
const model = 'claude-haiku-5-5'

export default {
  prices: { [`anthropic:${model}`]: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } },
  tasks: [
    task({
      name: 'trigger',
      case: caseSchema.extend({
        input: z.object({ prompt: z.string() }),
        expected: z.object({ triggers: z.boolean() })
      }),
      output: z.object({ text: z.string(), loadedSkills: z.array(z.string()), decision: z.string() }),
      suites: ['suites/trigger.jsonl'],
      subjects: {
        on: skillSubject({ skillsDir, target: 'example', mode: 'on', model, maxTurns: 3, stopAtFirstDecision: true })
      },
      checks: [
        {
          name: 'triggered',
          run: (trial, testCase): Score[] => [
            {
              name: 'triggered',
              label: trial.output?.decision ?? 'none',
              pass: (trial.output?.decision === 'example') === testCase.expected.triggers,
              source: { kind: 'code' }
            }
          ]
        }
      ]
    })
  ]
}
