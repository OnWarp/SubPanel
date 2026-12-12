import { Info } from 'lucide-react'
import { useId, useRef, useState, type ReactNode } from 'react'
import { scheduleHintPosition, useHintBubbleTracking } from '../../../ui/hint-placement'
import { VERIFICATION, PROBE, type ProbeState, type VerificationStatus } from './types'

export function DomainHint({ label, children }: { label: string; children: ReactNode }) {
  const id = useId()
  const descriptionId = useId()
  const popup = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const hoverOpened = useRef(false)
  const [expanded, setExpanded] = useState(false)
  useHintBubbleTracking(trigger, popup)
  return (
    <>
      <button
        ref={trigger}
        className="sys-domain-hint-button"
        type="button"
        aria-label={label}
        aria-expanded={expanded}
        aria-controls={id}
        aria-describedby={descriptionId}
        popoverTarget={id}
        onMouseEnter={() => {
          hoverOpened.current = true
          const node = popup.current
          const anchor = trigger.current
          if (!node || !anchor) return
          if (!node.matches(':popover-open')) node.showPopover()
          if (node.matches(':popover-open')) scheduleHintPosition(anchor, node)
        }}
        onMouseLeave={(event) => {
          const next = event.relatedTarget
          if (next instanceof Node && popup.current?.contains(next)) return
          hoverOpened.current = false
          popup.current?.hidePopover()
        }}
        onClick={(event) => {
          // Hover already opened the popover; keep the click from toggling it shut.
          if (!hoverOpened.current) return
          hoverOpened.current = false
          if (popup.current?.matches(':popover-open')) event.preventDefault()
        }}
      >
        <Info aria-hidden="true" size={16} />
      </button>
      <div
        ref={popup}
        id={id}
        className="sys-domain-hint-popover"
        popover="auto"
        role="note"
        onToggle={(event) => {
          setExpanded(event.newState === 'open')
          if (event.newState !== 'open') return
          const node = popup.current
          const anchor = trigger.current
          if (node && anchor) scheduleHintPosition(anchor, node)
        }}
        onMouseLeave={() => {
          hoverOpened.current = false
          popup.current?.hidePopover()
        }}
      >
        <p id={descriptionId}>{children}</p>
      </div>
    </>
  )
}

export function Mark({ status }: { status: VerificationStatus | 'unknown' }) {
  const view = VERIFICATION[status]
  const Icon = view.icon
  return <span className={`sys-domain-mark sys-domain-mark-${status}`}><Icon aria-hidden="true" size={14} />{view.label}</span>
}

export function Probe({ status }: { status: ProbeState }) {
  const view = PROBE[status]
  const Icon = view.icon
  return <span className={`sys-domain-probe sys-domain-probe-${status}`}><Icon aria-hidden="true" size={14} />{view.label}</span>
}
