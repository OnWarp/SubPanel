import { seedRegisterVerification } from './verification-fixture'
import { expect, test } from '@playwright/test'

for (const width of [390, 1440]) {
  test(`measures signed-in home loading at ${width}px`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 844 })
    const headers = { origin: baseURL! }
    const admin = { username: 'admin', password: 'correct horse battery staple' }
    if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
      expect((await page.request.post('/api/setup', {
        headers, data: { ...admin, setupSecret: process.env.BOOTSTRAP_SECRET },
      })).status()).toBe(201)
    }
    expect((await page.request.post('/api/login', { headers, data: admin })).ok()).toBe(true)
    expect((await page.request.put('/api/admin/system/registration', { headers, data: { mode: 'invite' } })).ok()).toBe(true)
    const response = await page.request.post('/api/admin/invitations', { headers, data: { type: 'batch', count: 1 } })
    expect(response.status()).toBe(201)
    const { invitations: [invite] } = await response.json()
    const email = `timing-${width}@example.com`
    const code = await seedRegisterVerification(email)
    expect((await page.request.post('/api/register', { headers, data: {
      username: `timing-${width}`, password: admin.password,
      email, code, inviteCode: invite.code,
    } })).status()).toBe(201)

    await page.addInitScript(() => {
      performance.setResourceTimingBufferSize(1000)
      const marks = new Set<string>()
      const mark = (name: string) => {
        if (marks.has(name)) return
        marks.add(name)
        performance.mark(name)
      }
      new MutationObserver(() => {
        if (document.querySelector('.loading-screen')) mark('spinner-start')
        else if (marks.has('spinner-start')) mark('spinner-end')
        if (document.querySelector('.upd-home h1')) mark('home')
        if (document.querySelector('.upd-home a[href="/subscriptions"]')) mark('action')
        if (document.querySelector('.identity-stats')) mark('summary')
      }).observe(document, { childList: true, subtree: true })
    })

    for (const load of ['cold', 'reload']) {
      const paths = ['/api/bootstrap', '/api/me/overview', '/api/me/subscriptions', '/api/me/home-shortcuts', '/api/notices', '/api/user/navigation']
      const requests = paths.map(path => page.waitForResponse(res => new URL(res.url()).pathname === path && res.ok()))
      if (load === 'cold') await page.goto('/')
      else await page.reload()
      // 移动端首页顶栏显示品牌而非标题，「打开订阅」只在桌面端渲染。
      if (width < 768) await expect(page.locator('.site-mobile-brand')).toBeVisible()
      else {
        await expect(page.getByRole('heading', { name: '首页', exact: true })).toBeVisible()
        await page.getByRole('link', { name: '打开订阅' }).click({ trial: true })
      }
      await expect(page.locator('.identity-stats')).toBeVisible()
      await Promise.all((await Promise.all(requests)).map(response => response.finished()))
      const timing = await page.evaluate(() => {
        const round = Math.round
        const entries = performance.getEntries() as PerformanceResourceTiming[]
        return {
          marks: Object.fromEntries(entries.filter(e => ['mark', 'paint'].includes(e.entryType)).map(e => [e.name, round(e.startTime)])),
          requests: entries.filter(e => e.entryType === 'navigation' || e.name.includes('/api/')).map(e => [
            new URL(e.name).pathname, round(e.startTime), round(e.responseStart - e.startTime), round(e.responseEnd - e.startTime),
          ]),
          scripts: entries.filter(e => e.initiatorType === 'script').reduce((result, e) => {
            result.count++
            if (e.transferSize === 0) result.cached++
            return result
          }, { count: 0, cached: 0 }),
        }
      })
      console.log(JSON.stringify({ width, load, ...timing }))
      if (load === 'reload') {
        // The summary must render from the previous load's cache instead of
        // waiting for the fresh overview response. Only completed responses
        // count: an effect aborted by StrictMode double-mounting can leave
        // an entry whose response never started.
        const overviewEnds = timing.requests
          .filter((entry) => entry[0] === '/api/me/overview' && Number(entry[2]) > 0 && Number(entry[3]) > 0)
          .map((entry) => Number(entry[1]) + Number(entry[3]))
        expect(overviewEnds.length).toBeGreaterThan(0)
        expect(timing.marks['summary']).toBeLessThan(Math.min(...overviewEnds))
      }
    }
  })
}
