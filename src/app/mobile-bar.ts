import { useState } from 'react'

const mobileBarKey = 'subpanel:mobile-bar'
type MobileBarStyle = 'floating' | 'inset'

// The stored floating/inset value is retained for compatibility; the
// mobile shell is full-bleed with a flush bottom bar either way, so the
// preference no longer changes mobile geometry and has no settings UI.

function readStyle(key: string): MobileBarStyle {
  if (key === mobileBarKey) return 'floating'
  try {
    const saved = localStorage.getItem(key) ?? localStorage.getItem(mobileBarKey)
    return saved === 'inset' ? 'inset' : 'floating'
  } catch { return 'floating' }
}

// Per account so switching accounts does not inherit the previous dock
// style; the legacy global key seeds the first read for existing users.
export function useMobileBarPreference(userId?: string) {
  const key = userId ? `${mobileBarKey}:${encodeURIComponent(userId)}` : mobileBarKey
  const [state, setState] = useState(() => ({ key, style: readStyle(key) }))
  const style = state.key === key ? state.style : readStyle(key)

  const changeStyle = (next: MobileBarStyle) => {
    try { localStorage.setItem(key, next) } catch { /* storage unavailable */ }
    setState({ key, style: next })
  }

  return { style, changeStyle }
}
