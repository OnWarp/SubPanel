import { CircleAlert, CircleCheck, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

type ToastTone = 'note' | 'error'

type ToastEntry = {
  id: number
  message: string
  tone: ToastTone
}

export type ToastApi = {
  notify: (message: string) => void
  notifyError: (message: string) => void
  dismiss: () => void
}

const NOTE_DURATION = 2500
const ERROR_DURATION = 5000

const ToastContext = createContext<ToastApi | null>(null)

function currentDialog() {
  return document.activeElement?.closest('dialog:modal') ??
    Array.from(document.querySelectorAll('dialog:modal')).at(-1) ?? null
}

function subscribeToDialogs(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] })
  return () => observer.disconnect()
}

function ToastViewport({ toast, dismiss }: { toast: ToastEntry; dismiss: () => void }) {
  const dialog = useSyncExternalStore(subscribeToDialogs, currentDialog, () => null)
  const Icon = toast.tone === 'error' ? CircleAlert : CircleCheck
  const content = (
    <div className="sp-toast-stack">
      <div key={toast.id} className={`sp-toast sp-toast-${toast.tone}`}>
        <div className="sp-toast-message" role={toast.tone === 'error' ? 'alert' : 'status'}>
          <Icon size={18} aria-hidden="true" />
          <span>{toast.message}</span>
        </div>
        <button type="button" className="icon-button sp-toast-close" aria-label="关闭通知" onClick={dismiss}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
  return dialog ? createPortal(content, dialog) : content
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastEntry | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const counter = useRef(0)

  const dismiss = useCallback(() => {
    window.clearTimeout(timer.current)
    setToast(null)
  }, [])

  const push = useCallback((tone: ToastTone, message: string) => {
    if (!message) return
    window.clearTimeout(timer.current)
    setToast({ id: ++counter.current, tone, message })
    timer.current = window.setTimeout(dismiss, tone === 'error' ? ERROR_DURATION : NOTE_DURATION)
  }, [dismiss])

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const api = useMemo<ToastApi>(() => ({
    notify: (message) => push('note', message),
    notifyError: (message) => push('error', message),
    dismiss,
  }), [dismiss, push])

  return (
    <ToastContext value={api}>
      {children}
      {toast && <ToastViewport toast={toast} dismiss={dismiss} />}
    </ToastContext>
  )
}

// eslint-disable-next-line react/only-export-components -- The hook and provider share one private context.
export function useToast(): ToastApi {
  const value = useContext(ToastContext)
  if (!value) throw new Error('useToast must be used inside ToastProvider')
  return value
}
