import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Textarea } from '../../ui/Controls'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { errorMessage, api, peekApi, watchApi, jsonBody } from '../../app/api'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { ErrorState } from '../../ui/ErrorState'
import { FormField } from '../../ui/FormField'
import { LoadingState } from '../../ui/LoadingState'
import { DetailPage } from '../../ui/patterns/DetailPage'
import { StatusBadge } from '../../ui/StatusBadge'
import { useToast } from '../../ui/Toast'
import { TicketThread } from './TicketThread'
import { ticketState, type Ticket, type TicketReply, type TicketThreadData } from './types'


export function AdminTicketDetailPage() {
  const { id = '' } = useParams()
  const [thread, setThread] = useState<TicketThreadData | null>(() => peekApi<TicketThreadData>(`/api/admin/tickets/${id}`) ?? null)
  const [loading, setLoading] = useState(() => peekApi<TicketThreadData>(`/api/admin/tickets/${id}`) === undefined)
  const [loadError, setLoadError] = useState('')
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [reopenOpen, setReopenOpen] = useState(false)
  const [closeOpen, setCloseOpen] = useState(false)
  const toast = useToast()

  const load = useCallback(async () => {
    setLoading(peekApi<TicketThreadData>(`/api/admin/tickets/${id}`) === undefined)
    setLoadError('')
    try {
      await watchApi<TicketThreadData>(`/api/admin/tickets/${id}`, setThread)
    } catch (cause) {
      if (peekApi(`/api/admin/tickets/${id}`)) return toast.notifyError(errorMessage(cause, '刷新工单失败'))
      setThread(null)
      setLoadError(errorMessage(cause, '加载工单失败'))
    } finally {
      setLoading(false)
    }
  }, [id, toast])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const submitReply = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const body = reply.trim()
    if (busy) return
    if (!body) return setActionError('请填写回复正文')
    setBusy(true)
    setActionError('')
    try {
      const result = await api<{ ticket: Ticket, reply: TicketReply, reopened: boolean }>(`/api/admin/tickets/${id}/replies`, {
        method: 'POST',
        body: jsonBody({ body }),
      })
      setThread((current) => current ? { ticket: result.ticket, replies: [...current.replies, result.reply] } : current)
      setReply('')
      toast.notify(result.reopened ? '回复已发送，工单已重开' : '回复已发送')
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '回复失败'))
    } finally {
      setBusy(false)
    }
  }

  const closeTicket = async () => {
    if (busy) return
    setBusy(true)
    setActionError('')
    try {
      const result = await api<{ ticket: Ticket }>(`/api/admin/tickets/${id}/close`, { method: 'POST', body: '{}' })
      setThread((current) => current ? { ...current, ticket: result.ticket } : current)
      setCloseOpen(false)
      toast.notify('工单已关闭')
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '关闭工单失败'))
    } finally {
      setBusy(false)
    }
  }

  const reopenTicket = async () => {
    if (busy) return
    setBusy(true)
    setActionError('')
    try {
      const result = await api<{ ticket: Ticket }>(`/api/admin/tickets/${id}/reopen`, { method: 'POST', body: '{}' })
      setThread((current) => current ? { ...current, ticket: result.ticket } : current)
      setReopenOpen(false)
      toast.notify('工单已重开')
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '重开工单失败'))
    } finally {
      setBusy(false)
    }
  }

  const ticket = thread?.ticket ?? null
  const closed = ticket?.status === 'closed'
  const status = ticket ? ticketState(ticket) : null

  return (
    <DetailPage
      title={ticket?.title ?? '工单详情'}
      status={status && <StatusBadge tone={status.tone}>{status.label}</StatusBadge>}
      back={<Link to="/delivery/tickets">返回工单</Link>}
      actions={(
        <span className="tk-head-actions">
          {ticket ? (
            closed ? (
              <Button variant="secondary" type="button" disabled={busy} onClick={() => { setActionError(''); setReopenOpen(true) }}>重开工单</Button>
            ) : (
              <Button variant="secondary" type="button" disabled={busy} onClick={() => { setActionError(''); setCloseOpen(true) }}>关闭工单</Button>
            )
          ) : null}
        </span>
      )}
    >

      {loading && !thread ? <LoadingState label="正在加载工单" /> : null}
      {!loading && loadError ? <ErrorState message={loadError} onRetry={() => { load().catch(() => undefined) }} /> : null}


      {thread ? (
        <>
          <TicketThread ticket={thread.ticket} replies={thread.replies} viewerRole="admin" />
          <section className="data-section tk-composer" aria-label="回复工单">
            {closed ? <p className="tk-closed-hint">回复后自动重开</p> : null}
            <form className="tk-form sp-form-stack" onSubmit={submitReply}>
              <FormField label="回复用户" htmlFor="tk-admin-reply-body" wide>
                <Textarea
                  id="tk-admin-reply-body"
                  rows={4}
                  maxLength={5_000}
                  placeholder="输入处理结果或需要用户补充的信息"
                  aria-describedby="reply-error" aria-invalid={!!actionError} value={reply}
                  disabled={busy}
                  onChange={(event) => { setActionError(''); setReply(event.currentTarget.value) }}
                />
              </FormField>
              <div id="reply-error" style={{height: '2lh', overflow: 'auto'}} role={actionError ? 'alert' : undefined}>{actionError}</div>
              <div className="tk-form-actions form-actions">
                <button className="button primary" type="submit" disabled={busy}>{busy ? '发送中' : '发送回复'}</button>
              </div>
            </form>
          </section>
        </>
      ) : null}

      <Dialog open={reopenOpen} appearance="content" title="重开" size="m" busy={busy} onClose={() => { setReopenOpen(false); setActionError('') }}
        footer={cancel => <>
          <button className="button secondary" type="button" disabled={busy} onClick={cancel}>取消</button>
          <button className="button primary" type="button" disabled={busy} onClick={() => { void reopenTicket() }}>确认重开</button>
        </>}>
        <p>重开后用户可以继续回复</p>

      </Dialog>
      <ConfirmDialog
        open={closeOpen}
        appearance="content"
        title="关闭工单"
        description="关闭后用户不能再回复，管理员回复会自动重开"
        confirmLabel="关闭工单"
        danger
        busy={busy}
        onClose={() => setCloseOpen(false)}
        onConfirm={() => { closeTicket().catch(() => undefined) }}
      >

      </ConfirmDialog>
    </DetailPage>
  )
}
