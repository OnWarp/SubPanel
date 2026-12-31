import { SiteLogo, useSiteBrand } from '../../app/site-brand'
import type { ReactNode } from 'react'
import { ThemeMenu } from '../../theme/ThemeMenu'

export function AuthBrand({ linked = false }: { linked?: boolean }) {
  const { siteName } = useSiteBrand()
  const content = <><SiteLogo /><span translate="no">{siteName}</span></>
  return linked
    ? <a className="brand" href="/" aria-label={`${siteName} 首页`}>{content}</a>
    : <span className="brand">{content}</span>
}

export function AuthFormError({ id, message }: { id?: string; message: string }) {
  return <div id={id} className="auth-form-error" role={message ? 'alert' : undefined}>{message}</div>
}

export type AuthErrors = Record<string, string>

function fieldError(input: HTMLInputElement): string {
  const value = input.type === 'password' || input.autocomplete.endsWith('password')
    ? input.value
    : input.value.trim()
  if (input.required && !value) return '请填写此项'
  if (!value) return ''
  if (input.type === 'email' && (input.validity.typeMismatch || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value))) {
    return '请输入有效的邮箱'
  }
  if (input.validity.patternMismatch) {
    return input.name === 'code' ? '请输入 6 位数字验证码' : '请使用字母、数字或 . _ -'
  }
  if (input.minLength >= 0 && value.length < input.minLength) return `至少输入 ${input.minLength} 个字符`
  if (input.maxLength >= 0 && value.length > input.maxLength) return `最多输入 ${input.maxLength} 个字符`
  return ''
}

// eslint-disable-next-line react/only-export-components -- Authentication pages share these field rules.
export function validateAuthFields(form: HTMLFormElement, only?: string): AuthErrors {
  const errors: AuthErrors = {}
  let firstInvalid: HTMLInputElement | undefined
  for (const input of form.elements) {
    if (!(input instanceof HTMLInputElement) || !input.name || input.disabled || (only && input.name !== only)) continue
    const error = fieldError(input)
    if (!error) continue
    errors[input.name] = error
    firstInvalid ??= input
  }
  firstInvalid?.focus()
  return errors
}

export function AuthLayout({ title, children, className = '' }: {
  title: string
  children: ReactNode
  className?: string
}) {
  const brand = useSiteBrand()
  return (
    <main className={className ? `auth-page ${className}` : 'auth-page'}>
      <section className="auth-panel" aria-labelledby="auth-title">
        <header className="auth-topbar">
          <AuthBrand linked />
          <ThemeMenu />
        </header>
        <div className="auth-heading">
          <h1 id="auth-title">{title}</h1>
          {brand.siteDescription && <p title={brand.siteDescription}>{brand.siteDescription}</p>}
        </div>
        {children}
      </section>
      {(brand.footerText || brand.supportUrl || brand.contactEmail) && <footer className="site-auth-footer">
        {brand.footerText && <p>{brand.footerText}</p>}
        {brand.supportUrl && <a href={brand.supportUrl}>客服</a>}
        {brand.contactEmail && <a href={`mailto:${brand.contactEmail}`}>{brand.contactEmail}</a>}
      </footer>}
    </main>
  )
}
