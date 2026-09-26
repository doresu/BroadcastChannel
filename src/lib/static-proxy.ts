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

export async function createStaticProxyResponse(request: Request, rawTarget: string): Promise<Response> {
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
        finalResponse.headers.set('Cache-Control', 'public, max-age=2592000, immutable')
      }

      return finalResponse
    }

    if (redirects === MAX_REDIRECTS) {
      return new Response('Too many redirects', { status: 502 })
    }

    // Consume the redirect response body before moving on to the next hop.
    target = nextTarget
  }

  return new Response('Too many redirects', { status: 502 })
}
