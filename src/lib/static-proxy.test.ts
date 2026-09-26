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

  it('advertises Accept-Ranges: bytes so media can stream in ranges', async () => {
    stubFetch(() => new Response('partial body', {
      status: 206,
      headers: { 'content-range': 'bytes 0-11/100', 'content-length': '12' },
    }))

    const response = await createStaticProxyResponse(request, 'https://cdn-telegram.org/video.mp4')

    expect(response.status).toBe(206)
    expect(response.headers.get('Accept-Ranges')).toBe('bytes')
    // 206 partial responses must not be pinned with the immutable long cache,
    // otherwise a future full 200 would conflict with partial segments at the edge.
    expect(response.headers.get('Cache-Control')).toBeNull()
  })

  it('streams a range request through Range segments', async () => {
    const fetchMock = stubFetch(() => new Response('partial body', {
      status: 206,
      headers: { 'content-range': 'bytes 500-511/5120' },
    }))

    const ranged = new Request('https://example.com/static/video.mp4', {
      headers: { range: 'bytes=500-511' },
    })

    const response = await createStaticProxyResponse(ranged, 'https://cdn-telegram.org/video.mp4')

    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe('bytes 500-511/5120')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // The Range header must be forwarded upstream so Telegram CDN returns 206.
    const forwarded = fetchMock.mock.calls[0]?.[1] as { headers: Headers } | undefined
    expect(forwarded?.headers.get('range')).toBe('bytes=500-511')
  })

  it('forwards HEAD so metadata probes do not download the body', async () => {
    const fetchMock = stubFetch(() => new Response(null, {
      status: 200,
      headers: { 'content-length': '10096662' },
    }))

    const head = new Request('https://example.com/static/video.mp4', { method: 'HEAD' })
    const response = await createStaticProxyResponse(head, 'https://cdn-telegram.org/video.mp4')

    expect(response.status).toBe(200)
    // Without a forwarded method the request would default to an upstream GET,
    // pulling a full video through the edge just to read its headers.
    const forwarded = fetchMock.mock.calls[0]?.[1] as { method?: string } | undefined
    expect(forwarded?.method).toBe('HEAD')
  })

  it('rejects write methods instead of turning them into upstream GETs', async () => {
    const fetchMock = stubFetch(() => new Response('unused body', { status: 200 }))

    const posted = new Request('https://example.com/static/video.mp4', { method: 'POST' })
    const response = await createStaticProxyResponse(posted, 'https://cdn-telegram.org/video.mp4')

    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET, HEAD')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not invent range support for an upstream that never proved it', async () => {
    stubFetch(() => new Response('{"ok":true}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))

    const response = await createStaticProxyResponse(request, 'https://cdn-telegram.org/anything')

    expect(response.headers.get('accept-ranges')).toBeNull()
  })

  it('keeps the upstream Accept-Ranges value instead of overwriting it', async () => {
    stubFetch(() => new Response('no ranges here', {
      status: 200,
      headers: { 'accept-ranges': 'none' },
    }))

    const response = await createStaticProxyResponse(request, 'https://cdn-telegram.org/a.png')

    expect(response.headers.get('accept-ranges')).toBe('none')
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
