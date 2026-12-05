import type { PublicSiteConfig } from '../../shared/site-brand.js'
import { brandAssetPath } from './asset-contract.js'
import { SiteSettingsService } from './settings-service.js'
import { SiteUrlService } from './urls.js'

export class PublicSiteConfigService {
  private readonly db: D1Database

  constructor(db: D1Database) {
    this.db = db
  }

  async get(): Promise<PublicSiteConfig> {
    const settings = await new SiteSettingsService(this.db).get()
    return {
      siteName: settings.siteName,
      siteShortName: settings.siteShortName,
      siteDescription: settings.siteDescription,
      logoUrl: brandAssetPath(settings.logoAssetId),
      logoDarkUrl: brandAssetPath(settings.logoDarkAssetId),
      faviconUrl: brandAssetPath(settings.faviconAssetId),
      accentColor: settings.accentColor,
      supportUrl: settings.supportUrl,
      contactEmail: settings.contactEmail,
      footerText: settings.footerText,
      defaultLocale: settings.defaultLocale,
      indexingEnabled: settings.indexingEnabled,
      maintenanceEnabled: settings.maintenanceEnabled,
      maintenanceMessage: settings.maintenanceMessage,
    }
  }

  async mailBrand() {
    const { siteName, logoUrl } = await this.get()
    return { siteName, logoUrl: await new SiteUrlService(this.db).publicAssetUrl(logoUrl ?? '/logo.png') }
  }
}
