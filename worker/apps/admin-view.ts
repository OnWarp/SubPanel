import { platformRank, type App, type Platform } from './schema.js'

export function sortedPlatforms(platforms: Platform[]): Platform[] {
  return [...platforms].sort((left, right) => left.sortOrder - right.sortOrder
    || platformRank(left.platform) - platformRank(right.platform)
    || left.id.localeCompare(right.id))
}

export function toAdminApp(app: App, platforms: Platform[]) {
  return {
    id: app.id,
    name: app.name,
    description: app.description,
    enabled: app.enabled,
    sortOrder: app.sortOrder,
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
    platforms: sortedPlatforms(platforms.filter((item) => item.appId === app.id)).map((platform) => ({
      id: platform.id,
      platform: platform.platform,
      downloadUrl: platform.downloadUrl,
      documentationUrl: platform.documentationUrl ?? null,
      sortOrder: platform.sortOrder,
      createdAt: platform.createdAt,
      updatedAt: platform.updatedAt,
    })),
  }
}

