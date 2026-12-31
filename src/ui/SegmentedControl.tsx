import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useMobileViewport } from '../app/layout'
import { revealMobileTab } from './mobile-tab-scroll'

export type SegmentedOption<T extends string = string> = {
  value: T
  label: string
  icon?: ReactNode
}

type SegmentedControlProps<T extends string = string> = {
  label: string
  value: T
  options: SegmentedOption<T>[]
  onChange: (value: T) => void
  disabled?: boolean
  iconsOnly?: boolean
}

/**
 * Apple-style segmented control for small in-place view switches
 * (plan sections 6/7). Instant switching, no animation.
 */
export function SegmentedControl<T extends string = string>({ label, value, options, onChange, disabled, iconsOnly }: SegmentedControlProps<T>) {
  const mobile = useMobileViewport()
  const track = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const group = track.current
    if (!mobile || !group?.closest('.admin-layout .workspace-topbar')) return
    const current = group.querySelector('[aria-pressed=true]')
    if (current) return revealMobileTab(group, current)
  }, [value, mobile])
  return (
    <div ref={track} className={iconsOnly ? "sp-segmented account-menu-choices" : "sp-segmented"} role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          aria-label={iconsOnly ? option.label : undefined}
          title={iconsOnly ? option.label : undefined}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {!iconsOnly && option.label}
        </button>
      ))}
    </div>
  )
}
