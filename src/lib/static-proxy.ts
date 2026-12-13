import type { CfCacheLike, R2BucketLike, R2ObjectBodyLike, WaitUntilFn } from './cloudflare'
import { getCloudflareCache, getMediaBucket, scheduleBackgroundTask } from './cloudflare'
import { getTargetWhitelist } from './env'

export const DEFAULT_TARGET_WHITELIST = [
  't.me',
  'telegram.org',
  'telegram.me',
  'telegram.dog',
  'cdn-telegram.org',
  'telesco.pe',
  'yandex.ru',
]

export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=2592000, immutable'
export const MAX_R2_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_EDGE_CACHE_BYTES = 25 * 1024 * 1024

export interface StaticProxyOptions {
  waitUntil?: WaitUntilFn
  cache?: CfCacheLike | null
  r2Bucket?: R2BucketLike | null
}

const FORWARDED_REQUEST_HEADERS = new Set([
  'accept',
  'accept-language',
  'if-modified-since',
  'if-none-match',
  'if-range',
  'range',
  'user-agent',
])

export function resolveStaticProxyTarget(rawTarget: string): URL {
  const normalizedTarget = rawTarget.startsWith('//') ? `https:${rawTarget}` : rawTarget
  return new URL(normalizedTarget)
}

export function isStaticProxyWhitelisted(target: URL): boolean {
  const isAllowedProtocol = target.protocol === 'http:' || target.protocol === 'https:'
  const targetWhitelist = [
    ...DEFAULT_TARGET_WHITELIST,
    ...getTargetWhitelist(import.meta.env),
  ]
  return isAllowedProtocol && targetWhitelist.some(domain => target.hostname === domain || target.hostname.endsWith(`.${domain}`))
}

function getForwardedRequestHeaders(request: Request): Headers {
  const headers = new Headers()

  for (const [key, value] of request.headers.entries()) {
    if (FORWARDED_REQUEST_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value)
    }
  }

  return headers
}

const MAX_REDIRECTS = 5
const FETCH_TIMEOUT_MS = 8000
// The proxy is read-only: any other method would silently become an upstream GET.
const ALLOWED_METHODS = new Set(['GET', 'HEAD'])

function withTimeout(ms: number): { signal: AbortSignal, clear: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)

  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  }
}

function resolveRedirectTarget(response: Response, base: URL): URL | null {
  const location = response.headers.get('location')

  if (!location) {
    return null
  }

  try {
    const normalized = location.startsWith('//') ? `https:${location}` : location
    return new URL(normalized, base)
  }
  catch {
    return null
  }
}

function parseContentLength(headers: Headers): number | null {
  const raw = headers.get('content-length')
  if (!raw) {
    return null
  }

  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function isR2EligibleImage(response: Response): boolean {
  if (response.status !== 200) {
    return false
  }

  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (!contentType.startsWith('image/')) {
    return false
  }

  const contentLength = parseContentLength(response.headers)
  if (contentLength !== null && (contentLength === 0 || contentLength > MAX_R2_IMAGE_BYTES)) {
    return false
  }

  return true
}

function isEdgeCacheEligible(response: Response): boolean {
  if (response.status !== 200) {
    return false
  }

  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (contentType.startsWith('video/')) {
    return false
  }

  const contentLength = parseContentLength(response.headers)
  if (contentLength !== null && contentLength > MAX_EDGE_CACHE_BYTES) {
    return false
  }

  return true
}

export async function buildR2MediaKey(target: URL): Promise<string> {
  const bytes = new TextEncoder().encode(target.toString())
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  return `media/${hex}`
}

function createR2Response(object: R2ObjectBodyLike): Response {
  const headers = new Headers()

  if (object.writeHttpMetadata) {
    object.writeHttpMetadata(headers)
  }
  else if (object.httpMetadata?.contentType) {
    headers.set('Content-Type', object.httpMetadata.contentType)
  }

  headers.set('Cache-Control', IMMUTABLE_CACHE_CONTROL)

  if (object.httpEtag) {
    headers.set('ETag', object.httpEtag)
  }
  else if (object.etag) {
    headers.set('ETag', object.etag)
  }

  if (typeof object.size === 'number') {
    headers.set('Content-Length', String(object.size))
  }

  headers.set('X-Media-Cache', 'R2')

  return new Response(object.body, { status: 200, headers })
}

export async function createStaticProxyResponse(
  request: Request,
  rawTarget: string,
  options: StaticProxyOptions = {},
): Promise<Response> {
  const method = request.method.toUpperCase()

  if (!ALLOWED_METHODS.has(method)) {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
  }

  let target: URL

  try {
    target = resolveStaticProxyTarget(rawTarget)
  }
  catch {
    return new Response('Invalid proxy target', { status: 400 })
  }

  if (!isStaticProxyWhitelisted(target)) {
    return new Response('Proxy target not allowed', { status: 403 })
  }

  const isCacheableGet = method === 'GET' && !request.headers.has('range')
  const edgeCache = isCacheableGet
    ? (options.cache !== undefined ? options.cache : getCloudflareCache())
    : null
  const r2Bucket = isCacheableGet
    ? (options.r2Bucket !== undefined ? options.r2Bucket : await getMediaBucket())
    : null
  const cacheKey = edgeCache ? new Request(request.url, { method: 'GET' }) : null
  const r2Key = r2Bucket ? await buildR2MediaKey(target) : null

  if (edgeCache && cacheKey) {
    try {
      const cachedResponse = await edgeCache.match(cacheKey)
      if (cachedResponse) {
        return cachedResponse
      }
    }
    catch {
      // Ignore cache lookup errors and continue to R2 / upstream.
    }
  }

  if (r2Bucket && r2Key) {
    try {
      const r2Object = await r2Bucket.get(r2Key)
      if (r2Object && r2Object.body !== null) {
        const r2Response = createR2Response(r2Object)

        if (edgeCache && cacheKey) {
          scheduleBackgroundTask(edgeCache.put(cacheKey, r2Response.clone()), options.waitUntil)
        }

        return r2Response
      }
    }
    catch {
      // Ignore R2 lookup errors and fall back to upstream Telegram CDN.
    }
  }

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    // Re-validate on every hop: an upstream redirect must not escape the whitelist (SSRF guard).
    if (!isStaticProxyWhitelisted(target)) {
      return new Response('Proxy target not allowed', { status: 403 })
    }

    let response: Response

    try {
      const { signal, clear } = withTimeout(FETCH_TIMEOUT_MS)
      try {
        response = await fetch(target.toString(), {
          // Forward the method so media-player HEAD probes (metadata before
          // streaming) do not drag the whole body through the edge.
          method,
          headers: getForwardedRequestHeaders(request),
          redirect: 'manual',
          signal,
        })
      }
      finally {
        clear()
      }
    }
    catch {
      return new Response('Upstream fetch failed', { status: 502 })
    }

    const isRedirect = response.status >= 300 && response.status < 400
    const nextTarget = isRedirect ? resolveRedirectTarget(response, target) : null

    if (!nextTarget) {
      const finalResponse = new Response(response.body, response)

      // Telegram CDNs advertise `Accept-Ranges: bytes` themselves, so the header
      // normally passes straight through. Only synthesize it once the upstream
      // proved it can serve ranges (`Content-Range` on a 206) and never override
      // an upstream value: claiming range support for a TARGET_WHITELIST host
      // that ignores `Range` would send players seeking into dead ends.
      const upstreamServedRange = finalResponse.headers.has('content-range')

      if (upstreamServedRange && !finalResponse.headers.has('accept-ranges')) {
        finalResponse.headers.set('Accept-Ranges', 'bytes')
      }

      if (response.status === 200) {
        finalResponse.headers.set('Cache-Control', IMMUTABLE_CACHE_CONTROL)
      }

      if (isCacheableGet && response.status === 200) {
        if (r2Bucket && r2Key && isR2EligibleImage(finalResponse)) {
          const r2Clone = finalResponse.clone()
          const contentType = finalResponse.headers.get('content-type') ?? 'application/octet-stream'

          scheduleBackgroundTask((async () => {
            const buffer = await r2Clone.arrayBuffer()
            if (buffer.byteLength > 0 && buffer.byteLength <= MAX_R2_IMAGE_BYTES) {
              await r2Bucket.put(r2Key, buffer, {
                httpMetadata: {
                  contentType,
                  cacheControl: IMMUTABLE_CACHE_CONTROL,
                },
              })
            }
          })(), options.waitUntil)
        }

        if (edgeCache && cacheKey && isEdgeCacheEligible(finalResponse)) {
          scheduleBackgroundTask(edgeCache.put(cacheKey, finalResponse.clone()), options.waitUntil)
        }
      }

      return finalResponse
    }

    if (redirects === MAX_REDIRECTS) {
      await response.body?.cancel()
      return new Response('Too many redirects', { status: 502 })
    }

    // Cancel the redirect response body before moving on to the next hop to avoid leaking connections.
    await response.body?.cancel()
    target = nextTarget
  }

  return new Response('Too many redirects', { status: 502 })
}
