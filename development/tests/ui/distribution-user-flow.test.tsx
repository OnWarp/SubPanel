import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  formatGb, isSupplyProduct, normalizeDistribution, productStatusLabel, regionLabel, usagePercent,
} from '../../../src/features/plans/distribution-model'
import { RegionField } from '../../../src/features/plans/DistributionActions'

describe('distribution product model', () => {
  it('keeps static plans free of invented traffic, device and region data', () => {
    const [product] = normalizeDistribution([{
      instanceId: 'static-1', planName: 'AI订阅', region: null, trafficGb: null,
      usedGb: null, deviceLimit: null, expiresAt: null, status: 'active',
    }])
    expect(isSupplyProduct(product)).toBe(false)
    expect(usagePercent(product)).toBeNull()
    expect(formatGb(product.trafficGb)).toBe('—')
    expect(regionLabel(product.region)).toBe('—')
  })

  it('clamps usage and labels supply status in human words', () => {
    expect(usagePercent({ trafficGb: 100, usedGb: 85 })).toBe(85)
    expect(usagePercent({ trafficGb: 100, usedGb: 140 })).toBe(100)
    expect(usagePercent({ trafficGb: null, usedGb: 1 })).toBeNull()
    expect(productStatusLabel('provisioning')).toBe('开通中')
    expect(productStatusLabel('failed')).toBe('开通失败')
    expect(regionLabel('sg')).toBe('新加坡')
    expect(formatGb(0.5)).toBe('512 MB')
    expect(formatGb(12.25)).toBe('12.3 GB')
  })

  it('drops malformed payloads instead of breaking the plans page', () => {
    expect(normalizeDistribution(null)).toEqual([])
    expect(normalizeDistribution([{ instanceId: 1 }, 'x'])).toEqual([])
    const [product] = normalizeDistribution([{
      instanceId: 'a', planName: '套餐', status: 'active', region: 3,
      trafficGb: '100', regions: ['jp', 2], message: 5,
    }])
    expect(product).toMatchObject({ region: null, trafficGb: null, regions: ['jp'], message: undefined })
    expect(isSupplyProduct(product)).toBe(true)
  })

  it('keeps unsynced usage out of the progress bar and shows real zero usage', () => {
    expect(usagePercent({ trafficGb: 100, usedGb: null })).toBeNull()
    expect(usagePercent({ trafficGb: 100, usedGb: 0 })).toBe(0)
  })

  it('offers nearest-auto plus named regions in the shared picker', () => {
    const html = renderToStaticMarkup(createElement(RegionField, {
      id: 'region', regions: ['jp', 'sg'], value: '', onChange: () => undefined,
    }))
    expect(html).toContain('就近自动')
    // The shared select renders options only while open; the chosen value
    // still shows its human region name in the closed trigger.
    const chosen = renderToStaticMarkup(createElement(RegionField, {
      id: 'region', regions: ['jp', 'sg'], value: 'sg', onChange: () => undefined,
    }))
    expect(chosen).toContain('新加坡')
    const target = renderToStaticMarkup(createElement(RegionField, {
      id: 'region', regions: ['sg'], value: '', onChange: () => undefined, allowAuto: false, label: '目标地区',
    }))
    expect(target).toContain('选择地区')
    expect(target).not.toContain('就近自动')
  })
})
