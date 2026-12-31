import { Check, Ellipsis } from 'lucide-react'
import { useId, useRef } from 'react'
import { Link } from 'react-router-dom'
import { Button } from './Button'

export type RowAction = {
  label: string
  accessibleLabel?: string
  danger?: boolean
  disabled?: boolean
  checked?: boolean
} & (
  | { to: string; disabled?: never; onClick?: never }
  | { to?: never; onClick: (trigger: HTMLButtonElement | null) => void }
)

export function RowActions({ actions, label = '更多操作' }: { actions: readonly RowAction[]; label?: string }) {
  const id = useId()
  const popup = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  const unavailable = actions.every((action) => action.disabled)

  return (
    <>
      <Button ref={trigger} size="page" className="resource-card-more" aria-label={label} title={label} popoverTarget={unavailable ? undefined : id} aria-disabled={unavailable || undefined}>
        <Ellipsis aria-hidden="true" size={18} />
      </Button>
      <div className="resource-card-actions sp-anchored-menu" id={id} ref={popup} popover="auto" role="group" aria-label="行操作">
        {actions.map(({ label, accessibleLabel, danger, disabled, checked, onClick, to }) => to !== undefined ? (
          <Link key={label} to={to} aria-label={accessibleLabel} onClick={() => popup.current?.hidePopover()}>
            <span>{label}</span>
          </Link>
        ) : (
          <button
            className={danger ? 'resource-card-action-danger' : undefined}
            key={label}
            type="button"
            aria-label={accessibleLabel}
            aria-pressed={checked}
            disabled={disabled}
            onClick={() => {
              popup.current?.hidePopover()
              trigger.current?.focus()
              onClick(trigger.current)
            }}
          ><span>{label}</span>{checked && <Check size={16} aria-hidden="true" />}</button>
        ))}
      </div>
    </>
  )
}
