export function focusFirstField(root: ParentNode) {
  const scope = root.querySelector<HTMLElement>('.sp-dialog-body') ?? root
  const field = Array.from(scope.querySelectorAll<HTMLElement>(
    'input:not([type="hidden"]):not([disabled]):not([tabindex="-1"]), textarea:not([disabled]), select:not([disabled]), [role="combobox"]:not([disabled])',
  )).find(element => element.checkVisibility({ visibilityProperty: true }) && !element.closest('[inert]'))
  field?.focus({ preventScroll: true })
}

export function restoreFocus(trigger: HTMLElement | null, explicitTarget?: HTMLElement | null) {
  const menuTrigger = trigger?.closest('details')?.querySelector<HTMLElement>(':scope > summary')
  const active = document.activeElement
  const activeModal = active?.closest('dialog:modal')
  for (const target of [explicitTarget, trigger, menuTrigger]) {
    if (!target?.isConnected || (activeModal && !activeModal.contains(target))) continue
    target.focus({ preventScroll: true })
    if (document.activeElement === target) return
  }

  if (activeModal) return
  const fallback = document.querySelector<HTMLElement>('main h1, main, .topbar-page-title h1')
  if (!fallback) return
  const temporary = !fallback.hasAttribute('tabindex')
  if (temporary) fallback.tabIndex = -1
  fallback.focus({ preventScroll: true })
  if (temporary) fallback.removeAttribute('tabindex')
}
