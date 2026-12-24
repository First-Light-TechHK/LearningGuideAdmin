import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

type Props = {
  courseId: string
  label: string
  open: boolean
  onChange: (courseId: string | null) => void
  children: ReactNode
}

export function CourseActionsMenu({ courseId, label, open, onChange, children }: Props) {
  const id = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!open || !trigger || !menu) return

    // 权限和语言会影响菜单尺寸。按实际可用空间展开，表格本身仍独立滚动。
    const margin = 8
    const gap = 4
    const anchor = trigger.getBoundingClientRect()
    const below = window.innerHeight - anchor.bottom - gap - margin
    const above = anchor.top - gap - margin
    const upwards = menu.offsetHeight > below && above > below
    menu.style.maxHeight = `${Math.max(0, upwards ? above : below)}px`
    menu.style.top = `${upwards ? anchor.top - gap - menu.offsetHeight : anchor.bottom + gap}px`
    const right = Math.min(anchor.right, window.innerWidth - margin)
    menu.style.left = `${Math.max(margin, right - menu.offsetWidth)}px`
    menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })

    const close = () => onChange(null)
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !trigger.contains(event.target) && !menu.contains(event.target)) close()
    }
    // 窄表会先横向滚到触发按钮，打开前的滚动事件可能稍后才送达。
    const closeIfMoved = () => {
      const current = trigger.getBoundingClientRect()
      if (current.top !== anchor.top || current.right !== anchor.right) close()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      close()
      trigger.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('focusin', dismissOutside)
    document.addEventListener('keydown', escape)
    document.addEventListener('scroll', closeIfMoved, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('focusin', dismissOutside)
      document.removeEventListener('keydown', escape)
      document.removeEventListener('scroll', closeIfMoved, true)
      window.removeEventListener('resize', close)
    }
  }, [open, onChange])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-testid={`course-actions-${courseId}`}
        className="button buttonGhost"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => onChange(open ? null : courseId)}
      >
        {label} ▾
      </button>
      {open && createPortal(
        <div
          id={id}
          ref={menuRef}
          role="group"
          aria-label={label}
          data-testid={`course-actions-menu-${courseId}`}
          className="course-ui-actionsMenu"
        >
          {children}
        </div>,
        document.body,
      )}
    </>
  )
}
