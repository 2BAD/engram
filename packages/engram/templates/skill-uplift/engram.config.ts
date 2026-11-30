import { caseSchema, type Score, task } from '@2bad/engram'
import { type SkillMode, skillSubject } from '@2bad/engram-skills'
import { z } from 'zod'

const skillsDir = new URL('./skills', import.meta.url).pathname
const model = 'claude-haiku-5-5'
const subject = (mode: SkillMode) => skillSubject({ skillsDir, target: 'example', mode, model, maxTurns: 8 })

const upliftCase = caseSchema.extend({
  input: z.object({ prompt: z.string() }),
  fixtures: z.object({ files: z.record(z.string(), z.string()) }),
  expected: z.object({ section: z.string(), keyword: z.string() })
})

type Diff = { changed: Record<string, { before: string; after: string }> }

export default {
  prices: { [`anthropic:${model}`]: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } },
  tasks: [
    task({
      name: 'uplift',
      case: upliftCase,
      output: z.object({ text: z.string(), loadedSkills: z.array(z.string()), decision: z.string() }),
      suites: ['suites/uplift.jsonl'],
      subjects: { off: subject('off'), on: subject('on'), forced: subject('forced') },
      checks: [
        {
          name: 'right-section',
          run: (trial, testCase): Score[] => {
            const diff = trial.snapshots.find((snapshot) => snapshot.name === 'workspace.diff')?.inline as
              | Diff
              | undefined
            const after = diff?.changed['CHANGELOG.md']?.after ?? ''
            const unreleased = after.split('## [')[1] ?? ''
            const section = unreleased.split('### ').find((part) => part.startsWith(testCase.expected.section)) ?? ''
            return [
              {
                name: 'right-section',
                pass: section.toLowerCase().includes(testCase.expected.keyword),
                source: { kind: 'code' }
              }
            ]
          }
        }
      ]
    })
  ]
}
