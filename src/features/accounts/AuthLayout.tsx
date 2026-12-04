import { SiteLogo, useSiteBrand } from '../../app/site-brand'
import type { ReactNode } from 'react'
import { ThemeMenu } from '../../theme/ThemeMenu'

export function AuthLayout({ title, children, className = '' }: {
  title: string
  children: ReactNode
  className?: string
}) {
  const brand = useSiteBrand()
  return (
    <main className={className ? `auth-page ${className}` : 'auth-page'}>
      <header className="auth-topbar">
        <a className="brand" href="/" aria-label={`${brand.siteName} 首页`}>
          <SiteLogo />
          <span>{brand.siteName}</span>
        </a>
        <ThemeMenu />
      </header>
      <section className="auth-panel" aria-labelledby="auth-title">
        <div className="auth-heading">
          <h1 id="auth-title">{title}</h1>
          {brand.siteDescription && <p>{brand.siteDescription}</p>}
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
