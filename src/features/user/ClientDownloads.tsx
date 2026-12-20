import {
  AppWindow,
  ArrowUpRight,
  Download,
  Laptop,
  Monitor,
  Smartphone,
  Tablet,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import {
  clientAppScheme,
  compareClientApps,
  platformLabel,
  type ClientAppLink,
  type ClientAppPlatform,
} from '../../../shared/client-apps'
import { peekSessionApi, api } from '../../app/api'
import { useSession } from '../../app/session'
import { Button } from '../../ui/Button'
import { InlineMessage } from '../../ui/InlineMessage'
import { LoadingState } from '../../ui/LoadingState'

const platformIcons: Record<ClientAppPlatform, LucideIcon> = {
  ios: Smartphone,
  android: Smartphone,
  windows: Monitor,
  macos: Laptop,
  linux: Tablet,
  generic: AppWindow,
}

export type ClientAppsResponse = { apps: ClientAppLink[] }

function platformIcon(platform: string): LucideIcon {
  return platformIcons[platform as ClientAppPlatform] ?? AppWindow
}

/**
 * The pure card list. The primary action is a plain anchor: the browser must
 * see the native `itms-services://` URL to hand it to the iOS installer, so
 * nothing here fetches, rewrites the URL or wraps the click in a popup.
 */
export function ClientDownloadsList({ apps, scale = 'default' }: { apps: ClientAppLink[], scale?: 'default' | 'compact' }) {
  return <section className={`content-section cldl-section cldl-card is-${scale}`} aria-labelledby="client-downloads-title">
    <h2 id="client-downloads-title">客户端下载</h2>
    <ul className="cldl-list">
      {apps.map(app => {
        const PlatformIcon = platformIcon(app.platform)
        const scheme = clientAppScheme(app.url)
        return <li className="cldl-item" key={app.id}>
          <div className="cldl-head">
            <span className="cldl-mark" aria-hidden="true">
              {app.iconUrl
                ? <img src={app.iconUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
                : <PlatformIcon size={22} />}
            </span>
            <div className="cldl-id">
              <span className="cldl-name">{app.name}</span>
              <span className="cldl-platform">{platformLabel(app.platform)}</span>
            </div>
          </div>
          {app.description ? <p className="cldl-copy">{app.description}</p> : null}
          <div className="cldl-actions">
            {scheme === 'itms-services'
              ? <Button as="anchor" variant="primary" href={app.url}>
                <Download aria-hidden="true" size={16} />安装
              </Button>
              : <Button as="anchor" variant="primary" href={app.url} target="_blank" rel="noopener noreferrer">
                <Download aria-hidden="true" size={16} />下载
                <ArrowUpRight aria-hidden="true" size={14} />
              </Button>}
          </div>
        </li>
      })}
    </ul>
  </section>
}

/**
 * Install links for signed-in users. The section stays out of the page when
 * there is nothing enabled to install.
 */
export function ClientDownloads({ scale = 'default' }: { scale?: 'default' | 'compact' } = {}) {
  const { user } = useSession()
  // The session cache paints the last answer at once; the fetch below revalidates.
  const cached = user ? peekSessionApi<ClientAppsResponse>('/api/client-apps', user) : undefined
  const [apps, setApps] = useState<ClientAppLink[] | null>(() => (cached ? [...cached.apps].sort(compareClientApps) : null))
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(cached === undefined)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void api<ClientAppsResponse>('/api/client-apps', { signal: controller.signal, cache: 'no-store' })
      .then(result => {
        if (controller.signal.aborted) return
        setApps([...result.apps].sort(compareClientApps))
        setError('')
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('加载客户端下载失败')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [attempt])

  if (loading) return <section className="content-section cldl-section" aria-label="客户端下载">
    <h2>客户端下载</h2>
    <LoadingState label="正在加载客户端" />
  </section>

  if (!apps?.length) {
    return error ? <section className="content-section cldl-section" aria-label="客户端下载">
      <h2>客户端下载</h2>
      <InlineMessage tone="error">{error}</InlineMessage>
      <Button type="button" onClick={() => {
        setError('')
        setLoading(true)
        setAttempt(previous => previous + 1)
      }}>重试</Button>
    </section> : null
  }

  return <ClientDownloadsList apps={apps} scale={scale} />
}
