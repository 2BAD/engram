import { describe, expect, it } from 'vitest'
import { jsonSchemas } from '~/schemas.ts'

describe('jsonSchemas', () => {
  it('describes every stored record type', () => {
    const schemas = jsonSchemas()
    expect(Object.keys(schemas)).toEqual([
      'case',
      'trial',
      'score',
      'scoreRecord',
      'runMeta',
      'systemConfig',
      'baseline'
    ])
    expect(schemas['trial']).toMatchObject({
      type: 'object',
      required: expect.arrayContaining(['schemaVersion', 'trace', 'audit'])
    })
    expect(schemas['case']).toMatchObject({ required: ['id', 'input'] })
  })

  it('keeps nested scores recursive', () => {
    expect(JSON.stringify(jsonSchemas()['score'])).toContain('"$ref"')
  })
})
