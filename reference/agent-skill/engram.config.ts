import { caseSchema, type Score, task, type TypedTrial } from '@2bad/engram'
import { type SkillMode, type SkillReply, skillVariant } from '@2bad/engram-skills'
import { z } from 'zod'

const skillsDir = new URL('./skills', import.meta.url).pathname
const model = 'claude-haiku-5-5'

const variant = (mode: SkillMode, stopAtFirstDecision: boolean) =>
  skillVariant({
    skillsDir,
    target: 'changelog',
    mode,
    model,
    maxTurns: stopAtFirstDecision ? 3 : 8,
    stopAtFirstDecision
  })

const reply = z.object({ text: z.string(), loadedSkills: z.array(z.string()), decision: z.string() })

const triggerCase = caseSchema.extend({
  input: z.object({ prompt: z.string() }),
  expected: z.object({ triggers: z.boolean() }).optional()
})

const upliftCase = caseSchema.extend({
  input: z.object({ prompt: z.string() }),
  fixtures: z.object({ files: z.record(z.string(), z.string()) }),
  expected: z.object({ section: z.string(), keyword: z.string(), issue: z.string().optional() })
})

type UpliftCase = z.infer<typeof upliftCase>
type Diff = { changed: Record<string, { before: string; after: string }> }

const code = { kind: 'code' } as const

const changelogAfter = (trial: TypedTrial<SkillReply>): { before: string; after: string } | undefined => {
  const diff = trial.snapshots.find((snapshot) => snapshot.name === 'workspace.diff')?.inline as Diff | undefined
  return diff?.changed['CHANGELOG.md']
}

const entry = (trial: TypedTrial<SkillReply>, testCase: UpliftCase): { line: string; section?: string } | undefined => {
  const change = changelogAfter(trial)
  if (change === undefined) {
    return undefined
  }
  const before = new Set(change.before.split('\n'))
  let section: string | undefined
  let unreleased = false
  for (const line of change.after.split('\n')) {
    if (line.startsWith('## ')) {
      unreleased = line.startsWith('## [Unreleased]')
      section = undefined
    } else if (line.startsWith('### ')) {
      section = line.slice(4).trim()
    } else if (
      line.startsWith('- ') &&
      !before.has(line) &&
      line.toLowerCase().includes(testCase.expected.keyword.toLowerCase())
    ) {
      return { line, ...(unreleased && section !== undefined ? { section } : {}) }
    }
  }
  return undefined
}

const check = (
  name: string,
  run: (trial: TypedTrial<SkillReply>, testCase: UpliftCase) => Omit<Score, 'name' | 'source'>
) => ({
  name,
  needs: name === 'updated' ? [] : ['updated'],
  run: (trial: TypedTrial<SkillReply>, testCase: UpliftCase): Score[] => [
    { name, source: code, ...run(trial, testCase) }
  ]
})

const upliftChecks = [
  check('updated', (trial, testCase) => ({ pass: entry(trial, testCase) !== undefined })),
  check('right-section', (trial, testCase) => {
    const found = entry(trial, testCase)
    return {
      pass: found?.section === testCase.expected.section,
      reasoning: `entry is under ${found?.section ?? 'no Unreleased section'}`
    }
  }),
  check('issue-reference', (trial, testCase) =>
    testCase.expected.issue === undefined
      ? { skipped: true }
      : { pass: entry(trial, testCase)?.line.trimEnd().endsWith(`(#${testCase.expected.issue})`) === true }
  ),
  check('no-trailing-period', (trial, testCase) => ({
    pass: entry(trial, testCase)?.line.trimEnd().endsWith('.') === false
  })),
  check('no-new-version', (trial) => {
    const change = changelogAfter(trial)
    const versions = (text: string) => text.split('\n').filter((line) => line.startsWith('## [')).length
    return { pass: change !== undefined && versions(change.after) === versions(change.before) }
  })
]

export default {
  prices: {
    [`anthropic:${model}`]: {
      input: 0.1,
      output: 0.5,
      cacheRead: 0.01,
      cacheWrite: 0.125,
      tiers: [{ above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }]
    }
  },
  tasks: [
    task({
      name: 'changelog-trigger',
      case: triggerCase,
      output: reply,
      suites: ['suites/trigger.jsonl'],
      variants: { on: variant('on', true) },
      checks: () => [
        {
          name: 'triggered',
          run: (trial, testCase) => {
            const loaded = trial.output?.decision === 'changelog'
            const expected = testCase.expected?.triggers
            return [
              {
                name: 'triggered',
                label: trial.output?.decision ?? 'none',
                ...(expected === undefined ? { skipped: true } : { pass: loaded === expected }),
                source: code
              }
            ]
          }
        }
      ]
    }),
    task({
      name: 'changelog-uplift',
      case: upliftCase,
      output: reply,
      suites: ['suites/uplift.jsonl'],
      variants: { off: variant('off', false), on: variant('on', false), forced: variant('forced', false) },
      checks: () => upliftChecks
    })
  ]
}
