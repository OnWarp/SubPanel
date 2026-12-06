// 本地实测截图：订阅页与节点页的新订阅名称展示。
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'

const base = 'http://127.0.0.1:4199'
const out = 'screenshots/subscription-naming'
mkdirSync(out, { recursive: true })

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH ?? '/data/home/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })

// 登录用户 wuyang
await page.goto(`${base}/login`)
await page.getByLabel('用户名', { exact: true }).fill('wuyang')
await page.getByLabel('密码', { exact: true }).fill('wuyang user password 123456')
await page.getByRole('button', { name: '登录' }).click()
await page.waitForURL(`${base}/home`)

// 订阅页：聚合订阅展示名 + 套餐订阅展示名
await page.goto(`${base}/subscriptions`)
await page.getByRole('heading', { name: '我的订阅' }).waitFor()
await page.getByText('SubPanel.wuyang').waitFor()
await page.getByText('AI订阅.wuyang').waitFor()
await page.screenshot({ path: `${out}/subscriptions.png`, fullPage: true })

// 节点页按订阅视图：订阅分组名
await page.goto(`${base}/nodes?view=subscriptions`)
await page.getByRole('region', { name: '按订阅查看节点' }).waitFor()
await page.getByRole('button', { name: /AI订阅\.wuyang · 1 个节点/ }).waitFor()
await page.screenshot({ path: `${out}/nodes-subscriptions.png`, fullPage: true })

await browser.close()
console.log('SHOTS_OK')
