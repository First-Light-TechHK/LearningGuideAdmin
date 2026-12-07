import { useLayoutEffect, useRef, useState } from 'react'

export function useOverflowTooltip<T extends HTMLElement>(title?: string) {
  const ref = useRef<T>(null)
  const [requested, setRequested] = useState(false)
  const [overflowing, setOverflowing] = useState(false)

  useLayoutEffect(() => {
    const element = ref.current
    if (!requested || !title || !element) return

    const measure = () => setOverflowing(element.scrollWidth > element.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [requested, title])

  const open = Boolean(title && requested && overflowing)
  const clearHiddenRequest = () => {
    // rc-trigger skips close notifications if the controlled popup was already closed.
    if (!open) setRequested(false)
  }

  return {
    ref,
    clearHiddenRequest,
    tooltip: { title, open, onOpenChange: setRequested },
  }
}
