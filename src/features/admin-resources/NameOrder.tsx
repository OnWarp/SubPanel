import { FormSelect } from '../../ui/Controls'

export type ResourceOrder = 'default' | 'ascending' | 'descending'
const names = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

export function orderByName<T>(rows: T[], order: ResourceOrder, name: (row: T) => string) {
  if (order === 'default') return rows
  const direction = order === 'ascending' ? 1 : -1
  return [...rows].sort((a, b) => direction * names.compare(name(a), name(b)))
}

export function NameOrder({ value, onChange }: { value: ResourceOrder; onChange: (value: ResourceOrder) => void }) {
  return <label className="filter-field">
    <span>排序</span>
    <FormSelect aria-label="排序" value={value} onChange={event => {
      const next = event.currentTarget.value
      onChange(next === 'ascending' || next === 'descending' ? next : 'default')
    }}>
      <option value="default">默认</option>
      <option value="ascending">名称升序</option>
      <option value="descending">名称降序</option>
    </FormSelect>
  </label>
}
