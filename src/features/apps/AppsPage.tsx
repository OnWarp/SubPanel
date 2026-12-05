import { AppWindow, Download } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, ApiClientError } from '../../app/api'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { PageHero } from '../../ui/PageHero'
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

const PLATFORM_TABS: Array<{ value: PlatformName; label: string }> = [
  { value: 'windows', label: 'Windows' },
  { value: 'macos', label: 'macOS' },
  { value: 'android', label: 'Android' },
  { value: 'ios', label: 'iOS' },
  { value: 'linux', label: 'Linux' },
]

function errorMessage(cause: unknown, fallback: string) {
  return cause instanceof ApiClientError ? cause.message : fallback
}

export function AppsPage() {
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
      setError(errorMessage(cause, '加载 APP 列表失败'))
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

  return (
    <div className="page-stack appu-page">
      <PageHero title="客户端下载" />
      {loading ? <LoadingState label="正在加载 APP" /> : null}
      {!loading && error ? <ErrorState message={error} onRetry={() => { load().catch(() => undefined) }} /> : null}
      {!loading && !error && response && !response.downloadsEnabled ? (
        <EmptyState icon={AppWindow} title="APP 下载暂未开放" />
      ) : null}
      {!loading && !error && response?.downloadsEnabled ? (
        <>
          {platform && <div className="appu-filters">
            <SegmentedControl label="平台" value={platform} options={platforms} onChange={setPlatform} />
          </div>}
          {entries.length ? (
            <div className="appu-grid">
              {entries.map(({ app, entry }) => (
                <article className="object-card appu-item" key={app.id}>
                  <div className="appu-card-head">
                    <span className="appu-mark"><AppWindow aria-hidden="true" size={24} /></span>
                    <div className="appu-card-id">
                      <strong className="appu-name">{app.name}</strong>
                    </div>
                  </div>
                  {app.description ? <p className="appu-copy">{app.description}</p> : null}
                  <div className="appu-actions">
                    <Button as="link" to={`/api/apps/${app.id}?download=${entry.id}`} target="_blank" rel="noopener noreferrer">
                      <Download aria-hidden="true" size={16} />下载
                    </Button>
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
            <EmptyState icon={AppWindow} title="暂无可用的 APP" />
          )}
        </>
      ) : null}
    </div>
  )
}
