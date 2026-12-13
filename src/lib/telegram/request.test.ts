import type { CfCacheLike } from '../cloudflare'
import { describe, expect, it, vi } from 'vitest'
import { getTelegramRequestHeaders, loadTelegramHtmlWithEdgeCache } from './request'

describe('telegram request headers', () => {
  it('uses deterministic headers without forwarding visitor or platform metadata', () => {
    const headers = getTelegramRequestHeaders()

    expect(headers).toMatchObject({
      'accept': 'text/html,application/xhtml+xml',
      'user-agent': 'BroadcastChannel/0.2.0',
    })

    expect(headers).not.toHaveProperty('cookie')
    expect(headers).not.toHaveProperty('authorization')
    expect(headers).not.toHaveProperty('x-forwarded-for')
    expect(headers).not.toHaveProperty('cf-connecting-ip')
    expect(headers).not.toHaveProperty('vercel-forwarded-for')
    expect(headers).not.toHaveProperty('referer')
  })
})

describe('loadTelegramHtmlWithEdgeCache', () => {
  const baseParams = {
    host: 'telegram.dog',
    channel: 'demo',
    headers: getTelegramRequestHeaders(),
  }

  function createMemoryCache(): { cache: CfCacheLike, store: Map<string, Response>, put: ReturnType<typeof vi.fn> } {
    const store = new Map<string, Response>()
    const put = vi.fn(async (req: Request | string, res: Response) => {
      const key = typeof req === 'string' ? req : req.url
      store.set(key, res.clone())
    })
    return {
      cache: {
        match: async (req: Request | string) => {
          const key = typeof req === 'string' ? req : req.url
          return store.get(key)?.clone()
        },
        put,
      },
      store,
      put,
    }
  }

  it('populates edge cache on miss and serves fresh hits without refetching', async () => {
    const { cache, put } = createMemoryCache()
    const fetcher = vi.fn(async () => '<div>fresh html</div>')
    const tasks: Promise<unknown>[] = []
    let currentTime = 1_000_000

    const first = await loadTelegramHtmlWithEdgeCache(baseParams, {
      cache,
      fetcher,
      now: () => currentTime,
      waitUntil: task => tasks.push(task),
    })
    await Promise.all(tasks)

    expect(first).toBe('<div>fresh html</div>')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(put).toHaveBeenCalledTimes(1)

    currentTime += 60_000 // 1 minute later (still fresh)
    const second = await loadTelegramHtmlWithEdgeCache(baseParams, {
      cache,
      fetcher,
      now: () => currentTime,
      waitUntil: task => tasks.push(task),
    })

    expect(second).toBe('<div>fresh html</div>')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('serves stale HTML immediately and refreshes in the background via waitUntil', async () => {
    const { cache } = createMemoryCache()
    let version = 1
    const fetcher = vi.fn(async () => `<div>v${version}</div>`)
    const tasks: Promise<unknown>[] = []
    let currentTime = 1_000_000

    await loadTelegramHtmlWithEdgeCache(baseParams, {
      cache,
      fetcher,
      now: () => currentTime,
      waitUntil: task => tasks.push(task),
    })
    await Promise.all(tasks)
    tasks.length = 0

    // Advance past 5 min fresh window
    version = 2
    currentTime += 6 * 60 * 1000
    const staleResult = await loadTelegramHtmlWithEdgeCache(baseParams, {
      cache,
      fetcher,
      now: () => currentTime,
      waitUntil: task => tasks.push(task),
    })

    // Returns stale v1 immediately without waiting for network
    expect(staleResult).toBe('<div>v1</div>')
    expect(tasks).toHaveLength(1)

    // After background refresh finishes, subsequent request receives v2
    await Promise.all(tasks)
    const refreshed = await loadTelegramHtmlWithEdgeCache(baseParams, {
      cache,
      fetcher,
      now: () => currentTime,
    })
    expect(refreshed).toBe('<div>v2</div>')
  })
})
