/** Scroll only the track so a deep link never moves the document. */
export function revealMobileTab(track: HTMLElement, current: Element) {
  function reveal() {
    const item = current.getBoundingClientRect()
    const frame = track.getBoundingClientRect()
    const inset = parseFloat(getComputedStyle(track).scrollPaddingInlineStart) || 0
    const left = item.left - frame.left - inset
    const right = item.right - frame.right + inset
    track.scrollLeft += Math.min(0, left) || Math.max(0, right)
  }
  reveal()
  const observer = new ResizeObserver(reveal)
  observer.observe(track)
  observer.observe(current)
  return () => observer.disconnect()
}
