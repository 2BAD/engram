import { describe, expect, it } from 'vitest'
import { scoreSchema } from '~/score.ts'

describe('scoreSchema', () => {
  it('accepts nested member scores', () => {
    const score = scoreSchema.parse({
      name: 'tone',
      pass: true,
      source: { kind: 'judge', model: 'judge-model' },
      parts: [
        {
          name: 'tone',
          label: 'polite',
          probs: { polite: 0.7, rude: 0.3 },
          confidence: 0.7,
          source: { kind: 'classifier' }
        },
        { name: 'tone', pass: true, reasoning: 'thanks the user', source: { kind: 'judge' } }
      ]
    })
    expect(score.parts?.[0]?.probs?.['polite']).toBe(0.7)
  })

  it('rejects probabilities outside 0 to 1', () => {
    const result = scoreSchema.safeParse({ name: 'x', probs: { a: 1.2 }, source: { kind: 'classifier' } })
    expect(result.success).toBe(false)
  })

  it('requires a source', () => {
    expect(scoreSchema.safeParse({ name: 'x', pass: true }).success).toBe(false)
  })
})
