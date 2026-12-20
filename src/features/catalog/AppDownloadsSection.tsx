import { useCallback, useEffect, useState } from 'react'
import { errorMessage, api, peekApi, watchApi, jsonBody } from '../../app/api'
import { DataHeader } from '../../ui/DataHeader'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { StatusMessage } from '../../ui/StatusMessage'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'


export function AppDownloadsSection() {
  const [enabled, setEnabled] = useState<boolean | null>(() => peekApi<{ enabled: boolean }>('/api/admin/system/app-downloads')?.enabled ?? null)
  const [loading, setLoading] = useState(() => peekApi<{ enabled: boolean }>('/api/admin/system/app-downloads') === undefined)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const toast = useToast()

  const load = useCallback(async () => {
    setLoading(peekApi<{ enabled: boolean }>('/api/admin/system/app-downloads') === undefined)
    setLoadError('')
    try {
      await watchApi<{ enabled: boolean }>('/api/admin/system/app-downloads', (data) => {
        setEnabled(data.enabled)
      })
    } catch (cause) {
      setLoadError(errorMessage(cause, '加载客户端下载设置失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const toggle = async (next: boolean) => {
    if (saving) return
    setSaving(true)
    setSaveError('')
    try {
      const data = await api<{ enabled: boolean }>('/api/admin/system/app-downloads', {
        method: 'PUT',
        body: jsonBody({ enabled: next }),
      })
      setEnabled(data.enabled)
      toast.notify(data.enabled ? '已显示客户端下载板块' : '已隐藏客户端下载板块')
    } catch (cause) {
      setSaveError(errorMessage(cause, '保存客户端下载设置失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="data-section sys-section app-display-section" aria-labelledby="sys-app-downloads-title">
      <DataHeader
        id="sys-app-downloads-title"
        title="用户端显示"
        actions={!loading && !loadError && enabled !== null ? (
          <Switch
            checked={enabled}
            onChange={(checked) => { toggle(checked).catch(() => undefined) }}
            disabled={saving}
            ariaLabel="显示客户端下载板块"
          />
        ) : undefined}
      />
      {loading ? <LoadingState label="正在加载客户端下载设置" /> : null}
      {!loading && loadError ? <ErrorState message={loadError} onRetry={() => { load().catch(() => undefined) }} /> : null}
      {!loading && !loadError && enabled !== null ? (
        <p className="app-display-hint">
          <span>{saving ? '正在保存…' : enabled ? '用户端显示下载板块' : '用户端已隐藏下载板块'}</span>
          <span>隐藏后不会删除已配置的客户端</span>
        </p>
      ) : null}
      {saveError && <StatusMessage tone="error">{saveError}</StatusMessage>}
    </section>
  )
}
