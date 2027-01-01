export type ReleaseInfo = {
  version: string
  commit: string
  deployedAt: string | null
}

type ReleaseBindings = {
  APP_VERSION?: string
  APP_COMMIT?: string
  APP_DEPLOYED_AT?: string
}

function normalizeDeployedAt(value: string | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const canonical = value.includes('.') ? value : value.replace(/Z$/, '.000Z')
  return date.toISOString() === canonical ? value : null
}

export function normalizeRelease({
  APP_VERSION: version = '',
  APP_COMMIT: commit = '',
  APP_DEPLOYED_AT: deployedAt,
}: ReleaseBindings = {}): ReleaseInfo {
  return {
    version: /^\d{2}\.\d{2}\.\d{2}\.\d+$/.test(version) ? version : 'dev',
    commit: /^[\da-f]{8,64}$/i.test(commit) ? commit : 'dev',
    deployedAt: normalizeDeployedAt(deployedAt),
  }
}
