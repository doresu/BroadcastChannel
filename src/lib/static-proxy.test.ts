import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStaticProxyResponse, isStaticProxyWhitelisted, resolveStaticProxyTarget } from './static-proxy'

describe('static proxy target handling', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('accepts whitelisted Telegram CDN targets', () => {
    vi.stubEnv('TARGET_WHITELIST', undefined)

    expect(isStaticProxyWhitelisted(new URL('https://cdn-telegram.org/a.png'))).toBe(true)
  })

  it('continues to accept t.me and telegram.me targets', () => {
    expect(isStaticProxyWhitelisted(new URL('https://t.me/i/emoji/1.webp'))).toBe(true)
    expect(isStaticProxyWhitelisted(new URL('https://telegram.me/i/emoji/1.webp'))).toBe(true)
  })

  it('rejects lookalike domains', () => {
    expect(isStaticProxyWhitelisted(new URL('https://eviltelegram.org/a.png'))).toBe(false)
  })

  it('appends configured domains and their subdomains', () => {
    vi.stubEnv('TARGET_WHITELIST', 'a.com,b.com')

    expect(isStaticProxyWhitelisted(new URL('https://a.com/a.png'))).toBe(true)
    expect(isStaticProxyWhitelisted(new URL('http://cdn.a.com/a.png'))).toBe(true)
    expect(isStaticProxyWhitelisted(new URL('https://b.com/a.png'))).toBe(true)
    expect(isStaticProxyWhitelisted(new URL('https://assets.b.com/a.png'))).toBe(true)
    expect(isStaticProxyWhitelisted(new URL('https://t.me/a.png'))).toBe(true)
  })

  it('rejects configured-domain lookalikes and unsupported protocols', () => {
    vi.stubEnv('TARGET_WHITELIST', 'a.com')

    expect(isStaticProxyWhitelisted(new URL('https://evila.com/a.png'))).toBe(false)
    expect(isStaticProxyWhitelisted(new URL('https://a.com.evil.example/a.png'))).toBe(false)
    expect(isStaticProxyWhitelisted(new URL('ftp://a.com/a.png'))).toBe(false)
  })

  it('does not allow invalid configured entries', () => {
    vi.stubEnv('TARGET_WHITELIST', 'https://evil.example,evil.example:443,*.evil.example,127.0.0.1,localhost')

    expect(isStaticProxyWhitelisted(new URL('https://evil.example/a.png'))).toBe(false)
    expect(isStaticProxyWhitelisted(new URL('https://sub.evil.example/a.png'))).toBe(false)
    expect(isStaticProxyWhitelisted(new URL('https://127.0.0.1/a.png'))).toBe(false)
    expect(isStaticProxyWhitelisted(new URL('https://localhost/a.png'))).toBe(false)
    expect(isStaticProxyWhitelisted(new URL('https://telegram.me/a.png'))).toBe(true)
  })

  it('normalizes protocol-relative targets to HTTPS', () => {
    expect(resolveStaticProxyTarget('//cdn-telegram.org/a.png').toString()).toBe('https://cdn-telegram.org/a.png')
  })
})

describe('createStaticProxyResponse redirect handling', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  function stubFetch(handler: (url: string) => Response): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async (url: string) => handler(url))
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  const request = new Request('https://example.com/static/xyz')

  it('returns the upstream response for a non-redirect whitelisted target', async () => {
    stubFetch(() => new Response('asset body', { status: 200 }))

    const response = await createStaticProxyResponse(request, 'https://cdn-telegram.org/a.png')

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('asset body')
  })

  it('rejects a redirect from a whitelisted domain to an internal address (SSRF guard)', async () => {
    const fetchMock = stubFetch(() => new Response(null, {
      status: 302,
      headers: { location: 'http://169.254.169.254/latest/meta-data/' },
    }))

    const response = await createStaticProxyResponse(request, 'https://cdn-telegram.org/a.png')

    expect(response.status).toBe(403)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects a redirect from a whitelisted domain to a lookalike domain', async () => {
    const fetchMock = stubFetch(() => new Response(null, {
      status: 301,
      headers: { location: 'https://eviltelegram.org/a.png' },
    }))

    const response = await createStaticProxyResponse(request, 'https://t.me/a.png')

    expect(response.status).toBe(403)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects a protocol-relative redirect to a non-whitelisted host', async () => {
    const fetchMock = stubFetch(() => new Response(null, {
      status: 302,
      headers: { location: '//169.254.169.254/x' },
    }))

    const response = await createStaticProxyResponse(request, 'https://cdn-telegram.org/a.png')

    expect(response.status).toBe(403)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('follows a redirect that stays within the whitelist', async () => {
    const fetchMock = stubFetch((url) => {
      if (url === 'https://cdn-telegram.org/a.png') {
        return new Response(null, { status: 302, headers: { location: 'https://telegram.me/b.png' } })
      }

      if (url === 'https://telegram.me/b.png') {
        return new Response('final body', { status: 200 })
      }

      throw new Error(`unexpected fetch to ${url}`)
    })

    const response = await createStaticProxyResponse(request, 'https://cdn-telegram.org/a.png')

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('final body')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('stops following a redirect loop after the hop limit', async () => {
    const fetchMock = stubFetch(() => new Response(null, {
      status: 302,
      headers: { location: 'https://cdn-telegram.org/loop' },
    }))

    const response = await createStaticProxyResponse(request, 'https://cdn-telegram.org/loop')

    expect(response.status).toBe(502)
    expect(fetchMock).toHaveBeenCalledTimes(6) // initial fetch + 5 redirects
  })

  it('rejects an invalid initial target', async () => {
    const fetchMock = stubFetch(() => {
      throw new Error('should not fetch')
    })

    const response = await createStaticProxyResponse(request, 'not a url')

    expect(response.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
