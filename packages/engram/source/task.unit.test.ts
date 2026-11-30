import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { caseSchema } from '~/case.ts'
import { task } from '~/task.ts'

describe('task', () => {
  it('returns the definition unchanged', () => {
    const definition = {
      name: 'echo',
      case: caseSchema,
      output: z.string(),
      suites: ['suites/echo.jsonl'],
      subjects: {},
      checks: []
    }
    expect(task(definition)).toBe(definition)
  })
})
