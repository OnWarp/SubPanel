import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { autoUpdate, computePosition, offset, shift, size } from '@floating-ui/dom'
import { Check, ChevronDown } from 'lucide-react'

export type SelectOption = {
  value: string
  label: string
  disabled?: boolean
}

type SelectProps = {
  label?: string
  id?: string
  invalid?: boolean
  describedBy?: string
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  disabled?: boolean
}

export function Select({ label, value, options, onChange, disabled, id, invalid, describedBy }: SelectProps) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const [active, setActive] = useState(0)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLUListElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const selected = options.find((option) => option.value === value)

  useLayoutEffect(() => {
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!open || !trigger || !menu) return

    // Make room below the trigger instead of flipping the option order
    // above it. A fixed footer may still leave less than one visible row.
    const bottom = trigger.getBoundingClientRect().bottom
    if (window.innerHeight - bottom < Math.min(menu.childElementCount * 44 + 20, 200)) {
      trigger.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    }
    menu.showPopover()
    const cleanup = autoUpdate(trigger, menu, () => {
      void computePosition(trigger, menu, {
        strategy: 'fixed',
        placement: 'bottom-end',
        middleware: [
          offset(4),
          shift({ padding: 8 }),
          size({
            padding: 8,
            apply({ availableHeight, availableWidth, rects }) {
              const width = Math.max(0, availableWidth)
              menu.style.minWidth = `${Math.min(width, rects.reference.width)}px`
              menu.style.maxWidth = `${Math.min(width, 320)}px`
              menu.style.maxHeight = `${Math.max(56, Math.min(availableHeight, 280))}px`
            },
          }),
        ],
      }).then(({ x, y }) => {
        if (!menu.isConnected) return
        const viewport = window.visualViewport
        const edge = viewport ? viewport.offsetTop + viewport.height : window.innerHeight
        menu.style.left = `${x}px`
        menu.style.top = `${Math.min(y, edge - 64)}px`
      })
    })
    return () => {
      cleanup()
      if (menu.matches(':popover-open')) menu.hidePopover()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  useEffect(() => {
    const menu = menuRef.current
    const option = document.getElementById(`${menuId}-${active}`)
    if (!open || !menu || !option) return
    const bounds = menu.getBoundingClientRect()
    const item = option.getBoundingClientRect()
    if (item.top < bounds.top) menu.scrollTop += item.top - bounds.top
    else if (item.bottom > bounds.bottom) menu.scrollTop += item.bottom - bounds.bottom
  }, [open, active, menuId])

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  const move = (key: string) => {
    const current = open ? active : options.findIndex(option => option.value === value)
    const step = key === 'ArrowUp' || key === 'End' ? -1 : 1
    const start = key === 'Home' ? 0 : key === 'End' ? options.length - 1
      : current < 0 && step < 0 ? options.length - 1 : current + step
    for (let index = start; index >= 0 && index < options.length; index += step) {
      if (!options[index].disabled) return index
    }
    return Math.max(0, current)
  }

  return (
    <div className="sp-select" ref={rootRef}>
      <button
        id={id ?? `${menuId}-trigger`}
        role="combobox"
        ref={triggerRef}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-controls={open ? menuId : undefined}
        type="button"
        className="sp-select-trigger"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled || options.length === 0}
        onClick={() => { setActive(Math.max(0, options.findIndex((option) => option.value === value))); setOpen((current) => !current) }}
        onKeyDown={(event) => {
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault()
            setOpen(true)
            setActive(move(event.key))
          } else if (open && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault()
            if (options[active] && !options[active].disabled) onChange(options[active].value)
            setOpen(false)
          } else if (open && event.key === 'Escape') {
            event.preventDefault()
            setOpen(false)
          } else if (event.key === 'Tab') setOpen(false)
          else if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.nativeEvent.isComposing && event.key.length === 1 && event.key !== ' ') {
            const index = options.findIndex((option) => !option.disabled && option.label.toLocaleLowerCase().startsWith(event.key.toLocaleLowerCase()))
            if (index >= 0) { event.preventDefault(); setActive(index); setOpen(true) }
          }
        }}
        aria-activedescendant={open ? `${menuId}-${active}` : undefined}
      >
        <span className="sp-select-value">{selected?.label ?? ''}</span>
        <ChevronDown aria-hidden="true" size={16} />
      </button>
      {open ? (
        <ul ref={menuRef} popover="manual" id={menuId} className="sp-select-menu" role="listbox" aria-label={label} aria-labelledby={label ? undefined : (id ?? `${menuId}-trigger`)}>
          {options.map((option, index) => (
            <li
              key={option.value}
              id={`${menuId}-${index}`}
              onPointerMove={() => setActive(index)}
              role="option"
              aria-selected={option.value === value}
              aria-disabled={option.disabled || undefined}
              className={`sp-select-option${option.value === value || index === active ? ' sp-select-option-active' : ''}${option.disabled ? ' sp-select-option-disabled' : ''}`}
              onClick={(event) => {
                event.preventDefault()
                if (option.disabled) return
                onChange(option.value)
                setOpen(false)
                triggerRef.current?.focus()
              }}
            >
              <span>{option.label}</span>
              {option.value === value ? <Check aria-hidden="true" size={15} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
