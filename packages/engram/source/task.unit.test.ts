import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { caseSchema } from '~/case.ts'
import { task } from '~/task.ts'

describe('task', () => {
  it('builds the checks with the constructors and keeps the rest of the definition', () => {
    const built = task({
      name: 'echo',
      case: caseSchema,
      output: z.string(),
      suites: ['suites/echo.jsonl'],
      subjects: {},
      checks: ({ expect: expected, judge }) => [
        expected(),
        judge({ name: 'polite', model: 'mock:judge', rubric: 'Reply is polite.' })
      ]
    })
    expect(built).toMatchObject({ name: 'echo', suites: ['suites/echo.jsonl'] })
    expect(built.checks.map((check) => check.name)).toEqual(['expected', 'polite'])
  })
})
