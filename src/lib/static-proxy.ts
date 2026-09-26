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

      // Advertise byte-range support so media players stream video/audio in
      // segments (206 Partial Content) instead of downloading the whole file.
      // A full-download of a long video is the #1 driver of Vercel Fast Data
      // (bandwidth) overage on this project.
      if (!finalResponse.headers.has('Accept-Ranges')) {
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
