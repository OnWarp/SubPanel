import { useContext } from 'react'
import { createPortal } from 'react-dom'
import { Input } from './Controls'
import { PageHeaderSlots } from './page-header-slots'
import { Search } from 'lucide-react'

type SearchInputProps = {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  label?: string
  maxLength?: number
  disabled?: boolean
  inputRef?: React.Ref<HTMLInputElement>
  className?: string
  /** Page search belongs in the topbar beside the title (the default,
   * wired to the page filter it always drove). Dialog and sub-tool
   * searches stay where they are with placement="inline". */
  placement?: 'topbar' | 'inline'
}

export function SearchInput({ value, onChange, placeholder, label, maxLength, disabled = false, inputRef, className, placement = 'topbar' }: SearchInputProps) {
  const slots = useContext(PageHeaderSlots)
  const field = (
    <div className={`sp-search${className ? ` ${className}` : ''}`}>
      <Search aria-hidden="true" size={16} />
      <Input
        ref={inputRef}
        type="search"
        name="q"
        autoComplete="off"
        enterKeyHint="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder ?? label ?? '搜索'}
        aria-label={label ?? placeholder ?? '搜索'}
        maxLength={maxLength}
        disabled={disabled}
      />
    </div>
  )
  if (placement === 'topbar' && slots?.search) return createPortal(field, slots.search)
  return field
}
