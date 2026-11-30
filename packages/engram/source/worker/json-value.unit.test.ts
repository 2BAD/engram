import { describe, expect, it } from 'vitest'
import { findNonJson } from '~/worker/json-value.ts'

describe('findNonJson', () => {
  it('accepts plain JSON values', () => {
    expect(findNonJson({ a: [1, 'x', null, true, { b: 2.5 }] })).toBeUndefined()
    expect(findNonJson(Object.create(null))).toBeUndefined()
  })

  it('reports the path of the first value that does not survive JSON', () => {
    expect(findNonJson({ a: { b: undefined } })).toBe('$.a.b is undefined')
    expect(findNonJson({ a: [1, Number.NaN] })).toBe('$.a[1] is NaN')
    expect(findNonJson({ when: new Date(0) })).toBe('$.when is Date')
    expect(findNonJson({ ids: new Set([1]) })).toBe('$.ids is Set')
    expect(findNonJson({ size: 1n })).toBe('$.size is bigint')
    expect(findNonJson({ run: () => {} })).toBe('$.run is function')
  })

  it('reports circular references', () => {
    const value: Record<string, unknown> = {}
    value['self'] = value
    expect(findNonJson(value)).toBe('$.self is circular')
  })

  it('allows the same object twice when it is not circular', () => {
    const shared = { a: 1 }
    expect(findNonJson([shared, shared])).toBeUndefined()
  })
})
