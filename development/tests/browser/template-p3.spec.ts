import { expect, test } from '@playwright/test'

const admin = { id: 'usr_1', username: 'admin', role: 'admin', enabled: true }
const member = { id: 'usr_member', username: 'member', role: 'user', enabled: true }
const userPath = `/api/admin/users/${member.id}`
const plan = { id: 'plan', name: '专属套餐' }
const aggregate = { issued: false, copyable: true, subscriptionUrl: null, nodeCount: 0 }

test('套餐定义须显式分配才会成为用户套餐', async ({ page }) => {
  const assignments: unknown[] = []
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    switch (path) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user: admin } })
      case userPath: return route.fulfill({ json: { user: member } })
      case '/api/admin/plan-definitions': return route.fulfill({ json: { plans: [plan] } })
      case '/api/admin/distribution/grant':
        if (request.method() === 'POST') {
          assignments.push(request.postDataJSON())
          return route.fulfill({ json: { status: 'active' }, status: 201 })
        }
        throw new Error('Expected POST')
      case `${userPath}/plans`:
        return route.fulfill({ json: {
          aggregate,
          instances: assignments.length ? [{
            id: 'instance', plan_id: plan.id, name: plan.name, source: 'admin', status: 'active',
            plan_enabled: true, starts_at: Date.UTC(2026, 0, 1), expires_at: null, nodeCount: 0,
          }] : [],
        } })
      default: return route.fulfill({ json: {}, status: 404 })
    }
  })
  await page.goto(`/users/${member.id}`)
  await page.getByRole('navigation', { name: '用户详情', exact: true })
    .getByRole('link', { name: '套餐管理', exact: true }).click()
  await expect(page).toHaveURL(/\?tab=subscription$/)
  await expect(page.getByText('暂无套餐')).toBeVisible()
  await page.getByRole('button', { name: '分配套餐' }).click()
  const dialog = page.getByRole('dialog', { name: '分配套餐' })
  await expect(dialog).toHaveAttribute('data-size', 'l')
  await dialog.getByLabel('选择套餐').click()
  await dialog.getByRole('option', { name: plan.name, exact: true }).click()
  expect(assignments).toEqual([])
  await dialog.getByRole('button', { name: '分配套餐', exact: true }).click()
  await expect(dialog).toBeHidden()
  const row = page.getByRole('row').filter({ hasText: plan.name })
  await expect(row.getByRole('link', { name: plan.name })).toHaveAttribute('href', `/admin/plans/${plan.id}`)
  await expect(row.getByText('有效', { exact: true })).toBeVisible()
  expect(assignments).toEqual([{
    userId: member.id, planId: plan.id, durationMode: 'inherit', idempotencyKey: expect.any(String), remark: null,
  }])
})

test('retired conversion deep link falls back to the administrator dashboard', async ({ page }) => {
  await page.route('**/api/bootstrap', route => route.fulfill({ json: { initialized: true, user: admin } }))
  await page.route('**/api/admin/plan-definitions**', route => route.fulfill({ json: { plans: [] } }))
  await page.goto('/delivery/conversions')
  await expect(page).toHaveURL(/\/admin$/)
  await expect(page.getByRole('heading', { name: '运营概览', exact: true })).toBeVisible()
})
