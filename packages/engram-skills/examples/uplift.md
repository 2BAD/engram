# Uplift

```ts
import { caseSchema, type Score, task } from '@2bad/engram'
import { type SkillMode, skillSubject } from '@2bad/engram-skills'
import { z } from 'zod'

const skillsDir = new URL('./skills', import.meta.url).pathname
const subject = (mode: SkillMode) =>
  skillSubject({ skillsDir, target: 'changelog', mode, model: 'claude-haiku-5-5', maxTurns: 8 })

type Diff = { changed: Record<string, { before: string; after: string }> }

export const uplift = task({
  name: 'uplift',
  case: caseSchema.extend({
    input: z.object({ prompt: z.string() }),
    fixtures: z.object({ files: z.record(z.string(), z.string()) })
  }),
  output: z.object({ text: z.string(), loadedSkills: z.array(z.string()), decision: z.string() }),
  suites: ['suites/uplift.jsonl'],
  subjects: { off: subject('off'), on: subject('on'), forced: subject('forced') },
  checks: [
    {
      name: 'unreleased-entry',
      run: (trial): Score[] => {
        const diff = trial.snapshots.find((snapshot) => snapshot.name === 'workspace.diff')?.inline as Diff | undefined
        const after = diff?.changed['CHANGELOG.md']?.after ?? ''
        return [
          { name: 'unreleased-entry', pass: after.includes('## [Unreleased]\n\n### Added'), source: { kind: 'code' } }
        ]
      }
    }
  ]
})
```

```sh
npx engram run --task uplift -k 5
npx engram score
npx engram compare @ --variants off,on
```

## Modes

```text
off      the target skill is not installed, distractors are
on       the target skill is installed with the distractors
forced   the skill text is added to the system prompt
```

`off` against `on` measures what the skill adds when the agent finds it.
`on` against `forced` measures how much is lost when the agent does not load it.

## Workspaces

`fixtures.files` maps paths to file contents for the trial's workspace.
The `workspace.diff` snapshot holds the added, removed and changed files, without the installed skills.
