import { getViewportForBounds, type Rect } from '@xyflow/react'
import { toPng } from 'html-to-image'

// canvasImage draws everything on a React Flow canvas, in view or not, as a PNG data URL.
export async function canvasImage(viewport: HTMLElement, bounds: Rect): Promise<string> {
  const width = Math.ceil(bounds.width + 80)
  const height = Math.ceil(bounds.height + 80)
  const { x, y, zoom } = getViewportForBounds(bounds, width, height, 1, 1, '40px')
  // html-to-image drops the stylesheet rules of SVG children (edges, labels, arrowheads), so pin them inline while it runs.
  const svgParts = [...viewport.querySelectorAll<SVGElement>('svg *')].map((el) => {
    const { stroke, strokeWidth, fill, fontSize, fontWeight } = getComputedStyle(el)
    const saved = el.getAttribute('style')
    Object.assign(el.style, { stroke, strokeWidth, fill, fontSize, fontWeight })
    return () => saved === null ? el.removeAttribute('style') : el.setAttribute('style', saved)
  })
  try {
    const options = {
      backgroundColor: getComputedStyle(document.documentElement).getPropertyValue('--blueprint').trim(),
      width, height, pixelRatio: 2,
      style: { width: `${width}px`, height: `${height}px`, transform: `translate(${x}px, ${y}px) scale(${zoom})` },
    }
    await toPng(viewport, options) // Chrome's first html-to-image render can come back blank before fonts are embedded
    return await toPng(viewport, options)
  } finally {
    svgParts.forEach((restore) => restore())
  }
}

// download saves a file. title becomes its name.
export function download(href: string, title: string, extension: string) {
  const link = document.createElement('a')
  link.href = href
  link.download = `${title.trim().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'design'}.${extension}`
  link.click()
}

export function downloadText(text: string, type: string, title: string, extension: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  download(url, title, extension)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
