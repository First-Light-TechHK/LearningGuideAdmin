import { useLayoutEffect, useRef } from 'react'
import type { PortalPreviewContent } from '../contracts/course'

type Props = { content: PortalPreviewContent; language: string; courseId: string; token: string }

/** Resolve the same authored references as Portal, using the staff preview route. */
export function PreviewRichText({ content, language, courseId, token }: Props) {
  const container = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const template = document.createElement('template')
    template.innerHTML = content.html ?? ''
    const nodes = new Map(content.nodes?.map(node => [node.id, node]))
    function media(url?: string) {
      const asset = /^\/api\/portal\/v1\/media\/([\w-]+)\/assets\/([\w-]+)$/.exec(url ?? '')
      return asset && asset[1] === courseId
        ? `/api/backoffice/courses/${courseId}/portal-preview/media/${asset[2]}?token=${encodeURIComponent(token)}`
        : null
    }
    const body = template.content
    for (const image of body.querySelectorAll('img')) {
      const match = /^\/api\/backoffice\/courses\/([\w-]+)\/media\/([\w-]+)$/.exec(image.getAttribute('src') ?? '')
      const node = match?.[1] === courseId ? nodes.get('inline-' + match[2]) : undefined
      const src = node?.type === 'image' && media(node.url)
      if (src) image.setAttribute('src', src)
      else if (match) image.removeAttribute('src')
    }
    for (const marker of body.querySelectorAll('div[data-exhibit-card]')) {
      const node = nodes.get(marker.getAttribute('data-exhibit-card') ?? '')
      if (!node) continue
      const figure = document.createElement('figure')
      const src = media(node.thumbnail) ?? (node.type === 'image' ? media(node.url) : null)
      if (src) {
        const img = document.createElement('img')
        img.src = src
        img.alt = node.title
        figure.append(img)
      }
      const caption = document.createElement('figcaption')
      caption.textContent = node.title
      figure.append(caption)
      if (node.description) {
        const description = document.createElement('p')
        description.textContent = node.description
        figure.append(description)
      }
      marker.replaceWith(figure)
    }
    container.current?.replaceChildren(body)
  }, [content, courseId, token])
  return <div ref={container} lang={language} className="coursePreviewRichText" />
}
