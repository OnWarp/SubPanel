import type { NotificationEventDefinition } from './registry.js'
import { getNotificationEvent } from './registry.js'

// Template engine (P1). One main template per event (channel '*'), optional
// per-channel overrides and per-locale versions. Resolution order for a
// (event, channel, locale) lookup: channel override in the target locale,
// main template in the target locale, channel override in the default locale,
// main template in the default locale — merged field by field. Delivery tasks
// pin the template id + version at creation time.

export const DEFAULT_LOCALE = 'zh-CN'
export const MAIN_CHANNEL = '*'
const SUBJECT_MAX = 200
const BODY_MAX = 8000
const VARIABLE_PATTERN = /\{\{\s*([A-Za-z_]\w*)\s*\}\}/gu
const LINK_PATTERN = /\[[^\]]*\]\(\s*([^)\s]+)\s*\)/gu
const URL_PATTERN = /\bhttps?:\/\/[^\s<>()]+/giu

export interface TemplateDraft {
  channelId?: string
  locale?: string
  subject?: string | null
  body: string
}

export interface TemplateRow {
  id: string
  event_id: string
  channel_id: string
  locale: string
  version: number
  subject: string | null
  body: string
  variables: string
  updated_by: string | null
  updated_at: string
}

export function parseVariables(body: string): string[] {
  return [...new Set([...body.matchAll(VARIABLE_PATTERN)].map(match => match[1]))]
}

function extractUrls(body: string): string[] {
  const urls = [...body.matchAll(LINK_PATTERN)].map(match => match[1])
  for (const match of body.matchAll(URL_PATTERN)) urls.push(match[0])
  return [...new Set(urls)]
}

/** Validate a draft before saving. Unknown variables, unsafe URLs, broken
 *  placeholders and over-length fields are all rejected. */
export function validateTemplateDraft(event: NotificationEventDefinition, draft: TemplateDraft): string[] {
  const errors: string[] = []
  const body = draft.body ?? ''
  if (!body.trim()) errors.push('body is empty')
  if (body.length > BODY_MAX) errors.push(`body exceeds ${BODY_MAX} characters`)
  const subject = draft.subject ?? null
  if (subject !== null && subject.length > SUBJECT_MAX) errors.push(`subject exceeds ${SUBJECT_MAX} characters`)
  const allowed = new Set(event.variables)
  for (const variable of parseVariables(body)) {
    if (!allowed.has(variable)) errors.push(`unknown variable {{${variable}}}`)
  }
  if (subject) {
    for (const variable of parseVariables(subject)) {
      if (!allowed.has(variable)) errors.push(`unknown variable {{${variable}}} in subject`)
    }
  }
  // Any leftover '{{' / '}}' after removing well-formed known placeholders
  // means a broken placeholder.
  const stripped = body.replace(VARIABLE_PATTERN, '')
  if (stripped.includes('{{') || stripped.includes('}}')) errors.push('malformed placeholder')
  for (const url of extractUrls(body)) {
    if (!/^https:\/\//iu.test(url)) errors.push(`unsafe link ${url}`)
  }
  if (subject) {
    for (const url of extractUrls(subject)) {
      if (!/^https:\/\//iu.test(url)) errors.push(`unsafe link ${url} in subject`)
    }
  }
  return errors
}

function rowToTemplate(row: TemplateRow) {
  return {
    templateId: row.id,
    version: row.version,
    subject: row.subject,
    body: row.body,
  }
}

export type ResolvedTemplateView = {
  templateId: string
  version: number
  subject: string | null
  body: string
}

/** Field-level inheritance across the resolution chain. */
export async function resolveTemplate(
  db: D1Database,
  eventId: string,
  channelId: string,
  locale: string,
): Promise<ResolvedTemplateView | null> {
  const candidates = [
    [channelId, locale],
    [MAIN_CHANNEL, locale],
    [channelId, DEFAULT_LOCALE],
    [MAIN_CHANNEL, DEFAULT_LOCALE],
  ]
  const seen = new Set<string>()
  let subject: string | null = null
  let body: string | null = null
  let templateId: string | null = null
  let version = 0
  for (const [channel, lang] of candidates) {
    const key = `${channel}${lang}`
    if (seen.has(key)) continue
    seen.add(key)
    const row = await db.prepare(`SELECT id, version, subject, body FROM notification_templates
      WHERE event_id=? AND channel_id=? AND locale=? ORDER BY version DESC LIMIT 1`)
      .bind(eventId, channel, lang).first<TemplateRow>()
    if (!row) continue
    if (subject === null && row.subject !== null) subject = row.subject
    if (body === null) {
      body = row.body
      templateId = row.id
      version = row.version
    }
  }
  if (body === null || templateId === null) return null
  return { templateId, version, subject, body }
}

/** Fetch one pinned template version (delivery tasks render from this). */
export async function getTemplateVersion(db: D1Database, templateId: string, version: number) {
  const row = await db.prepare(`SELECT id, version, subject, body FROM notification_templates
    WHERE id=? AND version=?`).bind(templateId, version).first<TemplateRow>()
  return row ? rowToTemplate(row) : null
}

export async function listTemplates(db: D1Database, eventId: string): Promise<TemplateRow[]> {
  const { results } = await db.prepare(`SELECT * FROM notification_templates
    WHERE event_id=? ORDER BY channel_id, locale, version DESC`).bind(eventId).all<TemplateRow>()
  return results
}

export async function saveTemplateVersion(
  db: D1Database,
  event: NotificationEventDefinition,
  draft: TemplateDraft,
  updatedBy: string | null,
  now = new Date().toISOString(),
): Promise<TemplateRow> {
  const channelId = draft.channelId ?? MAIN_CHANNEL
  const locale = draft.locale ?? DEFAULT_LOCALE
  const errors = validateTemplateDraft(event, draft)
  if (errors.length) throw new TemplateValidationError(errors)
  const current = await db.prepare(`SELECT MAX(version) AS v FROM notification_templates
    WHERE event_id=? AND channel_id=? AND locale=?`)
    .bind(event.id, channelId, locale).first<{ v: number | null }>()
  const version = (current?.v ?? 0) + 1
  const id = crypto.randomUUID()
  const variables = parseVariables(`${draft.subject ?? ''}\n${draft.body}`)
  await db.prepare(`INSERT INTO notification_templates
    (id, event_id, channel_id, locale, version, subject, body, variables, updated_by, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, event.id, channelId, locale, version, draft.subject ?? null, draft.body,
      JSON.stringify(variables), updatedBy, now).run()
  return (await db.prepare('SELECT * FROM notification_templates WHERE id=?').bind(id).first<TemplateRow>())!
}

export async function resetTemplate(
  db: D1Database,
  event: NotificationEventDefinition,
  channelId: string,
  locale: string,
  updatedBy: string | null,
  now = new Date().toISOString(),
): Promise<TemplateRow> {
  // Reset = new version whose content is the seeded version 1 of that slot.
  const seed = await db.prepare(`SELECT subject, body FROM notification_templates
    WHERE event_id=? AND channel_id=? AND locale=? AND version=1`)
    .bind(event.id, channelId, locale).first<{ subject: string | null; body: string }>()
  if (!seed) throw new TemplateValidationError(['no seeded version to reset to'])
  return saveTemplateVersion(db, event, { channelId, locale, subject: seed.subject, body: seed.body }, updatedBy, now)
}

export class TemplateValidationError extends Error {
  readonly errors: readonly string[]
  constructor(errors: readonly string[]) {
    super(`TEMPLATE_INVALID: ${errors.join('; ')}`)
    this.errors = errors
  }
}

function formatTemporal(name: string, value: unknown): string {
  if (name === 'time' || name === 'expiresAt') {
    const date = typeof value === 'number' ? new Date(value) : new Date(String(value))
    if (!Number.isNaN(date.getTime())) {
      return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC' }).format(date)
    }
  }
  return value === null || value === undefined ? '' : String(value)
}

/** Interpolate `{{variables}}`; unknown or missing values render as empty. */
export function interpolate(text: string, values: Record<string, unknown>): string {
  return text.replace(VARIABLE_PATTERN, (_, name: string) => formatTemporal(name, values[name]))
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

/** Restricted Markdown: a small safe subset (bold, italic, inline code,
 *  links, line breaks). HTML is escaped first; no script or arbitrary markup
 *  can survive. Links are restricted to https URLs. */
export function renderRestrictedMarkdown(text: string): string {
  const escaped = escapeHtml(text)
  let html = escaped
    .replace(/\*\*([^*]+)\*\*/gu, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/gu, '<em>$1</em>')
    .replace(/`([^`\n]+)`/gu, '<code>$1</code>')
    .replace(LINK_PATTERN, (match, url: string) =>
      /^https:\/\//iu.test(url) ? `<a href="${url}" rel="noopener noreferrer nofollow">${match.slice(1, match.indexOf(']'))}</a>` : match)
  html = html.replace(/\n/gu, '<br>')
  return html
}

export function renderTemplateText(subject: string | null, body: string, values: Record<string, unknown>) {
  return {
    subject: subject ? interpolate(subject, values) : null,
    text: interpolate(body, values),
    html: renderRestrictedMarkdown(interpolate(body, values)),
  }
}

export { getNotificationEvent }
