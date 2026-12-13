import type { CfCacheLike, R2BucketLike } from './cloudflare'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildR2MediaKey, createStaticProxyResponse, isStaticProxyWhitelisted, MAX_R2_IMAGE_BYTES, resolveStaticProxyTarget } from './static-proxy'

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

describe('createStaticProxyResponse edge cache and R2 persistence', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  function createMemoryCache(): { cache: CfCacheLike, store: Map<string, Response>, match: ReturnType<typeof vi.fn>, put: ReturnType<typeof vi.fn> } {
    const store = new Map<string, Response>()
    const match = vi.fn(async (req: Request | string) => {
      const key = typeof req === 'string' ? req : req.url
      return store.get(key)?.clone()
    })
    const put = vi.fn(async (req: Request | string, res: Response) => {
      const key = typeof req === 'string' ? req : req.url
      store.set(key, res.clone())
    })
    return { cache: { match, put }, store, match, put }
  }

  function createMemoryR2(): {
    bucket: R2BucketLike
    get: ReturnType<typeof vi.fn>
    put: ReturnType<typeof vi.fn>
    objects: Map<string, { body: ArrayBuffer, contentType?: string }>
  } {
    const objects = new Map<string, { body: ArrayBuffer, contentType?: string }>()
    const get = vi.fn(async (key: string) => {
      const entry = objects.get(key)
      if (!entry) {
        return null
      }

      return {
        body: new Response(entry.body).body,
        size: entry.body.byteLength,
        httpEtag: '"r2-etag"',
        httpMetadata: { contentType: entry.contentType },
        writeHttpMetadata(headers: Headers) {
          if (entry.contentType) {
            headers.set('Content-Type', entry.contentType)
          }
        },
      }
    })
    const put = vi.fn(async (key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob, options?: { httpMetadata?: { contentType?: string } }) => {
      const body = value instanceof ArrayBuffer ? value : await new Response(value as BodyInit).arrayBuffer()
      objects.set(key, { body, contentType: options?.httpMetadata?.contentType })
    })
    return { bucket: { get, put }, get, put, objects }
  }

  it('returns edge-cached response without hitting R2 or upstream', async () => {
    const { cache, store } = createMemoryCache()
    const { bucket, get } = createMemoryR2()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const req = new Request('https://p.bigbig.vip/static/https://cdn-telegram.org/photo.jpg')
    store.set(req.url, new Response('edge-hit', { status: 200, headers: { 'content-type': 'image/jpeg' } }))

    const response = await createStaticProxyResponse(req, 'https://cdn-telegram.org/photo.jpg', {
      cache,
      r2Bucket: bucket,
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('edge-hit')
    expect(get).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('serves image from R2 on edge cache miss and backfills edge cache', async () => {
    const { cache, put: cachePut } = createMemoryCache()
    const { bucket, objects } = createMemoryR2()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const target = 'https://cdn-telegram.org/photo.jpg'
    const key = await buildR2MediaKey(new URL(target))
    objects.set(key, { body: new TextEncoder().encode('r2-image-bytes').buffer, contentType: 'image/jpeg' })

    const backgroundTasks: Promise<unknown>[] = []
    const req = new Request(`https://p.bigbig.vip/static/${target}`)
    const response = await createStaticProxyResponse(req, target, {
      cache,
      r2Bucket: bucket,
      waitUntil: task => backgroundTasks.push(task),
    })

    await Promise.all(backgroundTasks)

    expect(response.status).toBe(200)
    expect(response.headers.get('X-Media-Cache')).toBe('R2')
    expect(response.headers.get('Content-Type')).toBe('image/jpeg')
    expect(await response.text()).toBe('r2-image-bytes')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(cachePut).toHaveBeenCalledTimes(1)
  })

  it('persists upstream images to R2 and edge cache on cache miss', async () => {
    const { cache, put: cachePut } = createMemoryCache()
    const { bucket, put: r2Put } = createMemoryR2()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('fresh-image', {
      status: 200,
      headers: { 'content-type': 'image/webp', 'content-length': '11' },
    })))

    const backgroundTasks: Promise<unknown>[] = []
    const target = 'https://cdn-telegram.org/new.webp'
    const req = new Request(`https://p.bigbig.vip/static/${target}`)
    const response = await createStaticProxyResponse(req, target, {
      cache,
      r2Bucket: bucket,
      waitUntil: task => backgroundTasks.push(task),
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('fresh-image')

    await Promise.all(backgroundTasks)
    expect(r2Put).toHaveBeenCalledTimes(1)
    expect(cachePut).toHaveBeenCalledTimes(1)
  })

  it('never writes videos or oversized images to R2', async () => {
    const { cache, put: cachePut } = createMemoryCache()
    const { bucket, put: r2Put } = createMemoryR2()

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('.mp4')) {
        return new Response('video-bytes', {
          status: 200,
          headers: { 'content-type': 'video/mp4', 'content-length': '11' },
        })
      }

      return new Response('huge-image', {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(MAX_R2_IMAGE_BYTES + 1) },
      })
    }))

    const backgroundTasks: Promise<unknown>[] = []
    const videoRes = await createStaticProxyResponse(
      new Request('https://p.bigbig.vip/static/https://cdn-telegram.org/clip.mp4'),
      'https://cdn-telegram.org/clip.mp4',
      { cache, r2Bucket: bucket, waitUntil: task => backgroundTasks.push(task) },
    )
    expect(videoRes.status).toBe(200)

    const hugeImgRes = await createStaticProxyResponse(
      new Request('https://p.bigbig.vip/static/https://cdn-telegram.org/huge.png'),
      'https://cdn-telegram.org/huge.png',
      { cache, r2Bucket: bucket, waitUntil: task => backgroundTasks.push(task) },
    )
    expect(hugeImgRes.status).toBe(200)

    await Promise.all(backgroundTasks)
    expect(r2Put).not.toHaveBeenCalled()
    // Video is skipped from edge cache, while the >10MB image (<25MB) is still eligible for edge cache.
    expect(cachePut).toHaveBeenCalledTimes(1)
  })
})
