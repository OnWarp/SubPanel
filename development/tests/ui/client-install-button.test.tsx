import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { installUrlScheme } from '../../../worker/apps/schema'
import { Button } from '../../../src/ui/Button'

// The operations client-downloads page is the only client install surface.
// An iOS entry stores an `itms-services://` manifest verbatim and the user side
// must hand that exact URL to the system installer through a native anchor.

const manifest = 'itms-services://?action=download-manifest&url=https://example.com/moneyback.plist'

describe('install url allowlist', () => {
  it('accepts https packages and an iOS manifest', () => {
    expect(installUrlScheme('https://cdn.example.com/app.exe')).toBe('https')
    expect(installUrlScheme(manifest)).toBe('itms-services')
  })

  it('rejects every other protocol and a malformed manifest', () => {
    for (const rejected of [
      'http://cdn.example.com/app.exe',
      'javascript:alert(1)',
      'data:text/plain,hi',
      'file:///tmp/app.exe',
      'ftp://cdn.example.com/app.exe',
      '/api/apps/app_1?download=plt_1',
      'itms-services://?action=download-manifest&url=http://cdn.example.com/app.plist',
      'itms-services://?action=download-manifest',
      'itms-services://?action=install&url=https://cdn.example.com/app.plist',
      'itms-services://',
      'https://cdn.example.com/app exe',
    ]) {
      expect(installUrlScheme(rejected), rejected).toBeNull()
    }
  })
})

describe('install button', () => {
  it('renders the manifest as an untouched native anchor', () => {
    const html = renderToStaticMarkup(createElement(Button, { as: 'anchor', href: manifest }, '安装'))
    // React escapes `&` as `&amp;`; the parsed href stays byte-identical.
    expect(html).toContain(`href="${manifest.replaceAll('&', '&amp;')}"`)
    expect(html).toContain('class="button secondary"')
    // A new tab would lose the user gesture the iOS installer needs.
    expect(html).not.toContain('target=')
  })
})

describe('admin client download page', () => {
  const page = readFileSync('src/features/catalog/AppsPage.tsx', 'utf8')

  it('never falls back to an internal app id in the name column', () => {
    expect(page).not.toContain('app.description || app.id')
  })

  it('accepts the iOS manifest in the download link field', () => {
    expect(page).toContain('isInstallUrl(row.downloadUrl.trim())')
    expect(page).toContain('itms-services://?action=download-manifest&url=https://…')
  })
})

describe('admin client download styles', () => {
  const css = readFileSync('src/styles/pages-apps.css', 'utf8')

  it('bounds the table columns instead of letting the platform column collapse', () => {
    expect(css).toContain('.app-page .sp-table {')
    expect(css).toMatch(/\.app-page \.sp-table[\s\S]*?table-layout: fixed;/u)
    expect(css).toContain('.app-page .app-badges {')
  })

  it('keeps the search box compact', () => {
    expect(css).toMatch(/\.app-search \{[^}]*max-width: 220px;/u)
  })
})
