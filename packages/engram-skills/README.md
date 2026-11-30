# @2bad/engram-skills

Agent Skill evals for engram: trigger and uplift on the Claude Agent SDK.

- Trigger precision and recall against distractor skills
- Uplift as a paired comparison of the agent without, with and forced to use a skill
- Each skill hashed into the variant configuration
- Every trial in its own workspace, with the file diff stored

## Install

```sh
npm install --save-dev @2bad/engram @2bad/engram-skills @anthropic-ai/claude-agent-sdk zod
```

Node.js 26 or later. ESM only. The Claude Agent SDK needs `ANTHROPIC_API_KEY`.

## Quick start

```ts
// engram.config.ts
import { caseSchema, type Score, task } from '@2bad/engram'
import { skillSubject } from '@2bad/engram-skills'
import { z } from 'zod'

const skillsDir = new URL('./skills', import.meta.url).pathname

export default {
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
        on: skillSubject({
          skillsDir,
          target: 'changelog',
          mode: 'on',
          model: 'claude-haiku-5-5',
          maxTurns: 3,
          stopAtFirstDecision: true
        })
      },
      checks: [
        {
          name: 'triggered',
          run: (trial, testCase): Score[] => [
            {
              name: 'triggered',
              label: trial.output?.decision ?? 'none',
              pass: (trial.output?.decision === 'changelog') === testCase.expected.triggers,
              source: { kind: 'code' }
            }
          ]
        }
      ]
    })
  ]
}
```

```jsonl
{"id":"add-entry","input":{"prompt":"Add a changelog entry for the new export button."},"expected":{"triggers":true}}
{"id":"fix-typo","input":{"prompt":"Fix the typo in the README title."},"expected":{"triggers":false}}
```

`skillsDir` holds one directory per skill with a `SKILL.md`. Every other skill in it is a distractor.
`decision` is the first skill the agent loads, or `none` when it answers without one.

`npx engram init skill-trigger` writes a full project with a guide.

## Examples

- [Uplift](examples/uplift.md): measure what a skill changes in the agent's work

## API

```ts
skillSubject(options: {
  skillsDir: string
  target: string
  mode: 'off' | 'on' | 'forced'
  model: string
  distractors?: string[]
  maxTurns?: number
  stopAtFirstDecision?: boolean
}): Subject<{ prompt: string }, { text: string; loadedSkills: string[]; decision: string }>
discoverSkills(skillsDir: string): Map<string, Record<string, string>>
```

## License

MIT
