import { DEFAULT_SITE_BRAND } from '../../shared/site-brand.js'
import { PublicSiteConfigService } from '../site/public-config-service.js'

// 订阅名称规则：聚合订阅 = 品牌名.用户名（如 SubPanel.alone），
// 单个订阅 = 套餐名称.用户名（如 AI订阅.wuyang）。
// 品牌名取站点设置 siteName（默认 SubPanel），用户名取登录用户名。
// 规则在源头生效，对已有订阅同样适用；订阅 token 本身不变。
const cleanNamePart = (value: string) => value.replace(/[\p{Cc}"]/gu, '').trim()

export function subscriptionDisplayName(baseName: string, username: string): string {
  const base = cleanNamePart(baseName)
  const user = cleanNamePart(username)
  if (base && user) return `${base}.${user}`
  return base || user || DEFAULT_SITE_BRAND.siteName
}

// 聚合订阅的品牌名：站点 siteName，缺省 SubPanel。
export async function readSiteName(db: D1Database): Promise<string> {
  const { siteName } = await new PublicSiteConfigService(db).get()
  return cleanNamePart(siteName) || DEFAULT_SITE_BRAND.siteName
}

// 下发文件名：单个订阅取套餐名称，聚合订阅取品牌名，都带 .用户名。
export async function subscriptionDownloadName(db: D1Database, username: string, planName: string | null): Promise<string> {
  return subscriptionDisplayName(planName ?? await readSiteName(db), username)
}
