import { SiteLogo, useSiteBrand } from '../../app/site-brand'
import type { ReactNode } from 'react'
import { ThemeMenu } from '../../theme/ThemeMenu'

export function AuthBrand({ linked = false }: { linked?: boolean }) {
  const { siteName } = useSiteBrand()
  const content = <><SiteLogo /><span>{siteName}</span></>
  return linked
    ? <a className="brand" href="/" aria-label={`${siteName} 首页`}>{content}</a>
    : <span className="brand">{content}</span>
}

export function AuthFormError({ message }: { message: string }) {
  return <div className="auth-form-error" role="alert">{message}</div>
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
