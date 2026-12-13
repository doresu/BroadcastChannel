import { describe, expect, it } from 'vitest'
import { getAdjacentLightboxIndices, wrapLightboxIndex } from './lightbox'

describe('wrapLightboxIndex', () => {
  it('wraps positive indices forward within bounds', () => {
    expect(wrapLightboxIndex(0, 4)).toBe(0)
    expect(wrapLightboxIndex(3, 4)).toBe(3)
    expect(wrapLightboxIndex(4, 4)).toBe(0)
    expect(wrapLightboxIndex(5, 4)).toBe(1)
  })

  it('wraps negative indices backward within bounds', () => {
    expect(wrapLightboxIndex(-1, 4)).toBe(3)
    expect(wrapLightboxIndex(-4, 4)).toBe(0)
    expect(wrapLightboxIndex(-5, 4)).toBe(3)
  })

  it('handles single-item and zero-item lists safely', () => {
    expect(wrapLightboxIndex(0, 1)).toBe(0)
    expect(wrapLightboxIndex(2, 1)).toBe(0)
    expect(wrapLightboxIndex(-1, 1)).toBe(0)
    expect(wrapLightboxIndex(0, 0)).toBe(0)
    expect(wrapLightboxIndex(-2, 0)).toBe(0)
  })
})

describe('getAdjacentLightboxIndices', () => {
  it('returns empty list for 0 or 1 image', () => {
    expect(getAdjacentLightboxIndices(0, 0)).toEqual([])
    expect(getAdjacentLightboxIndices(0, 1)).toEqual([])
  })

  it('returns only the single other index for 2 images', () => {
    expect(getAdjacentLightboxIndices(0, 2)).toEqual([1])
    expect(getAdjacentLightboxIndices(1, 2)).toEqual([0])
  })

  it('returns wrapped previous and next indices for 5 images', () => {
    expect(getAdjacentLightboxIndices(0, 5)).toEqual([4, 1])
    expect(getAdjacentLightboxIndices(2, 5)).toEqual([1, 3])
    expect(getAdjacentLightboxIndices(4, 5)).toEqual([3, 0])
  })
})
