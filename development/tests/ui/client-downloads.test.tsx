import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ClientAppLink } from '../../../shared/client-apps'
import { ClientDownloadsList } from '../../../src/features/user/ClientDownloads'

const manifest = 'itms-services://?action=download-manifest&url=https://example.com/example-app.plist'

function app(overrides: Partial<ClientAppLink> = {}): ClientAppLink {
  return {
    id: 'cli_1',
    name: '示例客户端',
    platform: 'ios',
    url: manifest,
    description: '点一下即可安装',
    iconUrl: null,
    sortOrder: 0,
    ...overrides,
  }
}

function render(apps: ClientAppLink[]): string {
  return renderToStaticMarkup(createElement(ClientDownloadsList, { apps }))
}

describe('client downloads section', () => {
  it('renders the itms-services manifest as an untouched anchor href', () => {
    const html = render([app()])
    // React escapes `&` as `&amp;` in HTML; the parsed href stays verbatim.
    expect(html).toContain(`href="${manifest.replaceAll('&', '&amp;')}"`)
    expect(html).toContain('示例客户端')
    expect(html).toContain('iOS')
    expect(html).toContain('点一下即可安装')
    // The iOS installer needs the native URL: no tab, no popup, no rewrite.
    const anchor = html.match(/<a [^>]*itms-services[^>]*>/u)?.[0] ?? ''
    expect(anchor).not.toContain('target=')
    expect(anchor).toContain('class="button primary"')
    // Nothing proxies the URL through a helper path.
    expect(html).not.toContain('/api/')
  })

  it('opens an https installer in a new tab', () => {
    const html = render([app({ platform: 'windows', url: 'https://example.com/example-app.exe' })])
    const anchor = html.match(/<a [^>]*https:\/\/example\.com[^>]*>/u)?.[0] ?? ''
    expect(anchor).toContain('target="_blank"')
    expect(anchor).toContain('rel="noopener noreferrer"')
  })

  it('shows one card per link, in the given order', () => {
    const html = render([
      app({ id: 'cli_1', name: '示例客户端 A', sortOrder: 0 }),
      app({ id: 'cli_2', name: '示例客户端 B', platform: 'android', url: 'https://example.com/example-app.apk', sortOrder: 1 }),
    ])
    expect(html.indexOf('示例客户端 A')).toBeLessThan(html.indexOf('示例客户端 B'))
    expect(html).toContain('Android')
    expect(html.match(/<li class="cldl-item"/gu)).toHaveLength(2)
  })

  it('falls back to the platform icon when there is no icon URL', () => {
    const html = render([app()])
    expect(html).not.toContain('<img')
    expect(html).toContain('<svg')
    const branded = render([app({ iconUrl: 'https://example.com/icon.png' })])
    expect(branded).toContain('src="https://example.com/icon.png"')
  })
})
