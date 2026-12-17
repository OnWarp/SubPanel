import { describe, expect, it } from 'vitest'
import { redeemGenerateBody } from '../../../src/features/plans/model'

// Regression cover for "生成兑换码": the duration select is visible for every
// non-renew purpose, so the request must always carry durationMode. It used to
// be dropped as soon as a reissue receipt was filled in, which sent
// durationSeconds against the server-side default mode and made the server
// reject the request as invalid parameters.

const base = {
  planId: 'plan_1',
  quantity: 1,
  maxUses: 1,
  remark: null,
  durationMode: 'snapshot' as const,
}

describe('redeem code generate body', () => {
  it('sends the selected duration mode for a reissue-linked create code', () => {
    const body = redeemGenerateBody({
      ...base, purpose: 'create', durationMode: 'fixed', durationSeconds: 30 * 86400,
      originalRedemptionId: 'redemption_1',
    })
    expect(body).toMatchObject({
      purpose: 'create', durationMode: 'fixed', durationSeconds: 30 * 86400, originalRedemptionId: 'redemption_1',
    })
  })

  it('keeps the plan-default mode explicit instead of omitting the field', () => {
    const body = redeemGenerateBody({ ...base, purpose: 'create' })
    expect(body.durationMode).toBe('snapshot')
    expect(body).not.toHaveProperty('durationSeconds')
  })

  it('sends a permanent choice without a seconds field', () => {
    const body = redeemGenerateBody({ ...base, purpose: 'create', durationMode: 'permanent' })
    expect(body).toMatchObject({ durationMode: 'permanent' })
    expect(body).not.toHaveProperty('durationSeconds')
  })

  it('never sends duration fields for a renew code', () => {
    const body = redeemGenerateBody({ ...base, purpose: 'renew', renewMonths: 3, durationMode: 'fixed', durationSeconds: 100 })
    expect(body).toMatchObject({ purpose: 'renew', renewMonths: 3 })
    expect(body).not.toHaveProperty('durationMode')
    expect(body).not.toHaveProperty('durationSeconds')
  })

  it('sends only the traffic fields for a traffic code', () => {
    const body = redeemGenerateBody({
      ...base, purpose: 'traffic', trafficBytes: 1024, durationMode: 'fixed', durationSeconds: 3600,
    })
    expect(body).toMatchObject({ purpose: 'traffic', trafficBytes: 1024, durationMode: 'fixed' })
    // Only 'fixed' may carry seconds; traffic keeps the instance expiry.
    expect(body).not.toHaveProperty('durationSeconds')
    expect(body).not.toHaveProperty('renewMonths')
  })

  it('keeps the reissue link for a traffic code, which the server accepts', () => {
    const body = redeemGenerateBody({ ...base, purpose: 'traffic', trafficBytes: 1024, originalRedemptionId: 'redemption_1' })
    expect(body).toMatchObject({ originalRedemptionId: 'redemption_1' })
  })

  it('never pairs a non-fixed mode with a seconds field, which the server rejects', () => {
    // The server rejects durationSeconds unless durationMode is 'fixed', so a
    // mode that cannot carry seconds must not emit them even when the caller
    // passes a value (the form keeps a day input mounted).
    for (const mode of ['snapshot', 'permanent'] as const) {
      const body = redeemGenerateBody({ ...base, purpose: 'create', durationMode: mode, durationSeconds: 3600 })
      expect(body).not.toHaveProperty('durationSeconds')
    }
  })
})
