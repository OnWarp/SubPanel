import { ArrowUpRight, ChevronRight, ExternalLink } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { MouseEventHandler, ReactNode } from 'react'

type QuickEntryCardProps = {
  icon: ReactNode
  title: ReactNode
  isExternal?: boolean
} & ({ href: string; onClick?: MouseEventHandler<HTMLAnchorElement> } | { href?: undefined; onClick: MouseEventHandler<HTMLButtonElement> })

export function QuickEntryCard({ icon, title, href, onClick, isExternal = false }: QuickEntryCardProps) {
  const content = <>
    <span className="sp-quick-entry-icon" aria-hidden="true">{icon}</span>
    <span className="sp-quick-entry-text"><strong>{title}</strong></span>
    {isExternal ? (
      <ExternalLink className="sp-quick-entry-arrow" size={16} aria-hidden="true" />
    ) : href ? (
      <ArrowUpRight className="sp-quick-entry-arrow" size={16} aria-hidden="true" />
    ) : (
      <ChevronRight className="sp-quick-entry-arrow" size={16} aria-hidden="true" />
    )}
  </>
  if (href !== undefined && !isExternal) return <Link className="sp-quick-entry" to={href} onClick={onClick as MouseEventHandler<HTMLAnchorElement>}>{content}</Link>
  return href !== undefined ? (
    <a
      className="sp-quick-entry"
      href={href}
      target={isExternal ? '_blank' : undefined}
      rel={isExternal ? 'noopener noreferrer' : undefined}
      onClick={onClick as MouseEventHandler<HTMLAnchorElement>}
    >
      {content}
    </a>
  ) : (
    <button type="button" className="sp-quick-entry" onClick={onClick as MouseEventHandler<HTMLButtonElement>}>
      {content}
    </button>
  )
}
