export type TimelineStep = {
  key: string
  label: string
  meta?: string
  kind: 'thinking' | 'read' | 'grep' | 'edit' | 'done' | 'danger' | 'skipped'
  state: 'done' | 'active' | 'pending'
}

const stateLabels = { done: '已结束', active: '进行中', pending: '待处理' }

export function Timeline({ steps, 'aria-label': label }: {
  steps: readonly TimelineStep[]
  'aria-label': string
}) {
  if (steps.length === 0) return null

  return <ol className="sp-timeline" role="list" aria-label={label}>
    {steps.map(step => <li key={step.key} data-kind={step.kind} data-state={step.state}
      aria-current={step.state === 'active' ? 'step' : undefined}>
      <span className="sp-timeline-label">{step.label}<span className="sr-only"> · {stateLabels[step.state]}</span></span>
      {step.meta !== undefined && <span className="sp-timeline-meta">{step.meta}</span>}
    </li>)}
  </ol>
}
