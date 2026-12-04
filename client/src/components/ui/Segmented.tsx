import { Segmented as AntSegmented } from 'antd'
import type { SegmentedProps as AntSegmentedProps } from 'antd'
import { OverflowText } from './OverflowText'

/**
 * UI Segmented 封装：透传 Ant Design props。
 */
export interface SegmentedProps extends AntSegmentedProps {}

export function Segmented(props: SegmentedProps) {
  return <AntSegmented {...props} />
}

export function OverflowSegmented({ options, ...props }: SegmentedProps) {
  return <Segmented {...props} options={options.map((option) => {
    const { value, label, title, ...item } = typeof option === 'object'
      ? option
      : { value: option, label: option, title: undefined }
    return {
      ...item, value, title: '',
      label: typeof label === 'string' || typeof label === 'number'
        ? <OverflowText tooltipTitle={title}>{String(label)}</OverflowText>
        : label,
    }
  })} />
}

export default Segmented
