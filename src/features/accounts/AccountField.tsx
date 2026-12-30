import { type ReactNode } from 'react'
import { FormField } from '../../ui/FormField'

export function AccountField({ label, htmlFor, error, children }: {
  label: string
  htmlFor: string
  error?: string
  children: (props: { id: string; 'aria-invalid': boolean; 'aria-describedby': string }) => ReactNode
}) {
  const description = htmlFor + '-error'
  return <FormField label={label} htmlFor={htmlFor}>
    {children({ id: htmlFor, 'aria-invalid': Boolean(error), 'aria-describedby': description })}
    <span id={description} className={error ? 'sp-form-field-error' : undefined}
      style={{ height: '1.5rem', overflow: 'auto', display: 'block' }} role={error ? "alert" : undefined}>{error}</span>
  </FormField>
}
