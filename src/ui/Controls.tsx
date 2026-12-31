import { Children, Fragment, isValidElement, useId, useRef, useState, type ComponentPropsWithRef, type TextareaHTMLAttributes, type ReactNode } from 'react'
import { Select, type SelectOption } from './Select'

type InputProps = ComponentPropsWithRef<'input'>

function promptText(value?: string) {
  return value && !value.endsWith('…') ? `${value.replace(/\.{3}$/, '')}…` : value
}

function useConstraint<T extends HTMLInputElement | HTMLTextAreaElement>(
  props: React.HTMLAttributes<T> & { onChange?: React.ChangeEventHandler<T> },
) {
  const [error, setError] = useState('')
  const errorId = useId()
  return {
    field: {
      'aria-invalid': error ? true : props['aria-invalid'],
      'aria-describedby': [props['aria-describedby'], error && errorId].filter(Boolean).join(' ') || undefined,
      onInvalid(event: React.InvalidEvent<T>) {
        props.onInvalid?.(event)
        if (event.defaultPrevented) return
        event.preventDefault()
        const field = event.currentTarget
        setError(field.validationMessage)
        if (field.form?.querySelector(':invalid') === field) field.focus()
      },
      onChange(event: React.ChangeEvent<T>) {
        if (error) setError(event.currentTarget.validationMessage)
        props.onChange?.(event)
      },
    },
    message: error ? <span id={errorId} className="sp-form-field-error" aria-live="polite">{error}</span> : null,
  }
}

export function Input({ className = '', ...props }: InputProps) {
  const { field, message } = useConstraint<HTMLInputElement>(props)
  const literal = ['email', 'url', 'password', 'search'].includes(props.type ?? '')
    || ['username', 'one-time-code', 'current-password', 'new-password'].includes(props.autoComplete ?? '')
  return <>
    <input spellCheck={literal ? false : undefined} {...props} {...field}
      placeholder={promptText(props.placeholder)} className={`sp-input ${className}`} />
    {message}
  </>
}

export function Textarea({ className = '', ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { field, message } = useConstraint<HTMLTextAreaElement>(props)
  return <>
    <textarea {...props} {...field} className={`sp-textarea ${className}`}
      placeholder={promptText(props.placeholder)}
      onKeyDown={event => {
        props.onKeyDown?.(event)
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.key !== 'Enter'
          || !(event.ctrlKey || event.metaKey)) return
        const form = event.currentTarget.form
        const submit = form?.querySelector<HTMLButtonElement | HTMLInputElement>('button[type=submit], button:not([type]), input[type=submit]')
        if (!form || !submit || submit.matches(':disabled')) return
        event.preventDefault()
        if (!event.repeat) form.requestSubmit(submit)
      }} />
    {message}
  </>
}

export function Checkbox({ className = '', ...props }: InputProps) {
  return <Input {...props} type="checkbox" className={`sp-checkbox ${className}`} />
}

export function DateTimeInput(props: InputProps) {
  return <Input {...props} type="datetime-local" />
}

export function FileInput({ className = '', onChange, ...props }: InputProps) {
  const input = useRef<HTMLInputElement>(null)
  const [filename, setFilename] = useState('未选择文件')
  return <span className={`sp-file ${className}`}><input {...props} ref={input} type="file" hidden onChange={(event) => { setFilename(Array.from(event.currentTarget.files ?? []).map((file) => file.name).join('、') || '未选择文件'); onChange?.(event) }} /><button className="button secondary" type="button" disabled={props.disabled} aria-label={props['aria-label'] ?? '选择文件'} onClick={() => input.current?.click()}>选择文件</button><span aria-live="polite">{filename}</span></span>
}

type ValueChange = { target: { value: string }; currentTarget: { value: string } }
type FormSelectProps = {
  children: ReactNode
  value?: string | number
  id?: string
  name?: string
  disabled?: boolean
  required?: boolean
  'aria-label'?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
  onChange?: (event: ValueChange) => void
}

/** Adapt option markup to the existing project Select, preserving string values */
export function FormSelect({ children, value = '', id, name, disabled, required, onChange, 'aria-label': label, 'aria-describedby': describedBy, 'aria-invalid': invalid }: FormSelectProps) {
  const options: SelectOption[] = []
  const collect = (nodes: ReactNode) => Children.forEach(nodes, (child) => {
    if (!isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(child)) return
    if (child.type === Fragment) collect(child.props.children)
    else if (child.type === 'option') {
      const text = Children.toArray(child.props.children).join('')
      options.push({ value: String(child.props.value ?? text), label: text, disabled: child.props.disabled })
    }
  })
  collect(children)
  const [error, setError] = useState('')
  const errorId = useId()
  // React's native single select falls back to the first option for an unmatched value
  const requested = String(value)
  const current = options.some((option) => option.value === requested) ? requested : (options[0]?.value ?? '')
  return <div className="sp-form-select"><Select id={id} label={label} value={current} options={options} disabled={disabled} invalid={Boolean(error) || invalid} describedBy={[describedBy, error && errorId].filter(Boolean).join(' ') || undefined} onChange={(next) => { setError(''); onChange?.({ target: { value: next }, currentTarget: { value: next } }) }} />{name ? <input type="hidden" name={name} value={current} disabled={disabled} /> : null}{required ? <Input className="sp-select-validation" tabIndex={-1} aria-hidden="true" value={current} required disabled={disabled} onChange={() => {}} onInvalid={(event) => { event.preventDefault(); setError('请选择一项'); event.currentTarget.parentElement?.querySelector('button')?.focus() }} /> : null}{error ? <span className="sp-form-field-error" id={errorId} role="alert">{error}</span> : null}</div>
}
