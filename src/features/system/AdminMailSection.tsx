import { useToast } from '../../ui/Toast'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { Dialog } from '../../ui/Dialog'
import { Input, Textarea } from '../../ui/Controls'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, jsonBody, peekApi, readData } from '../../app/api'
import { FormField } from '../../ui/FormField'
import { Section } from '../../ui/Section'
import { ErrorState } from '../../ui/ErrorState'
import { SectionAnchor } from '../../ui/SectionAnchor'

const templateLabels: Record<string, string> = { verification: '验证码', expiry_reminder: '套餐到期提醒' }

type Template = { key: string; subject: string; body: string }

export function AdminMailSection() {
 const toast = useToast()
 const [templates, setTemplates] = useState(() => peekApi<{ templates: Template[] }>('/api/admin/mail-templates')?.templates ?? [])
 const [ready, setReady] = useState(() => peekApi('/api/admin/mail-templates') !== undefined)
 const editTrigger = useRef<HTMLButtonElement>(null)
 const [draft, setDraft] = useState<Template | null>(null)
 const [resetting, setResetting] = useState(false)
 const [error, setError] = useState(''), [busy, setBusy] = useState(false)
 const load = useCallback(async () => {
  const before = peekApi<{ templates: Template[] }>('/api/admin/mail-templates')?.templates
  try {
   await readData((read) => read<{ templates: Template[] }>('/api/admin/mail-templates'), (templateData) => {
    setTemplates((current) => !before || current === before ? templateData.templates : current)
    setReady(true)
   })
  } catch (cause) {
   if (before) return toast.notifyError('刷新邮件模板失败')
   setError(cause instanceof Error ? cause.message : '加载失败')
  }
 }, [toast])
 useEffect(()=>{void load()},[load])
 async function run(action: () => Promise<unknown>, onSuccess?: () => void) {
   if (busy) return
   setBusy(true)
   try {
     await action()
     toast.notify('模板已更新')
     await load()
     onSuccess?.()
   } catch (cause) {
     toast.notifyError(cause instanceof Error ? cause.message : '操作失败')
   } finally {
     setBusy(false)
   }
 }
 return <>
 <SectionAnchor query="mailTab=templates">
 <Section title="邮件模板">
 {error && !draft?<ErrorState message={error} onRetry={()=>void load()}/>:null}
 {!ready && !error ? <p role="status">正在加载邮件模板</p> : null}
 {ready ? <>

 <ul className="form-stack sys-mail-templates">
   {templates.filter(template => templateLabels[template.key]).map(template => <li key={template.key}>
     <button className="button secondary" type="button" disabled={busy} onClick={(event) => { editTrigger.current = event.currentTarget; setError(''); setDraft(template) }}>
       编辑{templateLabels[template.key]}
     </button>
   </li>)}
 </ul>
 <Dialog open={draft !== null && !resetting} title={draft ? `编辑邮件模板 · ${templateLabels[draft.key]}` : '编辑邮件模板'}
   size="xl" appearance="content" busy={busy} returnFocusRef={editTrigger} dirty={draft !== null && !templates.some(template => template.key === draft.key && template.subject === draft.subject && template.body === draft.body)}
   onClose={() => { setDraft(null); setError('') }}
   footer={(cancel) => <>
     <button type="button" className="button secondary" disabled={busy} onClick={cancel}>取消</button>
     <button type="submit" className="button primary" form="mail-template-editor" disabled={busy}>保存模板</button>
   </>}>
   {draft && <form id="mail-template-editor" className="form-stack" onSubmit={event => {
     event.preventDefault()
     void run(() => api(`/api/admin/mail-templates/${draft.key}`, {
       method: 'PUT', body: jsonBody({ subject: draft.subject, body: draft.body }),
     }), () => setDraft(null))
   }}>
     <FormField label="标题" htmlFor="mail-template-subject">
       <Input id="mail-template-subject" required maxLength={500} value={draft.subject} disabled={busy}
         onChange={event => setDraft({ ...draft, subject: event.currentTarget.value })} />
     </FormField>
     <FormField label="正文" htmlFor="mail-template-body"
       hintTip={`文本变量 {{site_name}}, {{logo_url}}, {{username}}, ${draft.key === 'verification' ? '{{code}}, {{purpose}}' : draft.key === 'expiry_reminder' ? '{{plan}}, {{expires_at}}' : '{{subject}}, {{body}}'}`}>
       <Textarea id="mail-template-body" rows={10} required value={draft.body} disabled={busy}
         onChange={event => setDraft({ ...draft, body: event.currentTarget.value })} />
     </FormField>

     <div className="content-danger-zone">
       <button type="button" className="button secondary" disabled={busy} onClick={() => { setError(''); setResetting(true) }}>恢复默认</button>
     </div>
   </form>}
 </Dialog>
 <ConfirmDialog open={resetting} title="恢复默认模板" description="自定义模板及当前编辑将被清除"
   confirmLabel="恢复默认" danger busy={busy} appearance="content" returnFocusRef={editTrigger} onClose={() => { setResetting(false); setError('') }}
   onConfirm={() => {
     if (draft) void run(() => api(`/api/admin/mail-templates/${draft.key}`, { method: 'DELETE' }), () => {
       setResetting(false)
       setDraft(null)
     })
   }}>

 </ConfirmDialog>
 </> : null}
 </Section>
 </SectionAnchor>
 </>
}
