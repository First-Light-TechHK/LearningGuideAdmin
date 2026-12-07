import type { ComponentPropsWithoutRef } from 'react'
import { Tooltip } from 'antd'
import type { TooltipProps } from 'antd'
import { useOverflowTooltip } from './useOverflowTooltip'

export function OverflowText({ children, tooltipTitle = children, tooltipPlacement, style, onMouseLeave, ...props }:
  Omit<ComponentPropsWithoutRef<'span'>, 'children'> & { children: string; tooltipTitle?: string; tooltipPlacement?: TooltipProps['placement'] }) {
  const { ref, tooltip, clearHiddenRequest } = useOverflowTooltip<HTMLSpanElement>(tooltipTitle)
  return <Tooltip {...tooltip} placement={tooltipPlacement}>
    <span {...props} ref={ref} style={{ display: 'block', minWidth: 0, overflow: 'hidden',
      whiteSpace: 'nowrap', textOverflow: 'ellipsis', ...style }}
      onMouseLeave={(event) => { clearHiddenRequest(); onMouseLeave?.(event) }}>
      {children}
    </span>
  </Tooltip>
}
