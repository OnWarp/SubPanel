import { X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { focusFirstField, restoreFocus } from './focus-field'

export type DialogSize = 's' | 'm' | 'l' | 'xl'

type DialogProps = {
  id?: string
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode | ((requestClose: () => void) => ReactNode)
  size?: DialogSize
  appearance?: 'content'
  placement?: 'center' | 'end'
  focusStep?: string
  headerStatus?: ReactNode
  headerActions?: ReactNode
  discardCopy?: { message: string; stay: string; confirm: string }
  busy?: boolean
  dirty?: boolean
  sensitive?: boolean
  closeOnBackdrop?: boolean
  className?: string
  returnFocusRef?: RefObject<HTMLElement | null>
  readReturnFocusOnClose?: boolean
}

function trackDialogViewport(element: HTMLDialogElement) {
  const viewport = window.visualViewport
  const body = element.querySelector<HTMLElement>('.sp-dialog-body')
  let frame = 0

  const update = () => {
    if (viewport) {
      element.style.setProperty('--dialog-viewport-height', `${viewport.height}px`)
      element.style.setProperty('--dialog-viewport-width', `${viewport.width}px`)
      element.style.setProperty('--dialog-viewport-top', `${viewport.offsetTop}px`)
      element.style.setProperty('--dialog-viewport-left', `${viewport.offsetLeft}px`)
    }

    const field = document.activeElement
    if (!body || !field || !body.contains(field)) return
    const bounds = body.getBoundingClientRect()
    const { top, bottom } = field.getBoundingClientRect()
    const inset = 4
    if (top < bounds.top + inset || bottom - top > bounds.height - inset * 2) {
      body.scrollTop += top - bounds.top - inset
    } else if (bottom > bounds.bottom - inset) {
      body.scrollTop += bottom - bounds.bottom + inset
    }
  }
  const schedule = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(update)
  }

  update()
  element.addEventListener('focusin', schedule)
  window.addEventListener('resize', schedule)
  viewport?.addEventListener('resize', schedule)
  viewport?.addEventListener('scroll', schedule)
  return () => {
    cancelAnimationFrame(frame)
    element.removeEventListener('focusin', schedule)
    window.removeEventListener('resize', schedule)
    viewport?.removeEventListener('resize', schedule)
    viewport?.removeEventListener('scroll', schedule)
  }
}

export function Dialog({
  id, open, onClose, title, description, children, footer, size = 'm', busy = false, dirty = false,
  appearance, placement = 'center', sensitive = false, closeOnBackdrop = true, className, returnFocusRef,
  readReturnFocusOnClose = false, headerStatus, headerActions, discardCopy, focusStep,
}: DialogProps) {
  const rejectOpen = useRef(onClose)
  useLayoutEffect(() => { rejectOpen.current = onClose }, [onClose])
  useLayoutEffect(() => {
    if (!open || !dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [open, dirty])
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const stayButton = useRef<HTMLButtonElement>(null)
  const beforeDiscard = useRef<HTMLElement | null>(null)
  const pointerStartedOutside = useRef(false)
  const titleId = useId()
  const descriptionId = useId()
  const [discard, setDiscard] = useState<{ previous: HTMLElement | null } | null>(null)
  const discarding = discard !== null && open && dirty
  if (discard && !discarding) setDiscard(null)

  useLayoutEffect(() => {
    const element = dialog.current
    if (!open || !element) return

    // Count native modals across sibling React trees, including portals.
    if (document.querySelectorAll('dialog:modal').length >= 3) {
      rejectOpen.current()
      return
    }
    const trigger = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement : null
    const scrollPositions = new Map<Element, { top: number; left: number }>()
    const scrollContainers = [
      document.scrollingElement,
      ...document.querySelectorAll('.workspace-content, .sidebar-nav'),
    ]
    for (const container of scrollContainers) {
      if (container) scrollPositions.set(container, { top: container.scrollTop, left: container.scrollLeft })
    }

    const returnFocusTarget = returnFocusRef?.current
    const stopTrackingViewport = trackDialogViewport(element)
    element.showModal()
    const initial = element.querySelector<HTMLElement>('[data-dialog-initial-focus]:not(:disabled)')
    if (initial) initial.focus({ preventScroll: true })
    else focusFirstField(element)

    return () => {
      stopTrackingViewport()
      element.close()
      queueMicrotask(() => {
        if (element.open) return
        // Layout effects can update the target after the dialog cleanup runs.
        restoreFocus(trigger, readReturnFocusOnClose ? returnFocusRef?.current : returnFocusTarget)
        for (const [container, position] of scrollPositions) {
          if (container.isConnected) container.scrollTo({ ...position, behavior: 'instant' })
        }
      })
    }
  }, [open, returnFocusRef, readReturnFocusOnClose])

  useLayoutEffect(() => {
    const element = dialog.current
    if (!open || focusStep === undefined || !element?.open) return
    const body = element.querySelector('.sp-dialog-body')
    if (body) body.scrollTop = 0
    const initial = element.querySelector<HTMLElement>('[data-dialog-initial-focus]:not(:disabled)')
    if (initial) initial.focus({ preventScroll: true })
    else {
      focusFirstField(element)
      if (!element.contains(document.activeElement)) closeButton.current?.focus({ preventScroll: true })
    }
  }, [open, focusStep])

  useLayoutEffect(() => {
    if (discard) {
      beforeDiscard.current = discard.previous
      if (discarding) stayButton.current?.focus()
    } else if (beforeDiscard.current) {
      const previous = beforeDiscard.current
      beforeDiscard.current = null
      if (open && previous.isConnected) previous.focus()
      else if (open) closeButton.current?.focus()
    }
  }, [discard, discarding, open])

  const requestClose = (source: 'control' | 'backdrop' | 'discard' = 'control') => {
    if (busy || (source === 'backdrop' && (!closeOnBackdrop || dirty || sensitive))) return
    if (source === 'discard') {
      setDiscard(null)
      onClose()
    } else if (discarding) {
      setDiscard(null)
    } else if (dirty) {
      setDiscard({ previous: document.activeElement instanceof HTMLElement ? document.activeElement : null })
    } else {
      onClose()
    }
  }

  const trapTab = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.target instanceof Element && event.target.closest('dialog') !== event.currentTarget) return
    if (event.key !== 'Tab' || event.defaultPrevented) return
    const elements = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex], [contenteditable="true"]',
    )).filter(element => element.tabIndex >= 0 && !element.matches(':disabled') &&
      element.checkVisibility({ visibilityProperty: true }) && !element.closest('[inert]'))
    const first = elements[0]
    const last = elements.at(-1)
    const active = document.activeElement
    if (!first || !last) {
      event.preventDefault()
      return
    }
    if (event.shiftKey ? active === first || active === event.currentTarget : active === last) {
      event.preventDefault()
      const next = event.shiftKey ? last : first
      next.focus()
    }
  }

  const actions = typeof footer === 'function' ? footer(() => requestClose()) : footer
  return (
    <dialog
      id={id}
      ref={dialog}
      className={`${appearance === 'content' ? 'sp-dialog content-scope content-dialog' : 'sp-dialog'}${className ? ` ${className}` : ''}`}
      data-size={size}
      data-placement={placement === 'end' ? placement : undefined}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        requestClose()
      }}
      onKeyDown={trapTab}
      onPointerDown={(event) => {
        pointerStartedOutside.current = event.target === dialog.current
        if (pointerStartedOutside.current) event.preventDefault()
      }}
      onPointerUp={(event) => {
        if (event.target !== dialog.current) pointerStartedOutside.current = false
      }}
      onPointerCancel={() => { pointerStartedOutside.current = false }}
      onClick={(event) => {
        if (pointerStartedOutside.current && event.target === dialog.current) requestClose('backdrop')
        pointerStartedOutside.current = false
      }}
    >
      <div className="sp-dialog-panel">
        <header className="sp-dialog-heading">
          {headerStatus ? <div className="sp-dialog-heading-title"><h2 id={titleId}>{title}</h2>{headerStatus}</div> : <h2 id={titleId}>{title}</h2>}
          <div className="sp-dialog-heading-actions">
            {headerActions}
            <button ref={closeButton} className="sp-dialog-close" type="button" aria-label="关闭" title="关闭" onClick={() => requestClose()} disabled={busy}><X aria-hidden="true" size={18} /></button>
          </div>
        </header>
        <div className="sp-dialog-body" inert={discarding}>
          {description ? <p className="sp-dialog-description" id={descriptionId}>{description}</p> : null}
          {children}
        </div>
        {actions || discarding ? (
          <footer className="sp-dialog-footer">
            {discarding ? (
              <div className="sp-dialog-discard" role="group" aria-label={discardCopy?.message ?? '未保存更改'}>
                <p role="status">{discardCopy?.message ?? '关闭将放弃未保存的更改'}</p>
                <button ref={stayButton} className="button secondary" type="button" disabled={busy} onClick={() => requestClose()}>{discardCopy?.stay ?? '继续编辑'}</button>
                <button className="button danger" type="button" disabled={busy} onClick={() => requestClose('discard')}>{discardCopy?.confirm ?? '放弃更改'}</button>
              </div>
            ) : actions}
          </footer>
        ) : null}
      </div>
    </dialog>
  )
}
