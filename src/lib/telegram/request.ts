import type { GetChannelInfoParams } from '../../types'
import type { CfCacheLike, WaitUntilFn } from '../cloudflare'
import type { LoadedChannelDocument } from './types'
import * as cheerio from 'cheerio'
import { defineCachedFunction } from 'ocache'
import { $fetch } from 'ofetch'
import { getCurrentWaitUntil } from '../cf-context'
import { getCloudflareCache, scheduleBackgroundTask } from '../cloudflare'
import { getBooleanEnv, getEnv, getStaticProxy, getTelegramHost } from '../env'

const TELEGRAM_HTML_FRESH_TTL_MS = 5 * 60 * 1000
const TELEGRAM_HTML_STALE_TTL_SECONDS = 60 * 60
const TELEGRAM_CACHE_ORIGIN = 'https://telegram-html-cache.internal'

export interface TelegramHtmlCacheOptions {
  cache?: CfCacheLike | null
  waitUntil?: WaitUntilFn
  now?: () => number
  fetcher?: (params: TelegramHtmlParams) => Promise<string>
}

interface TelegramHtmlParams {
  host: string
  channel: string
  id?: string
  before?: string
  after?: string
  q?: string
  headers: Record<string, string>
}

function getRequiredEnv(name: string): string {
  const value = getEnv(import.meta.env, name)
  if (!value) {
    throw new Error(`Missing required env: ${name}`)
  }
  return value
}

export function getTelegramRequestHeaders(): Record<string, string> {
  return {
    'accept': 'text/html,application/xhtml+xml',
    'user-agent': 'BroadcastChannel/0.2.0',
  }
}

async function fetchTelegramHtml({ host, channel, id, before, after, q, headers }: TelegramHtmlParams): Promise<string> {
  const requestUrl = id
    ? `https://${host}/${channel}/${id}?embed=1&mode=tme`
    : `https://${host}/s/${channel}`

  return await $fetch<string, 'text'>(requestUrl, {
    headers,
    query: {
      before: before || undefined,
      after: after || undefined,
      q: q || undefined,
    },
    responseType: 'text',
    timeout: 15000,
    retry: 3,
    retryDelay: 100,
  })
}

const loadTelegramHtml = defineCachedFunction(fetchTelegramHtml, {
  name: 'telegram-html',
  maxAge: 60 * 5,
  // A detached refresh has no Cloudflare waitUntil context and can leave a stuck pending promise.
  swr: false,
  getKey: ({ host, channel, id, before, after, q }) => JSON.stringify({
    host,
    channel,
    id: id || '',
    before: before || '',
    after: after || '',
    q: q || '',
  }),
})

function buildTelegramCacheRequest(params: Pick<TelegramHtmlParams, 'host' | 'channel' | 'id' | 'before' | 'after' | 'q'>): Request {
  const url = new URL('/v1/html', TELEGRAM_CACHE_ORIGIN)
  url.searchParams.set('host', params.host)
  url.searchParams.set('channel', params.channel)
  if (params.id) {
    url.searchParams.set('id', params.id)
  }
  if (params.before) {
    url.searchParams.set('before', params.before)
  }
  if (params.after) {
    url.searchParams.set('after', params.after)
  }
  if (params.q) {
    url.searchParams.set('q', params.q)
  }
  return new Request(url.toString(), { method: 'GET' })
}

function createCachedHtmlResponse(html: string, cachedAt: number): Response {
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': `public, max-age=${TELEGRAM_HTML_STALE_TTL_SECONDS}`,
      'X-Cached-At': String(cachedAt),
    },
  })
}

export async function loadTelegramHtmlWithEdgeCache(
  params: TelegramHtmlParams,
  options: TelegramHtmlCacheOptions = {},
): Promise<string> {
  const edgeCache = options.cache !== undefined ? options.cache : getCloudflareCache()
  const fetchFn = options.fetcher ?? loadTelegramHtml

  if (!edgeCache) {
    return await fetchFn(params)
  }

  const now = options.now ?? Date.now
  const waitUntil = options.waitUntil ?? getCurrentWaitUntil()
  const cacheRequest = buildTelegramCacheRequest(params)

  try {
    const cached = await edgeCache.match(cacheRequest)
    if (cached && cached.ok) {
      const html = await cached.text()
      const cachedAt = Number.parseInt(cached.headers.get('X-Cached-At') ?? '0', 10)
      const isStale = !Number.isFinite(cachedAt) || (now() - cachedAt >= TELEGRAM_HTML_FRESH_TTL_MS)

      if (isStale) {
        const refreshTask = (async () => {
          const freshHtml = await (options.fetcher ? options.fetcher(params) : fetchTelegramHtml(params))
          await edgeCache.put(cacheRequest, createCachedHtmlResponse(freshHtml, now()))
        })()
        scheduleBackgroundTask(refreshTask, waitUntil)
      }

      return html
    }
  }
  catch {
    // Ignore edge cache lookup errors and fall back to origin fetch.
  }

  const html = await fetchFn(params)
  scheduleBackgroundTask(
    edgeCache.put(cacheRequest, createCachedHtmlResponse(html, now())),
    waitUntil,
  )
  return html
}

export async function loadChannelDocument(
  params: GetChannelInfoParams & { id?: string } = {},
): Promise<LoadedChannelDocument> {
  const { before, after, q, id } = params
  const host = getTelegramHost(import.meta.env)
  const channel = getRequiredEnv('CHANNEL')
  const staticProxy = getStaticProxy(import.meta.env)
  const reactionsEnabled = getBooleanEnv(import.meta.env, 'REACTIONS')
  const html = await loadTelegramHtmlWithEdgeCache({
    host,
    channel,
    id,
    before,
    after,
    q,
    headers: getTelegramRequestHeaders(),
  })

  return {
    $: cheerio.load(html, {}, false),
    channel,
    telegramHost: host,
    staticProxy,
    reactionsEnabled,
  }
}
