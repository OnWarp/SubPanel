import { Check, CircleAlert, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { copyToClipboard } from '../app/clipboard'

type CopyButtonProps = {
  value: string
  label?: string
  copiedLabel?: string
  variant?: 'secondary' | 'full-width'
  iconOnly?: boolean
  className?: string
  onError?: (cause: unknown) => void
  onCopied?: () => void
}

/**
 * Copy action with in-place feedback: the button itself flips to the copied
 * label for 1.5s instead of raising a toast (plan section 5.3).
 */
export function CopyButton({ value, label = '复制', copiedLabel = '已复制', variant = 'secondary', iconOnly = false, className, onError, onCopied }: CopyButtonProps) {
  const [feedback, setFeedback] = useState<'copied' | 'error'>()
  const copying = useRef(false)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = async () => {
    if (copying.current) return
    copying.current = true
    window.clearTimeout(timer.current)
    try {
      await copyToClipboard(value)
      setFeedback('copied')
      onCopied?.()
    } catch (cause) {
      setFeedback('error')
      onError?.(cause)
    } finally {
      copying.current = false
      timer.current = window.setTimeout(() => setFeedback(undefined), 1500)
    }
  }

  const Icon = feedback === 'copied' ? Check : feedback === 'error' ? CircleAlert : Copy
  const text = feedback === 'copied' ? copiedLabel : feedback === 'error' ? '复制失败' : label
  const stateClass = feedback ? ` sp-copy-${feedback}` : ''
  if (iconOnly) {
    return (
      <button
        type="button"
        className={`icon-button${stateClass}${className ? ` ${className}` : ''}`}
        aria-label={text}
        title={text}
        onClick={copy}
      >
        <Icon aria-hidden="true" size={16} />
      </button>
    )
  }
  return (
    <button type="button" className={`button ${variant === 'full-width' ? 'secondary sp-copy-full-width' : variant}${stateClass}${className ? ` ${className}` : ''}`} onClick={copy}>
      <Icon aria-hidden="true" size={16} />
      {text}
    </button>
  )
}
