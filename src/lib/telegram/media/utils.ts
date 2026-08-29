import type { AnyNode, CheerioAPI } from 'cheerio'
import { DEFAULT_TARGET_WHITELIST } from '../../static-proxy'
import { getProxiedUrl, isProxyableUrl, mapSrcsetUrls, normalizeUrlAttribute } from '../url'

export const STYLE_URL_REGEX = /url\(["'](.*?)["']/i
export const SYNTHETIC_IMAGE_DIMENSION = 1000

const STYLE_DIMENSION_REGEX = {
  width: /width:\s*(\d+(?:\.\d+)?)px/i,
  height: /height:\s*(\d+(?:\.\d+)?)px/i,
} as const
const STYLE_PADDING_TOP_REGEX = /padding-top:\s*(\d+(?:\.\d+)?)%/i

const EAGER_POST_COUNT = 3

export function getImageLoading(index: number): 'eager' | 'lazy' {
  return index < EAGER_POST_COUNT ? 'eager' : 'lazy'
}

export function getMaybeProxiedUrl(staticProxy: string, url: string): string {
  return isProxyableUrl(url) ? getProxiedUrl(staticProxy, url) : normalizeUrlAttribute(url)
}

export function getMaybeProxiedSrcset(staticProxy: string, srcset: string): string {
  return mapSrcsetUrls(srcset, url => getMaybeProxiedUrl(staticProxy, url))
}

function isDefaultWhitelistedHostname(hostname: string): boolean {
  return DEFAULT_TARGET_WHITELIST.some(domain => hostname === domain || hostname.endsWith(`.${domain}`))
}

/**
 * On Vercel, serve Telegram CDN images through the built-in Image Optimization
 * endpoint (WebP/AVIF conversion, resizing, CDN caching). Everywhere else,
 * fall back to the plain static proxy so other platforms keep working.
 */
export function getImageSrc(staticProxy: string, url: string, width: number, quality = 75): string {
  if (import.meta.env.VERCEL) {
    try {
      const normalized = url.startsWith('//') ? `https:${url}` : url
      const target = new URL(normalized)

      if (isDefaultWhitelistedHostname(target.hostname)) {
        return `/_vercel/image?url=${encodeURIComponent(target.toString())}&w=${width}&q=${quality}`
      }
    }
    catch {
      // Invalid URL: fall through to the plain proxy.
    }
  }

  return getProxiedUrl(staticProxy, url)
}

function getStyleDimension(style: string | undefined, property: 'width' | 'height'): number | null {
  const value = style?.match(STYLE_DIMENSION_REGEX[property])?.[1]
  return value ? Math.round(Number(value)) : null
}

function getStylePaddingTop(style: string | undefined): number | null {
  const value = style?.match(STYLE_PADDING_TOP_REGEX)?.[1]
  return value ? Number(value) : null
}

// Telegram widgets encode image ratios in styles, so this returns synthetic
// dimensions for layout reservation rather than real pixel dimensions.
export function inferImageDimensions(
  $: CheerioAPI,
  node: AnyNode,
  fallback = { width: SYNTHETIC_IMAGE_DIMENSION, height: SYNTHETIC_IMAGE_DIMENSION },
): { width: number, height: number } {
  const element = $(node)
  const styles = [
    element.attr('style'),
    element.find('.tgme_widget_message_photo').first().attr('style'),
    element.find('i').attr('style'),
    element.parent().attr('style'),
  ]

  let width: number | null = null
  let height: number | null = null
  let paddingTop: number | null = null

  for (const style of styles) {
    if (width === null) {
      width = getStyleDimension(style, 'width')
    }

    if (height === null) {
      height = getStyleDimension(style, 'height')
    }

    if (paddingTop === null) {
      paddingTop = getStylePaddingTop(style)
    }

    if (width && height) {
      return { width, height }
    }
  }

  // Telegram commonly uses wrap width plus child padding-top to express image
  // ratio instead of returning real pixel dimensions.
  if (paddingTop !== null) {
    const syntheticWidth = width ?? fallback.width
    return {
      width: syntheticWidth,
      height: Math.max(1, Math.round(syntheticWidth * paddingTop / 100)),
    }
  }

  return fallback
}
