import type { APIRoute } from 'astro'
import { createStaticProxyResponse } from '../../lib/static-proxy'

export const GET: APIRoute = async ({ request, params, url, locals }) => {
  const rawTarget = (params.url ?? '') + url.search
  const cfContext = locals.cfContext
  const waitUntil = cfContext ? cfContext.waitUntil.bind(cfContext) : undefined
  return createStaticProxyResponse(request, rawTarget, { waitUntil })
}
