import { useLayoutEffect, useRef, useState } from 'react'
import { Modal } from './course-editor/shared'
import { courseText } from '../lib/i18n/courseText'
import { isCourseFontValue } from '../lib/courseFonts'
import type { PortalPreviewContent } from '../contracts/course'

type Props = { content: PortalPreviewContent; language: string; courseId: string; token: string }

/** Resolve the same authored references as Portal, using the staff preview route. */
export function PreviewRichText({ content, language, courseId, token }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState<NonNullable<PortalPreviewContent['nodes']>[number] | null>(null)
  useLayoutEffect(() => {
    const template = document.createElement('template')
    template.innerHTML = content.html ?? ''
    const nodes = new Map(content.nodes?.map(node => [node.id, node]))
    // Filter authored markup before attaching the inert template to the page.
    const allowed = new Set('p br hr h1 h2 h3 h4 h5 h6 strong b em i u s del mark sub sup blockquote pre code ul ol li span a img table thead tbody tfoot tr th td div'.split(' '))
    for (const element of Array.from(template.content.querySelectorAll('*'))) {
      if (!allowed.has(element.localName)) { element.remove(); continue }
      for (const attribute of Array.from(element.attributes)) {
        const name = attribute.name
        const value = attribute.value
        const keep = ['alt', 'title'].includes(name)
          || (name === 'data-exhibit-card' && nodes.has(value))
          || (name === 'data-font' && isCourseFontValue(value))
          || (['width', 'height', 'colspan', 'rowspan'].includes(name) && /^[1-9][0-9]{0,3}$/.test(value))
          || (name === 'src' && element.localName === 'img' && new RegExp('^/api/backoffice/courses/' + courseId.replace(/[^a-zA-Z0-9_-]/g, '') + '/media/[a-zA-Z0-9_-]+$').test(value))
          || (name === 'href' && element.localName === 'a' && /^https?:\/\//i.test(value))
        if (!keep) element.removeAttribute(name)
      }
      if (element.localName === 'a') element.setAttribute('rel', 'noopener noreferrer')
    }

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
    for (const marker of body.querySelectorAll<HTMLElement>('[data-exhibit-card]')) {
      if (marker.localName !== 'div') {
        if (!nodes.has(marker.dataset.exhibitCard ?? '')) { delete marker.dataset.exhibitCard; continue }
        marker.setAttribute('role', 'button');
        marker.tabIndex = 0;
        marker.style.cursor = 'pointer';
        if (marker.localName === 'span') { marker.style.color = '#2458c6'; marker.style.textDecoration = 'underline'; }
        continue;
      }

      const node = nodes.get(marker.getAttribute('data-exhibit-card') ?? '')
      if (!node) continue
      const link = document.createElement('span');
      link.dataset.exhibitCard = node.id;
      link.setAttribute('role', 'button');
      link.tabIndex = 0;
      link.style.cssText = 'cursor:pointer;color:#2458c6;text-decoration:underline';
      link.textContent = node.title;
      marker.replaceWith(link)
    }
    container.current?.replaceChildren(body)
  }, [content, courseId, token])
  function open(target: EventTarget | null) {
    const marker = target instanceof Element ? target.closest<HTMLElement>('[data-exhibit-card]') : null;
    const node = content.nodes?.find(item => item.id === marker?.dataset.exhibitCard);
    if (node) { marker?.focus({ preventScroll: true }); setActive(node); }
  }
  function media(url?: string) {
    const match = /^\/api\/portal\/v1\/media\/([\w-]+)\/assets\/([\w-]+)$/.exec(url ?? '');
    return match && match[1] === courseId ? `/api/backoffice/courses/${courseId}/portal-preview/media/${match[2]}?token=${encodeURIComponent(token)}` : '';
  }
  return <>
    <div ref={container} lang={language} className="coursePreviewRichText"
      onClick={event => open(event.target)}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(event.target); } }} />
    {active && <Modal title={active.title} onClose={() => setActive(null)}>
      {active.type === 'image' && media(active.url) && <img src={media(active.url)} alt={active.title} style={{ maxWidth: '100%', height: 'auto' }} />}
      {active.type === 'video' && media(active.url) && <video src={media(active.url)} controls style={{ maxWidth: '100%' }} />}
      {active.type === 'model3d' && <p>{courseText(language, 'course.textEditor.modelLearnerPreview')}</p>}
      <p>{active.description}</p>
    </Modal>}
  </>
}
