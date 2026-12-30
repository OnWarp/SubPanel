import { useEffect, useRef, useState } from 'react'
import { api, ApiClientError, jsonBody } from '../../../app/api'
import { Dialog } from '../../../ui/Dialog'
import { DetailList } from '../../../ui/DetailList'
import { Button } from '../../../ui/Button'
import { useContractToast } from '../../layout-feedback/toast-contract-c1'
import { Mark, Probe } from './components'
import { REASON_TEXT, KIND_LABEL, type Challenge, type DetailRequest, type DomainItem, type DomainPayload, type ProbeState, type VerifyOutcome } from './types'
import { acceptedChallenge, asDomain, errorText, failureText, formatTime, probeOf, readDomainProof, reasonOf, stripPeriod } from './utils'

function useCountdown(expiresAt: string | null): number | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!expiresAt) return undefined
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [expiresAt])
  if (!expiresAt) return null
  const end = new Date(expiresAt).getTime()
  if (Number.isNaN(end)) return null
  return Math.max(0, Math.ceil((end - now) / 1000))
}

export function DomainDetail({ site, item, request, onClose, onFailure, onVerified, verifyAbortRef }: {
  site?: boolean
  item: DomainItem | null
  request: DetailRequest | null
  onClose: () => void
  onFailure: () => Promise<void>
  onVerified: (domain: DomainItem) => void
  verifyAbortRef: { current: AbortController | null }
}) {
  const toast = useContractToast()
  const [challenge, setChallenge] = useState<Challenge | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [outcome, setOutcome] = useState<VerifyOutcome>({ phase: 'idle' })
  const [sessionProbe, setSessionProbe] = useState<ProbeState | null>(null)
  const runSeq = useRef(0)
  const runRef = useRef<() => void>(() => undefined)
  const remaining = useCountdown(challenge?.expiresAt ?? null)

  const runVerification = () => {
    if (!item || !request) return
    if (verifyAbortRef.current && !verifyAbortRef.current.signal.aborted) return
    const controller = new AbortController()
    verifyAbortRef.current?.abort()
    verifyAbortRef.current = controller
    const runId = ++runSeq.current
    const kind = request.kind
    const source = item
    const operation = `distribution-domain-verify-${source.id}`
    toast.start(operation, '验证中')
    const fail = (text: string) => {
      setOutcome({ phase: 'failed', text })
      toast.fail(operation, text, { retry: () => runRef.current() })
    }
    controller.signal.addEventListener('abort', () => toast.dismiss(operation), { once: true })
    setVerifying(true)
    setOutcome({ phase: 'running' })
    setSessionProbe('pending')
    void (async () => {
      const finish = () => {
        if (runSeq.current !== runId) return
        setVerifying(false)
        if (verifyAbortRef.current === controller) verifyAbortRef.current = null
      }
      const stale = () => controller.signal.aborted || runSeq.current !== runId
      try {
        const issued = await api<{ challenge?: unknown }>(`/api/admin/system/domains/${kind}/${source.id}/challenge`, {
          method: 'POST',
          body: jsonBody({}),
          signal: controller.signal,
        })
        if (stale()) return
        if (!acceptedChallenge(issued.challenge)) {
          setSessionProbe(null)
          fail(failureText('CHALLENGE_INVALID', '服务返回了无效的验证挑战'))
          return
        }
        const issuedChallenge = issued.challenge
        setChallenge(issuedChallenge)
        let proof: unknown
        try {
          proof = await readDomainProof(source.hostname, issuedChallenge.nonce, controller.signal)
        } catch {
          if (stale()) return
          controller.signal.throwIfAborted()
          setSessionProbe('failed')
          await api(`/api/admin/system/domains/${kind}/${source.id}/verify`, {
            method: 'POST',
            body: jsonBody({ challengeId: issuedChallenge.challengeId, reason: 'PROBE_FAILED' }),
            signal: controller.signal,
          })
          if (!stale()) fail(failureText('PROBE_FAILED'))
          return
        }
        if (stale()) return
        setSessionProbe('ok')
        const result = await api<{ domain?: DomainPayload }>(`/api/admin/system/domains/${kind}/${source.id}/verify`, {
          method: 'POST',
          body: jsonBody({ proof }),
          signal: controller.signal,
        })
        if (stale()) return
        const domain = result.domain ? asDomain(result.domain, kind, source.isPrimary ? source.id : null, source) : null
        if (!domain) throw new Error('服务返回了无效的域名状态')
        onVerified(domain)
        if (domain.verificationStatus === 'verified') {
          const text = domain.enabled ? '验证已通过' : '验证已通过，启用需手动打开'
          setOutcome({ phase: 'success', text })
          toast.succeed(operation, text)
        } else {
          const reason = domain.lastCheckError && REASON_TEXT[domain.lastCheckError] ? domain.lastCheckError : 'TIMEOUT'
          fail(failureText(reason, domain.lastCheckError ?? ''))
        }
      } catch (cause) {
        if (stale()) return
        if (cause instanceof ApiClientError && cause.code === 'VERIFY_FAILED') {
          await onFailure().catch(() => undefined)
          if (stale()) return
        }
        const reason = reasonOf(cause)
        fail(reason ? failureText(reason, errorText(cause)) : stripPeriod(errorText(cause) || '验证失败'))
      } finally {
        finish()
      }
    })()
  }
  runRef.current = runVerification

  useEffect(() => {
    setChallenge(null)
    setOutcome({ phase: 'idle' })
    setSessionProbe(null)
  }, [request?.kind, request?.id])

  useEffect(() => {
    if (!request?.autoStart) return undefined
    runRef.current()
    return () => verifyAbortRef.current?.abort()
  }, [request])

  const httpsState = sessionProbe ?? (item ? probeOf(item.health, 'https') : 'unchecked')
  const serviceState = sessionProbe ?? (item ? probeOf(item.health, 'service') : 'unchecked')
  const actionLabel = outcome.phase === 'failed' ? '重试' : outcome.phase === 'success' ? '重新验证' : '验证'
  return (
    <Dialog open={item !== null} title={item?.hostname ?? '域名详情'} appearance="content" size="l" onClose={() => { if (item && (verifying || outcome.phase === 'failed')) toast.dismiss(`distribution-domain-verify-${item.id}`); onClose() }}
      headerStatus={item ? <Mark status={item.verificationStatus} /> : undefined}
      footer={() => (
        <Button variant="primary" loading={verifying} disabled={!item} onClick={() => runRef.current()}>{actionLabel}</Button>
      )}>
      {item ? (
        <div className="form-stack">
          <div aria-live="polite">
            <DetailList items={[
              { id: 'hostname', label: '域名', value: item.hostname },
              { id: 'purpose', label: '用途', value: KIND_LABEL[item.purpose] },
              { id: 'primary', label: '主链接', value: item.isPrimary ? '是' : '否' },
              { id: 'enabled', label: '启用', value: item.enabled ? '已启用' : '未启用' },
              { id: 'note', label: '备注', value: item.note || '无' },
              { id: 'verifiedAt', label: '验证时间', value: item.verifiedAt ? formatTime(item.verifiedAt) : '未验证' },
              { id: 'https', label: 'HTTPS', value: <Probe status={httpsState} /> },
              { id: 'service', label: '服务可达性', value: <Probe status={serviceState} /> },
              { id: 'checked', label: '最近检查', value: item.lastCheckAt ? formatTime(item.lastCheckAt) : '未检查' },
              { id: 'check-result', label: '检查结果', value: item.lastCheckError ? stripPeriod(item.lastCheckError) : '—' },
            ]} />
          </div>
          <section className="sys-domain-verify" aria-label="HTTP 验证">
            <h3>HTTP 验证</h3>
            <p className="sys-hint">
              {challenge
                ? remaining !== null && remaining > 0
                  ? `有效期至 ${formatTime(challenge.expiresAt)}，剩余 ${remaining} 秒`
                  : `有效期至 ${formatTime(challenge.expiresAt)}，挑战已过期`
                : '挑战有效期 120 秒'}
            </p>
          </section>
        </div>
      ) : null}
    </Dialog>
  )
}
