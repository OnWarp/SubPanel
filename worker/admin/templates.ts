import { PublicSiteConfigService } from '../site/public-config-service.js'

export const templateDefaults = {
 verification: { subject: '{{site_name}} 验证码 / Verification code', body: '{{username}}，你的 {{site_name}} 验证码是 {{code}}\n用途：{{purpose}}\n验证码 10 分钟内有效，请勿告诉任何人' },
 expiry_reminder: { subject: '{{site_name}} 订阅即将到期', body: '{{username}}，你的 {{plan}} 订阅将于 {{expires_at}} 到期。' },
 broadcast: { subject: '{{subject}}', body: '{{body}}' },
}
export type TemplateKey = keyof typeof templateDefaults
export function interpolate(text: string, variables: Record<string, string>): string {
 return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key: string) => variables[key] ?? match)
}
export function textHtml(text: string): string {
 return '<p>' + escapeHtml(text).replaceAll('\n','<br>') + '</p>'
}
export async function templateContent(db: D1Database, key: TemplateKey, variables: Record<string,string>, fallback = templateDefaults[key]) {
 let row: {subject:string;body:string}|null = null
 try { row = await db.prepare('SELECT subject,body FROM mail_templates WHERE key=?').bind(key).first<{subject:string;body:string}>() } catch (error) {
  if (!(error instanceof Error) || !/no such table.*mail_templates/i.test(error.message)) throw error
 }
 const brand = await new PublicSiteConfigService(db).mailBrand()
 const fields = { ...variables, site_name: brand.siteName, logo_url: brand.logoUrl ?? '' }
 const subject = interpolate((row ?? fallback).subject, fields).replace(/[\r\n]+/g,' ')
 const text = interpolate((row ?? fallback).body, fields)
 return { subject, text, html: brandedMailHtml(brand, text) }
}

export function brandedMailHtml(brand: { siteName: string; logoUrl: string | null }, text: string): string {
  const logo = brand.logoUrl
    ? '<img width="48" height="48" alt="" src="' + escapeHtml(brand.logoUrl) + '">'
    : ''
  return '<header>' + logo + '<strong>' + escapeHtml(brand.siteName) + '</strong></header>' + textHtml(text)
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}
