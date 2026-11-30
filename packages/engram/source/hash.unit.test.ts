import { describe, expect, it } from 'vitest'
import { contentHash } from '~/hash.ts'

describe('contentHash', () => {
  it('ignores key order at every depth', () => {
    expect(contentHash({ a: 1, b: { c: 2, d: 3 } })).toBe(contentHash({ b: { d: 3, c: 2 }, a: 1 }))
  })

  it('treats undefined properties as absent', () => {
    expect(contentHash({ a: 1, b: undefined })).toBe(contentHash({ a: 1 }))
  })

  it('keeps array order significant', () => {
    expect(contentHash([1, 2])).not.toBe(contentHash([2, 1]))
  })

  it('distinguishes values of different types', () => {
    expect(contentHash('1')).not.toBe(contentHash(1))
    expect(contentHash(null)).not.toBe(contentHash({}))
  })

  it('hashes undefined like null', () => {
    expect(contentHash(undefined)).toBe(contentHash(null))
  })
})
