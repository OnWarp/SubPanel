import { describe, expect, it } from 'vitest'
import { subscriptionDisplayName } from '../../../worker/delivery/subscription-naming'

// 订阅名称规则：聚合订阅 = 品牌名.用户名，单个订阅 = 套餐名称.用户名。
describe('subscriptionDisplayName', () => {
  it('appends the login username to the brand or plan name', () => {
    expect(subscriptionDisplayName('SubPanel', 'alone')).toBe('SubPanel.alone')
    expect(subscriptionDisplayName('AI订阅', 'wuyang')).toBe('AI订阅.wuyang')
  })

  it('keeps the base name when the username is empty and strips header-unsafe characters', () => {
    expect(subscriptionDisplayName('AI订阅', '')).toBe('AI订阅')
    expect(subscriptionDisplayName('Bad"name', 'a"b')).toBe('Badname.ab')
    expect(subscriptionDisplayName('', '')).toBe('SubPanel')
  })
})
