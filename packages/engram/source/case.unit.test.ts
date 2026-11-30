import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { caseSchema, hashCase } from '~/case.ts'

const base = caseSchema.parse({ id: 'refund-1', input: { text: 'refund please' }, expected: { topic: 'billing' } })

describe('caseSchema', () => {
  it('defaults tags to an empty list', () => {
    expect(base.tags).toEqual([])
  })

  it('needs maxTurns on a scenario', () => {
    expect(caseSchema.safeParse({ id: 'c', input: 'hi', scenario: { script: ['more'] } }).success).toBe(false)
    expect(caseSchema.safeParse({ id: 'c', input: 'hi', scenario: { script: ['more'], maxTurns: 3 } }).success).toBe(
      true
    )
  })

  it('requires input', () => {
    expect(caseSchema.safeParse({ id: 'empty' }).success).toBe(false)
  })

  it('accepts falsy input values', () => {
    expect(caseSchema.safeParse({ id: 'zero', input: 0 }).success).toBe(true)
  })

  it('rejects an unknown split', () => {
    expect(caseSchema.safeParse({ id: 'x', input: 1, split: 'train' }).success).toBe(false)
  })

  it('can be extended by projects', () => {
    const projectSchema = caseSchema.extend({ locale: z.enum(['en', 'de']) })
    expect(projectSchema.parse({ id: 'x', input: 1, locale: 'de' }).locale).toBe('de')
    expect(projectSchema.safeParse({ id: 'x', input: 1 }).success).toBe(false)
  })
})

describe('hashCase', () => {
  it('changes only the label hash when a label is fixed', () => {
    const fixed = hashCase({ ...base, expected: { topic: 'refunds' } })
    expect(fixed.inputHash).toBe(hashCase(base).inputHash)
    expect(fixed.labelHash).not.toBe(hashCase(base).labelHash)
  })

  it('changes the input hash when fixtures change', () => {
    expect(hashCase({ ...base, fixtures: { user: 'u1' } }).inputHash).not.toBe(hashCase(base).inputHash)
  })

  it('changes the input hash when faults or the scenario change', () => {
    const scenario = caseSchema.shape.scenario.parse({ instructions: 'want a refund', maxTurns: 4 })
    expect(hashCase({ ...base, scenario }).inputHash).not.toBe(hashCase(base).inputHash)
    expect(hashCase({ ...base, scenario: { ...scenario, maxTurns: 6 } }).inputHash).not.toBe(
      hashCase({ ...base, scenario }).inputHash
    )
    expect(hashCase({ ...base, faults: [{ tool: 'a', call: 1, throw: 'x' }] }).inputHash).not.toBe(
      hashCase(base).inputHash
    )
  })

  it('changes the label hash when the rubric changes', () => {
    expect(hashCase({ ...base, rubric: 'polite' }).labelHash).not.toBe(hashCase(base).labelHash)
  })

  it('ignores id, tags and metadata', () => {
    const renamed = { ...base, id: 'other', tags: ['critical'], split: 'test' as const, origin: 'promoted' as const }
    expect(hashCase(renamed)).toEqual(hashCase(base))
  })
})
