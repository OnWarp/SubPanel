import { api } from '../../app/api'
import type {
  CatalogNetworkOption, CatalogProtocolsResponse, CatalogResponse, CatalogSpeedOptionsResponse, CatalogCountryRegionsResponse, TrafficPlanCatalog,
} from '../../../worker/providers/mitce/types'
import { useSupply } from './supply'

export const accountEndpoint = '/api/admin/provider-accounts'
export const accountPath = (id: string) => accountEndpoint + '/' + encodeURIComponent(id)
export const dollars = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })
export const amount = (microUsd: number) => dollars.format(microUsd / 1_000_000)
export const optionLabel = (option: CatalogNetworkOption, unit: string) =>
  [`${option.value} ${unit}`, option.traffic_surcharge == null ? '' : `+${amount(option.traffic_surcharge)}/GB`].filter(Boolean).join(' · ')

export function planPrices(plan: TrafficPlanCatalog['plans'][number]) {
  return [
    plan.monthlyPrice == null ? '' : amount(plan.monthlyPrice) + '/月',
    plan.quarterlyPrice == null ? '' : amount(plan.quarterlyPrice) + '/季',
    plan.annualPrice == null ? '' : amount(plan.annualPrice) + '/年',
  ].filter(Boolean).join(' · ')
}

export function useRegionOptions(path: string, regions: string[], version = 0) {
  const query = new URLSearchParams(regions.map(id => ['regionId', id])).toString()
  const url = path && query ? path + '/catalog/' : ''
  const protocols = useSupply<CatalogProtocolsResponse>(url && url + 'protocols?' + query, version)
  const speed = useSupply<CatalogSpeedOptionsResponse>(url && url + 'speed-options?' + query, version)
  return { protocols, speed }
}

export function commonSpeeds(data: CatalogSpeedOptionsResponse | undefined, ids: string[]) {
  const options = data?.regions?.find(region => region.id === ids[0])?.speedOptions ?? []
  return options.filter(option => option.enabled && ids.every(id => data?.regions?.find(region => region.id === id)
    ?.speedOptions?.some(item => item.enabled && item.id === option.id)))
}

export type CatalogRegion = CatalogCountryRegionsResponse['regions'][number] & { country: string }
export type { CatalogResponse }

export async function readCatalogRegions(path: string, signal: AbortSignal): Promise<CatalogRegion[]> {
  const { countries } = await api<CatalogResponse>(path + '/catalog', { signal })
  const byCountry = await Promise.all(countries.map(async country => {
    const { regions } = await api<CatalogCountryRegionsResponse>(
      path + '/catalog/countries/' + encodeURIComponent(country.code), { signal },
    )
    return regions.map(region => ({ ...region, country: country.name }))
  }))
  return byCountry.flat()
}
