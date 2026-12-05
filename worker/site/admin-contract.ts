import { z } from 'zod'
import { auditStatement } from '../admin/audit.js'
import { SiteSettingsService, type SiteSettings, type SiteSettingsPatch } from './settings-service.js'

export const maintenanceFields = {
  maintenanceEnabled: z.boolean(),
  maintenanceMessage: z.string().optional(),
  version: z.number().int().nonnegative(),
}

export const maintenanceWebSchema = z.strictObject({
  ...maintenanceFields,
  confirmMaintenance: z.literal(true).optional(),
})

function auditView(settings: SiteSettings) {
  return {
    siteName: settings.siteName,
    logoAssetId: settings.logoAssetId,
    logoDarkAssetId: settings.logoDarkAssetId,
    faviconAssetId: settings.faviconAssetId,
    accentColor: settings.accentColor,
    supportUrl: settings.supportUrl,
    contactEmail: settings.contactEmail,
    footerText: settings.footerText,
    defaultLocale: settings.defaultLocale,
    indexingEnabled: settings.indexingEnabled,
    maintenanceEnabled: settings.maintenanceEnabled,
    maintenanceMessage: settings.maintenanceMessage,
    siteShortName: settings.siteShortName,
    siteDescription: settings.siteDescription,
    primaryDomainId: settings.primaryDomainId,
    subscriptionDomainId: settings.subscriptionDomainId,
    basePath: settings.basePath,
    protocol: settings.protocol,
    trustedProxies: settings.trustedProxies,
    version: settings.version,
  }
}

export async function updateSiteSettings(
  db: D1Database, actor: string, patch: SiteSettingsPatch,
  precondition: Parameters<SiteSettingsService['update']>[2],
  auditDetail: Record<string, unknown> = {},
  guard: D1PreparedStatement[] = [],
) {
  const { settings } = await new SiteSettingsService(db).update(actor, patch, precondition, guard, (previous, next) =>
    auditStatement(db, actor, 'site.settings.update', 'site_settings', 'default', {
      before: auditView(previous), after: auditView(next), ...auditDetail,
    }))
  return settings
}
