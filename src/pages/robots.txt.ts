import type { APIRoute } from 'astro'

export const GET: APIRoute = ({ url }) => {
  const sitemapUrl = new URL('/sitemap.xml', url.origin).toString()
  const body = `User-agent: *\n\nSitemap: ${sitemapUrl}\n`

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=86400, s-maxage=86400',
    },
  })
}
