import { afterEach, describe, expect, it, vi } from 'vitest'
import { getImageLoading, getImageSrc, getMaybeProxiedSrcset, getMaybeProxiedUrl } from './utils'

describe('media URL helpers', () => {
  it('proxies absolute media URLs and decodes their entities', () => {
    expect(getMaybeProxiedUrl('/static/', 'https://cdn-telegram.org/a.webp?x=1&amp;y=2'))
      .toBe('/static/https://cdn-telegram.org/a.webp?x=1&y=2')
  })

  it('keeps direct absolute and protocol-relative URLs when the proxy is empty', () => {
    expect(getMaybeProxiedUrl('', 'https://cdn-telegram.org/a.webp'))
      .toBe('https://cdn-telegram.org/a.webp')
    expect(getMaybeProxiedUrl('', '//cdn-telegram.org/a.webp'))
      .toBe('//cdn-telegram.org/a.webp')
  })

  it('keeps relative media URLs direct while normalizing entities', () => {
    expect(getMaybeProxiedUrl('/static/', '/images/a.webp?x=1&amp;y=2'))
      .toBe('/images/a.webp?x=1&y=2')
  })

  it('proxies each absolute srcset candidate separately', () => {
    expect(getMaybeProxiedSrcset('/static/', 'https://cdn-telegram.org/a.webp 1x, https://cdn-telegram.org/b.webp 2x'))
      .toBe('/static/https://cdn-telegram.org/a.webp 1x, /static/https://cdn-telegram.org/b.webp 2x')
  })

  it('proxies protocol-relative candidates', () => {
    expect(getMaybeProxiedSrcset('/static/', '//cdn-telegram.org/a.webp 2x'))
      .toBe('/static///cdn-telegram.org/a.webp 2x')
  })

  it('keeps protocol-relative srcset candidates direct when the proxy is empty', () => {
    expect(getMaybeProxiedSrcset('', '//cdn-telegram.org/a.webp 1x, https://cdn-telegram.org/b.webp 2x'))
      .toBe('//cdn-telegram.org/a.webp 1x, https://cdn-telegram.org/b.webp 2x')
  })

  it('keeps relative candidates out of the static proxy', () => {
    expect(getMaybeProxiedSrcset('/static/', '/images/a.webp 1x'))
      .toBe('/images/a.webp 1x')
  })

  it('normalizes extra spaces around candidates and descriptors', () => {
    expect(getMaybeProxiedSrcset('/static/', '  https://cdn-telegram.org/a.webp   1x  ,  /images/b.webp   2x '))
      .toBe('/static/https://cdn-telegram.org/a.webp 1x, /images/b.webp 2x')
  })
})

describe('getImageLoading', () => {
  it('marks the first posts eager within the viewport budget', () => {
    expect(getImageLoading(0)).toBe('eager')
    expect(getImageLoading(1)).toBe('eager')
    expect(getImageLoading(2)).toBe('eager')
  })

  it('lazily loads everything beyond the eager budget', () => {
    expect(getImageLoading(3)).toBe('lazy')
    expect(getImageLoading(10)).toBe('lazy')
  })
})

describe('getImageSrc', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('serves images through the Vercel Image Optimization endpoint on Vercel', () => {
    vi.stubEnv('VERCEL', '1')

    expect(getImageSrc('/static/', 'https://cdn-telegram.org/a.webp', 640))
      .toBe(`/_vercel/image?url=${encodeURIComponent('https://cdn-telegram.org/a.webp')}&w=640&q=75`)
  })

  it('normalizes protocol-relative URLs before hitting the optimizer', () => {
    vi.stubEnv('VERCEL', '1')

    expect(getImageSrc('/static/', '//telesco.pe/file/a.webp', 1280, 80))
      .toBe(`/_vercel/image?url=${encodeURIComponent('https://telesco.pe/file/a.webp')}&w=1280&q=80`)
  })

  it('falls back to the static proxy for non-default whitelist hosts', () => {
    vi.stubEnv('VERCEL', '1')

    expect(getImageSrc('/static/', 'https://example.org/a.webp', 640))
      .toBe('/static/https://example.org/a.webp')
  })

  it('falls back to the static proxy for invalid URLs', () => {
    vi.stubEnv('VERCEL', '1')

    expect(getImageSrc('/static/', 'not-a-url', 640))
      .toBe('/static/not-a-url')
  })

  it('uses the static proxy when Vercel is unavailable', () => {
    expect(getImageSrc('/static/', 'https://cdn-telegram.org/a.webp', 640))
      .toBe('/static/https://cdn-telegram.org/a.webp')
  })
})
