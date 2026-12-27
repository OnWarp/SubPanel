import { autoUpdate, computePosition, flip, hide, offset, shift } from '@floating-ui/dom'
import type { Placement } from '@floating-ui/dom'
import { useEffect } from 'react'

export const HINT_VIEWPORT_MARGIN = 12
export const HINT_GAP = 6

export type HintBox = { left: number; top: number; width: number; height: number }
export type HintPlaceResult = 'placed' | 'unmeasured' | 'hidden'

export function hintOverlapArea(a: HintBox, b: HintBox): number {
  const width = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)
  const height = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top)
  return width > 0 && height > 0 ? width * height : 0
}

export function hintTriggerVisible(trigger: HintBox, viewport: { width: number; height: number }): boolean {
  const right = trigger.left + trigger.width
  const bottom = trigger.top + trigger.height
  return bottom > 0 && trigger.top < viewport.height && right > 0 && trigger.left < viewport.width
}

/** Prefer above the trigger. Flip below when that would leave the viewport, then clamp. */
export function hintBubblePosition(
  trigger: HintBox,
  bubble: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = HINT_VIEWPORT_MARGIN,
  gap = HINT_GAP,
): { left: number; top: number; maxWidth: number } {
  const maxWidth = Math.max(0, Math.min(280, viewport.width - margin * 2))
  const width = Math.min(Math.max(0, bubble.width), maxWidth)
  const height = Math.max(0, bubble.height)
  let left = trigger.left
  if (left + width > viewport.width - margin) left = viewport.width - margin - width
  if (left < margin) left = margin
  const above = trigger.top - height - gap
  const below = trigger.top + trigger.height + gap
  const roomBelow = viewport.height - margin - below
  let top = above
  if (above < margin) top = height <= roomBelow ? below : Math.max(margin, viewport.height - margin - height)
  if (top < margin) top = margin
  return { left, top, maxWidth }
}

/**
 * Anchor a popover bubble to its trigger.
 * Without an anchor, a top-layer popover stays at the viewport origin.
 * Inline margin and coordinates override the UA inset and margin rules.
 */
export async function placeHintBubble(trigger: HTMLElement, bubble: HTMLElement): Promise<HintPlaceResult> {
  const viewport = { width: window.innerWidth, height: window.innerHeight }
  const triggerRect = trigger.getBoundingClientRect()
  if (triggerRect.width < 1 && triggerRect.height < 1) return 'unmeasured'

  const maxWidth = Math.max(0, Math.min(280, viewport.width - HINT_VIEWPORT_MARGIN * 2))
  const maxHeight = Math.max(0, viewport.height - HINT_VIEWPORT_MARGIN * 2)
  bubble.style.position = 'fixed'
  bubble.style.boxSizing = 'border-box'
  bubble.style.margin = '0px'
  bubble.style.right = 'auto'
  bubble.style.bottom = 'auto'
  bubble.style.maxWidth = `${maxWidth}px`
  bubble.style.maxHeight = `${maxHeight}px`
  const measured = bubble.getBoundingClientRect()
  if (measured.width < 1 || measured.height < 1) return 'unmeasured'

  const dialog = trigger.closest('dialog')
  const controls = dialog?.querySelectorAll('input, textarea, select, button, summary')
  // Enumerate every side/alignment instead of flipping: in a dense dialog
  // every candidate may cover some control, so keep the one covering the
  // least control area rather than the first that merely overlaps.
  const placements: Placement[] = dialog
    ? ['top-start', 'bottom-start', 'top-end', 'bottom-end', 'right-start', 'left-start', 'right-end', 'left-end']
    : ['top-start']
  const middleware = [
    offset(HINT_GAP),
    ...(dialog ? [] : [flip({ padding: HINT_VIEWPORT_MARGIN })]),
    shift({ padding: HINT_VIEWPORT_MARGIN, crossAxis: true }),
    hide(),
  ]
  let position: { x: number; y: number } | undefined
  let leastOverlap = Number.POSITIVE_INFINITY
  for (const placement of placements) {
    const { x, y, middlewareData } = await computePosition(trigger, bubble, { strategy: 'fixed', placement, middleware })
    if (middlewareData.hide?.referenceHidden || !bubble.matches(':popover-open')) return 'hidden'

    const overlap = controls
      ? Array.from(controls).reduce((total, control) => {
        const rect = control.getBoundingClientRect()
        const area = hintOverlapArea({ left: x, top: y, width: measured.width, height: measured.height },
          { left: rect.left, top: rect.top, width: rect.width, height: rect.height })
        // Covering the trigger itself is never acceptable when a side
        // placement merely overlays a neighbouring field.
        return total + (control === trigger ? area * 100 : area)
      }, 0)
      : 0
    if (overlap < leastOverlap) {
      leastOverlap = overlap
      position = { x, y }
      if (overlap === 0) break
    }
  }

  if (!position) return 'unmeasured'
  bubble.style.left = `${position.x}px`
  bubble.style.top = `${position.y}px`
  return 'placed'
}

export async function positionOpenHint(trigger: HTMLElement, bubble: HTMLElement): Promise<HintPlaceResult> {
  if (!bubble.matches(':popover-open')) return 'hidden'
  const result = await placeHintBubble(trigger, bubble)
  if (result === 'hidden' && bubble.matches(':popover-open')) bubble.hidePopover()
  return result
}

export function scheduleHintPosition(trigger: HTMLElement, bubble: HTMLElement) {
  void positionOpenHint(trigger, bubble)
  requestAnimationFrame(() => {
    void positionOpenHint(trigger, bubble)
  })
}

export function useHintBubbleTracking(
  trigger: { readonly current: HTMLElement | null },
  bubble: { readonly current: HTMLElement | null },
) {
  useEffect(() => {
    const node = bubble.current
    const anchor = trigger.current
    if (!node || !anchor) return

    let cleanup: (() => void) | undefined
    const onToggle = () => {
      cleanup?.()
      cleanup = node.matches(':popover-open')
        ? autoUpdate(anchor, node, () => { void positionOpenHint(anchor, node) })
        : undefined
    }
    node.addEventListener('toggle', onToggle)
    onToggle()
    return () => {
      node.removeEventListener('toggle', onToggle)
      cleanup?.()
    }
  }, [bubble, trigger])
}

