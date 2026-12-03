import { CircleAlert } from 'lucide-react'
import { Button } from './Button'

type ErrorStateProps = {
  message: string
  onRetry?: () => void
}

export function ErrorState({ message, onRetry }: ErrorStateProps) {
  return (
    <div className="sp-error" role="alert">
      <CircleAlert aria-hidden="true" size={17} />
      <p>{message}</p>
      {onRetry ? <Button className="sp-error-action" onClick={onRetry}>重试</Button> : null}
    </div>
  )
}
