export interface LightboxImageItem {
  src: string
  alt: string
}

export function wrapLightboxIndex(index: number, total: number): number {
  if (total <= 0) {
    return 0
  }

  return ((index % total) + total) % total
}

export function getAdjacentLightboxIndices(index: number, total: number): number[] {
  if (total <= 1) {
    return []
  }

  const current = wrapLightboxIndex(index, total)
  const prev = wrapLightboxIndex(current - 1, total)
  const next = wrapLightboxIndex(current + 1, total)
  const indices: number[] = []

  if (prev !== current) {
    indices.push(prev)
  }

  if (next !== current && next !== prev) {
    indices.push(next)
  }

  return indices
}

export function collectContainerImages(
  container: ParentNode | null,
  fallbackButton?: Element | null,
): {
  items: LightboxImageItem[]
  getIndexOf: (button: Element) => number
} {
  const buttons = container
    ? Array.from(container.querySelectorAll('.image-preview-button'))
    : fallbackButton
      ? [fallbackButton]
      : []

  const items: LightboxImageItem[] = []
  const buttonIndexMap = new Map<Element, number>()

  for (const button of buttons) {
    const img = button.querySelector('img')
    const src = img?.getAttribute('src')?.trim() || ''

    if (!src) {
      continue
    }

    buttonIndexMap.set(button, items.length)
    items.push({
      src,
      alt: img?.getAttribute('alt') ?? '',
    })
  }

  return {
    items,
    getIndexOf: button => buttonIndexMap.get(button) ?? 0,
  }
}
