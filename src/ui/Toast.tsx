import { CircleAlert, CircleCheck, RefreshCw, X } from 'lucide-react'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

type ToastTone = 'progress' | 'note' | 'error'
type FailureOptions = { retry?: () => void; persistent?: boolean }

type ToastEntry = {
  id: string | number
  message: string
  tone: ToastTone
  retry?: () => void
  remaining: number | null
  deadline?: number
  timer?: ReturnType<typeof setTimeout>
  paused?: boolean
}

export type ToastApi = {
  notify: (message: string) => void
  notifyError: (message: string) => void
  start: (id: string, message: string) => void
  update: (id: string, message: string) => void
  succeed: (id: string, message: string) => void
  fail: (id: string, message: string, options?: FailureOptions) => void
  dismiss: (id?: string) => void
}

const NOTE_DURATION = 3000
const ERROR_DURATION = 8000
const VISIBLE_LIMIT = 3
const ToastContext = createContext<ToastApi | null>(null)

// eslint-disable-next-line react/only-export-components -- Lifecycle store also exercised by the toast unit tests.
export function createToastStore() {
  let entries: ToastEntry[] = []
  let visible: ToastEntry[] = []
  let counter = 0
  const listeners = new Set<() => void>()

  function stopTimer(entry: ToastEntry) {
    if (entry.deadline === undefined) return
    clearTimeout(entry.timer)
    entry.remaining = Math.max(0, entry.deadline - Date.now())
    entry.deadline = undefined
    entry.timer = undefined
  }

  function startTimer(entry: ToastEntry) {
    if (entry.deadline !== undefined || entry.remaining === null || entry.paused) return
    entry.deadline = Date.now() + entry.remaining
    entry.timer = setTimeout(() => remove(entry.id), entry.remaining)
  }

  function publish() {
    const retained = visible.map(previous => entries.find(entry => entry.id === previous.id))
      .filter(entry => entry !== undefined)
    const waiting = entries.filter(entry => !retained.includes(entry))
    const prioritized = waiting.filter(entry => entry.tone !== 'note')
    const successes = waiting.filter(entry => entry.tone === 'note')
    visible = [...retained, ...prioritized, ...successes].slice(0, VISIBLE_LIMIT)
    visible.forEach(startTimer)
    listeners.forEach(listener => listener())
  }

  function remove(id?: ToastEntry['id']) {
    entries = entries.filter(entry => {
      if (id !== undefined && entry.id !== id) return true
      stopTimer(entry)
      return false
    })
    publish()
  }

  function put(entry: ToastEntry) {
    const index = entries.findIndex(previous => previous.id === entry.id)
    if (index >= 0) {
      stopTimer(entries[index])
      entry.paused = entries[index].paused
      entries[index] = entry
    } else {
      if (visible.length === VISIBLE_LIMIT) {
        const oldestSuccess = visible.find(previous => previous.tone === 'note')
        if (oldestSuccess) {
          stopTimer(oldestSuccess)
          entries = entries.filter(previous => previous !== oldestSuccess)
        }
      }
      entries.push(entry)
    }
    publish()
  }

  const api: ToastApi = {
    notify: (message) => {
      if (message) put({ id: ++counter, message, tone: 'note', remaining: NOTE_DURATION })
    },
    notifyError: (message) => {
      if (message) put({ id: ++counter, message, tone: 'error', remaining: ERROR_DURATION })
    },
    start: (id, message) => put({ id, message, tone: 'progress', remaining: null }),
    update: (id, message) => {
      const entry = entries.find(previous => previous.id === id)
      if (entry?.tone === 'progress' && entry.message !== message) put({ ...entry, message })
    },
    succeed: (id, message) => put({ id, message, tone: 'note', remaining: NOTE_DURATION }),
    fail: (id, message, options) => put({
      id, message, tone: 'error', retry: options?.retry,
      remaining: options?.retry || options?.persistent ? null : ERROR_DURATION,
    }),
    dismiss: remove,
  }

  return {
    api,
    remove,
    snapshot: () => visible,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    pause(id: ToastEntry['id'], paused: boolean) {
      const entry = visible.find(previous => previous.id === id)
      if (!entry || entry.paused === paused) return
      entry.paused = paused
      if (paused) stopTimer(entry)
      else startTimer(entry)
    },
    retry(id: ToastEntry['id']) {
      try {
        visible.find(entry => entry.id === id)?.retry?.()
      } catch {
        // Keep the failure available if the handler throws before changing it.
      }
    },
  }
}

const dialogOrder = new WeakMap<Element, number>()
let dialogSequence = 0

function currentDialog() {
  const dialogs = Array.from(document.querySelectorAll('dialog:modal'))
  const latest = dialogs.reduce<Element | undefined>((top, dialog) =>
    (dialogOrder.get(dialog) ?? 0) > (top ? dialogOrder.get(top) ?? 0 : 0) ? dialog : top, undefined)
  return latest ?? document.activeElement?.closest('dialog:modal') ?? dialogs.at(-1) ?? null
}

function subscribeToDialogs(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  const trackOpening = (event: Event) => {
    if (event instanceof ToggleEvent && event.newState === 'open' && event.target instanceof HTMLDialogElement) {
      dialogOrder.set(event.target, ++dialogSequence)
    }
  }
  document.body.addEventListener('beforetoggle', trackOpening, true)
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] })
  return () => {
    document.body.removeEventListener('beforetoggle', trackOpening, true)
    observer.disconnect()
  }
}

type ToastStore = ReturnType<typeof createToastStore>

function ToastCard({ toast, store }: { toast: ToastEntry; store: ToastStore }) {
  const card = useRef<HTMLDivElement>(null)
  const hovered = useRef(false)
  const focused = useRef(false)
  const Icon = toast.tone === 'error' ? CircleAlert : toast.tone === 'progress' ? RefreshCw : CircleCheck
  const pause = () => store.pause(toast.id, hovered.current || focused.current)

  useLayoutEffect(() => {
    // A focused retry or close button can disappear without dispatching blur.
    focused.current = card.current?.contains(document.activeElement) ?? false
    store.pause(toast.id, hovered.current || focused.current)
  }, [store, toast.id, toast.tone, toast.retry])

  return <div ref={card} className={`sp-toast sp-toast-${toast.tone}`}
    onMouseEnter={() => { hovered.current = true; pause() }}
    onMouseLeave={(event) => {
      hovered.current = false
      focused.current = event.currentTarget.contains(document.activeElement)
      pause()
    }}
    onFocus={() => { focused.current = true; pause() }}
    onBlur={(event) => {
      focused.current = event.currentTarget.contains(event.relatedTarget)
      pause()
    }}>
    <div className="sp-toast-message" aria-live="polite" role={toast.tone === 'error' ? 'alert' : 'status'}>
      <Icon size={18} aria-hidden="true" />
      <span>{toast.message}</span>
    </div>
    {toast.retry && <button type="button" className="button secondary sp-toast-retry" onClick={() => store.retry(toast.id)}>重试</button>}
    {toast.tone !== 'progress' && <button type="button" className="icon-button sp-toast-close" aria-label="关闭通知" onClick={() => store.remove(toast.id)}>
      <X size={16} aria-hidden="true" />
    </button>}
  </div>
}

function ToastViewport({ store }: { store: ToastStore }) {
  const dialog = useSyncExternalStore(subscribeToDialogs, currentDialog, () => null)
  const toasts = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot)
  const [host] = useState(() => {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null
    const element = document.createElement('div')
    element.className = 'sp-toast-stack'
    return element
  })

  useLayoutEffect(() => {
    if (!host) return
    (dialog ?? document.body).append(host)
    // A manual popover puts the stack in the top layer and keeps fixed positioning
    // relative to the viewport when the mobile dialog uses translate.
    if (dialog) {
      host.popover = 'manual'
      host.showPopover()
    }
    return () => {
      if (host.matches(':popover-open')) host.hidePopover()
      host.removeAttribute('popover')
      host.remove()
      store.snapshot().forEach(toast => store.pause(toast.id, false))
    }
  }, [dialog, host, store])

  return host && createPortal(toasts.map(toast => <ToastCard key={`${typeof toast.id}:${toast.id}`} toast={toast} store={store} />), host)
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createToastStore)
  useEffect(() => () => store.remove(), [store])

  return (
    <ToastContext value={store.api}>
      {children}
      <ToastViewport store={store} />
    </ToastContext>
  )
}

// eslint-disable-next-line react/only-export-components -- The hook and provider share one private context.
export function useToast(): ToastApi {
  const value = useContext(ToastContext)
  if (!value) throw new Error('useToast must be used inside ToastProvider')
  return value
}
