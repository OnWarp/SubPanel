import { useToast } from '../../ui/Toast'
import { AppWindow, Download } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { errorMessage, api } from '../../app/api'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { ErrorState } from '../../ui/ErrorState'
import { HintTip } from '../../ui/HintTip'
import { Skeleton } from '../../ui/LoadingState'
import { PageHeader } from '../../ui/PageHeader'
import { SegmentedControl } from '../../ui/SegmentedControl'

type PlatformName = 'windows' | 'macos' | 'android' | 'ios' | 'linux'

type UserPlatform = {
  id: string
  platform: PlatformName
  downloadUrl: string
  documentationUrl: string | null
  sortOrder: number
}

type UserApp = {
  id: string
  name: string
  description: string
  sortOrder: number
  platforms: UserPlatform[]
}

type AppsResponse = {
  downloadsEnabled: boolean
  apps: UserApp[]
}

/** An `itms-services://` manifest installs in place; every other link downloads. */
function isManifest(url: string) {
  return url.startsWith('itms-services://')
}

const PLATFORM_TABS: Array<{ value: PlatformName; label: string }> = [
  { value: 'windows', label: 'Windows' },
  { value: 'macos', label: 'macOS' },
  { value: 'android', label: 'Android' },
  { value: 'ios', label: 'iOS' },
  { value: 'linux', label: 'Linux' },
]


export function AppsPage({ embedded = false }: { embedded?: boolean }) {
  const toast = useToast()
  const [response, setResponse] = useState<AppsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedPlatform, setPlatform] = useState<PlatformName>('windows')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setResponse(await api<AppsResponse>('/api/apps'))
    } catch (cause) {
      setResponse(null)
      setError(errorMessage(cause, '加载客户端失败'))
      return null
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const platforms = useMemo(() => {
    const available = new Set(response?.apps.flatMap(app => app.platforms.map(entry => entry.platform)))
    return PLATFORM_TABS.filter(option => available.has(option.value))
  }, [response])
  const platform = platforms.find(option => option.value === selectedPlatform)?.value ?? platforms[0]?.value

  const entries = useMemo(() => {
    const visible: Array<{ app: UserApp; entry: UserPlatform }> = []
    for (const app of response?.apps ?? []) {
      const entry = app.platforms.find((item) => item.platform === platform)
      if (entry) visible.push({ app, entry })
    }
    return visible
  }, [response, platform])

  const tabs = platform && response?.downloadsEnabled
    ? <SegmentedControl label="平台" value={platform} options={platforms} onChange={setPlatform} /> : undefined
  return (
    <div className="page-stack appu-page">
      {embedded ? tabs : <PageHeader title="客户端下载" actions={tabs} />}
      <div style={{ minHeight: 180 }}>
      {loading ? <div className="appu-grid" role="status" aria-label="正在加载客户端">
        {[1, 2, 3].map(key => <div key={key} className="appu-item"><Skeleton /><Skeleton /></div>)}
      </div> : null}
      {!loading && error ? <ErrorState message={error} onRetry={() => { load().catch(() => undefined) }} /> : null}
      {!loading && !error && response && !response.downloadsEnabled ? (
        <EmptyState icon={AppWindow} title="下载暂未开放" />
      ) : null}
      {!loading && !error && response?.downloadsEnabled ? (
        <>
          {entries.length ? (
            <div className="appu-grid">
              {entries.map(({ app, entry }) => (
                <article className={embedded ? "appu-item" : "object-card appu-item"} key={app.id}>
                  <div className="appu-card-head">
                    <span className="appu-mark"><AppWindow aria-hidden="true" size={24} /></span>
                    <div className="appu-card-id">
                      <strong className="appu-name">{app.name}</strong>
                    </div>
                  </div>
                  {app.description && <HintTip text={app.description.trim().replace(/[。．]+$/u, '')} />}
                  <div className="appu-actions">
                    {isManifest(entry.downloadUrl) ? (
                      // The iOS installer only reacts to a real anchor press on the
                      // manifest URL itself, so this href is the stored value verbatim.
                      <Button variant="secondary" as="anchor" href={entry.downloadUrl}>
                        <Download aria-hidden="true" size={16} />安装
                      </Button>
                    ) : (
                      <Button variant="secondary" as="anchor" href={`/api/apps/${app.id}?download=${entry.id}`} target="_blank" rel="noopener noreferrer"
                        onClick={event => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                          event.preventDefault()
                          const url = event.currentTarget.href
                          const tab = window.open('about:blank', '_blank')
                          if (!tab) return toast.notifyError('无法打开下载窗口')
                          tab.opener = null
                          // Check the same-origin redirect without fetching the installer.
                          void fetch(url, { redirect: 'manual', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10000) })
                            .then(result => {
                              if (result.type !== 'opaqueredirect') throw new Error('Missing download redirect')
                              if (!tab.closed) tab.location.replace(url)
                            })
                            .catch(() => {
                              tab.close()
                              toast.notifyError('无法发起下载')
                            })
                        }}>
                        <Download aria-hidden="true" size={16} />下载
                      </Button>
                    )}
                    {entry.documentationUrl ? (
                      <a className="appu-doc-link" href={entry.documentationUrl} target="_blank" rel="noopener noreferrer">
                        使用说明
                      </a>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <EmptyState icon={AppWindow} title="暂无客户端" />
          )}
        </>
      ) : null}
      </div>
    </div>
  )
}
