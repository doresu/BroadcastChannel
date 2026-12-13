export interface R2HttpMetadataLike {
  contentType?: string
  cacheControl?: string
  contentDisposition?: string
  contentEncoding?: string
  contentLanguage?: string
}

export interface R2ObjectBodyLike {
  body: ReadableStream | null
  size?: number
  etag?: string
  httpEtag?: string
  httpMetadata?: R2HttpMetadataLike
  writeHttpMetadata?: (headers: Headers) => void
}

export interface R2BucketLike {
  get: (key: string) => Promise<R2ObjectBodyLike | null>
  put: (
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob,
    options?: { httpMetadata?: R2HttpMetadataLike },
  ) => Promise<unknown>
}

export interface CfCacheLike {
  match: (request: Request | string) => Promise<Response | undefined>
  put: (request: Request | string, response: Response) => Promise<void>
}

export interface CfExecutionContextLike {
  waitUntil: (promise: Promise<unknown>) => void
}

export type WaitUntilFn = (promise: Promise<unknown>) => void

interface CloudflareWorkersModule {
  env?: {
    MEDIA_BUCKET?: R2BucketLike
  }
}

let cachedMediaBucket: R2BucketLike | null | undefined

export function getCloudflareCache(): CfCacheLike | null {
  const cachesStorage = (globalThis as { caches?: { default?: CfCacheLike } }).caches
  return cachesStorage?.default ?? null
}

export async function getMediaBucket(): Promise<R2BucketLike | null> {
  if (cachedMediaBucket !== undefined) {
    return cachedMediaBucket
  }

  try {
    const specifier = 'cloudflare:workers'
    const mod = await import(/* @vite-ignore */ specifier) as CloudflareWorkersModule
    cachedMediaBucket = mod.env?.MEDIA_BUCKET ?? null
  }
  catch {
    cachedMediaBucket = null
  }

  return cachedMediaBucket
}

export function scheduleBackgroundTask(task: Promise<unknown>, waitUntil?: WaitUntilFn): void {
  const safeTask = task.catch(() => {})

  if (waitUntil) {
    try {
      waitUntil(safeTask)
      return
    }
    catch {
      // Fall through if waitUntil is unavailable in the current runtime.
    }
  }

  void safeTask
}
