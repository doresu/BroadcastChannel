import type { CfExecutionContextLike, WaitUntilFn } from './cloudflare'
import { AsyncLocalStorage } from 'node:async_hooks'

const cfContextStorage = new AsyncLocalStorage<CfExecutionContextLike | undefined>()

export function runWithCfContext<T>(ctx: CfExecutionContextLike | undefined, fn: () => T): T {
  return cfContextStorage.run(ctx, fn)
}

export function getCurrentWaitUntil(): WaitUntilFn | undefined {
  const ctx = cfContextStorage.getStore()
  return ctx ? ctx.waitUntil.bind(ctx) : undefined
}
