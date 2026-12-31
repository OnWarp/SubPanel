import { useEffect, useRef } from 'react'

import { animate } from 'motion/mini'

const pulseScale = ['scaleY(1)', 'scaleY(1.55)', 'scaleY(1)']
const pulseTiming = {
  duration: 1.2,
  ease: [.2, .7, .3, 1] as [number, number, number, number],
  repeat: 2,
}

function LoadingIndicator() {
  const indicator = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const dots = indicator.current?.children
    if (!dots || typeof Element.prototype.animate !== 'function') return

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let animations: ReturnType<typeof animate>[] = []
    const cancel = () => {
      animations.forEach(animation => animation.cancel())
      animations = []
    }
    const update = () => {
      cancel()
      if (reducedMotion.matches) return
      animations = Array.from(dots, (dot, index) => animate(dot, { transform: pulseScale }, {
        ...pulseTiming,
        delay: index * .12,
      }))
    }

    update()
    reducedMotion.addEventListener('change', update)
    return () => {
      reducedMotion.removeEventListener('change', update)
      cancel()
    }
  }, [])

  return <span ref={indicator} className="sp-loading-indicator" aria-hidden="true">
    <span /><span /><span />
  </span>
}

type LoadingStateProps = {
  label?: string
}

export function LoadingState({ label = '正在加载' }: LoadingStateProps) {
  return (
    <div className="sp-loading" role="status" aria-live="polite">
      <LoadingIndicator />
      <span className="sp-loading-label">{label.endsWith('…') ? label : `${label}…`}</span>
    </div>
  )
}

export function LoadingScreen() {
  return <main className="loading-screen" role="status">
    <span className="sp-loading">
      <LoadingIndicator />
      <span>正在加载…</span>
    </span>
  </main>
}

/** Decorative placeholder. The surrounding loading region announces its state. */
export function Skeleton() {
  return <span className="sp-table-placeholder content-skeleton" aria-hidden="true" />
}
