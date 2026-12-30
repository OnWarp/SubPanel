import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { HintTip } from './HintTip'

type FormFieldProps = {
  label: string
  error?: string
  hint?: string
  hintTip?: string
  children: ReactNode | ((control: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode)
  htmlFor?: string
  /** Content editors opt out of the short field cap. */
  wide?: boolean
}

export function FormRow({ label, error, hint, hintTip, children, htmlFor, wide = false }: FormFieldProps) {
  const id = useId()
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const field = row.current
    if (!field || !error) return
    const scope = field.closest('form, dialog, main') ?? field.parentElement
    if (scope?.querySelector('.sp-form-field[data-invalid]') !== field) return
    field.querySelector<HTMLElement>('input:not([type=hidden], :disabled), textarea, select, [role=combobox]')?.focus()
  }, [error])
  const controlId = htmlFor ?? id
  const errorId = `${id}-field-error`
  const describedBy = [hint && `${id}-hint`, errorId].filter(Boolean).join(' ')
  const labelNode = <label className="sp-form-field-label" htmlFor={typeof children === 'function' ? controlId : htmlFor}>{label}</label>
  return (
    <div ref={row} data-invalid={error ? true : undefined} className={`sp-form-field${wide ? ' sp-form-field-wide' : ''}`}>
      {hintTip ? <div className="sp-form-field-label-row">{labelNode}<HintTip text={hintTip} /></div> : labelNode}
      {typeof children === 'function' ? children({
        id: controlId,
        'aria-describedby': describedBy || undefined,
        'aria-invalid': error ? true : undefined,
      }) : children}
      {hint ? <p className="sp-form-hint" id={`${id}-hint`}>{hint}</p> : null}
      <p className="sp-form-field-error" id={errorId} role={error ? 'alert' : undefined} tabIndex={error ? 0 : undefined}>{error}</p>
    </div>
  )
}

type FormGroupProps = {
  title?: string
  hint?: string
  hintTip?: string
  children: ReactNode
  id?: string
}

/** Shared settings and dialog group. Title, then fields, separated by a hairline when stacked. */
export function FormGroup({ title, hint, hintTip, children, id }: FormGroupProps) {
  const generatedId = useId()
  const titleId = id ?? generatedId
  return (
    <section className="sp-form-group" aria-labelledby={title ? titleId : undefined}>
      {title ? (
        hintTip
          ? <div className="sp-form-group-heading"><h3 className="sp-form-group-title" id={titleId}>{title}</h3><HintTip text={hintTip} /></div>
          : <h3 className="sp-form-group-title" id={titleId}>{title}</h3>
      ) : null}
      {hint ? <p className="sp-form-hint">{hint}</p> : null}
      {children}
    </section>
  )
}

export function FormActions({ children }: { children: ReactNode }) {
  return <div className="form-actions sp-form-actions">{children}</div>
}

/** Low-frequency fields stay closed until the operator asks for them. */
export function AdvancedFields({ label = '高级选项', children }: { label?: string; children: ReactNode }) {
  return (
    <details className="sp-advanced">
      <summary>{label}</summary>
      <div className="sp-advanced-body">{children}</div>
    </details>
  )
}



export { FormRow as FormField }
