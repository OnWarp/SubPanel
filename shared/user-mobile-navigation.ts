export const fixedUserMobileDestination = 'me'
export const configurableUserMobileDestinations = [
  'home', 'subscriptions', 'nodes', 'notices', 'tickets', 'knowledge', 'downloads',
] as const
export const userMobileDestinationIds = [...configurableUserMobileDestinations, fixedUserMobileDestination] as const
export type UserMobileDestinationId = typeof userMobileDestinationIds[number]

export const minUserMobileItems = 2
export const maxUserMobileItems = 5
export const defaultUserMobileNavigation = ['home', 'subscriptions', 'nodes', fixedUserMobileDestination] as const

function isDestinationId(value: unknown): value is UserMobileDestinationId {
  return userMobileDestinationIds.some(id => id === value)
}

export function readUserMobileNavigation(value: unknown): UserMobileDestinationId[] {
  if (!Array.isArray(value)) return [...defaultUserMobileNavigation]
  const configurable = value.filter(item => isDestinationId(item) && item !== fixedUserMobileDestination)
  const unique = [...new Set(configurable)].slice(0, maxUserMobileItems - 1)
  return [...unique, fixedUserMobileDestination]
}

export function isValidUserMobileNavigation(value: unknown): value is readonly UserMobileDestinationId[] {
  return Array.isArray(value)
    && value.length >= minUserMobileItems
    && value.length <= maxUserMobileItems
    && value[value.length - 1] === fixedUserMobileDestination
    && Array.from(value).every(isDestinationId)
    && new Set(value).size === value.length
}
