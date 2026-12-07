import { Select as AntSelect } from 'antd'
import type { SelectProps as AntSelectProps } from 'antd'
import type { BaseOptionType, DefaultOptionType } from 'antd/es/select'
import { OverflowText } from './OverflowText'

/**
 * UI Select 封装：透传 Ant Design props。
 */
export interface SelectProps<ValueType = any> extends AntSelectProps<ValueType> {}

export const Select = AntSelect

export function OverflowSelect<Value, Option extends BaseOptionType = DefaultOptionType>({
  title, options, labelRender, optionRender, ...props
}: AntSelectProps<Value, Option>) {
  return <Select<Value, Option>
    {...props}
    title=""
    options={options?.map(option => ({ ...option, title: '' }))}
    labelRender={(item) => {
      const label = labelRender ? labelRender(item) : item.label ?? item.value
      return typeof label === 'string' || typeof label === 'number'
        ? <OverflowText tooltipTitle={title}>{String(label)}</OverflowText>
        : label
    }}
    optionRender={optionRender ?? (({ label, value }) => {
      const content = label ?? value
      return typeof content === 'string' || typeof content === 'number'
        ? <OverflowText>{String(content)}</OverflowText>
        : content
    })}
  />
}

export default Select
