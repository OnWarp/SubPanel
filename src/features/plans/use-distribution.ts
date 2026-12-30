import { normalizeDistribution } from './distribution-model'
import { usePlanResource } from './use-plan-overview'

export function useDistribution() {
  const { state, reload } = usePlanResource<unknown>('/api/me/distribution', '加载地区失败')
  const products = normalizeDistribution(state.kind === 'ready' ? state.data : null)
  return { products: new Map(products.map(product => [product.instanceId, product])), reload }
}
