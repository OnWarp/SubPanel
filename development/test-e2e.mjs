import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'

const root = process.cwd()
const env = {
  ...process.env,
  BOOTSTRAP_SECRET: process.env.BOOTSTRAP_SECRET || randomBytes(32).toString('base64url'),
  DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY || randomBytes(32).toString('base64url'),
  SESSION_KEY: process.env.SESSION_KEY || randomBytes(32).toString('base64url'),
  CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true',
  SUBPANEL_EXTERNAL_SERVER: '1',
  XDG_CONFIG_HOME: join(root, '.wrangler', 'xdg'),
}
const requested = process.argv.slice(2)
const suites = requested.length ? [requested] : readdirSync(join(root, 'development', 'tests', 'browser'))
  .filter((name) => name.endsWith('.spec.ts'))
  .sort()
  .map((name) => [name])

async function runLocalD1(action, args) {
  const wrangler = spawn(
    process.execPath,
    [join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'd1', ...args],
    { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit'] },
  )
  const [code, signal] = await once(wrangler, 'exit')
  if (code !== 0) throw new Error(`Local D1 ${action} failed (${code ?? signal})`)
}

async function runSuite(files) {
  rmSync(join(root, '.wrangler', 'state'), { recursive: true, force: true })
  await runLocalD1('migration', ['migrations', 'apply', 'subpanel-d1', '--local'])

  // Plans and activity read D1 directly. Keep browser fixture writes in D1 too.
  const readyFlags = [
    'accounts_d1_ready', 'catalog_d1_ready', 'apps_d1_ready', 'delivery_d1_ready', 'shares_d1_ready',
    'unified_subscription_ready', 'unified_subscription_public_ready',
  ]
  const values = readyFlags.map(key => `('${key}','true','1970-01-01T00:00:00.000Z')`).join(',')
  await runLocalD1('fixture setup', [
    'execute', 'subpanel-d1', '--local', '--command',
    `INSERT INTO system_settings (key,value,updated_at) VALUES ${values} ON CONFLICT (key) DO NOTHING`,
  ])

  const server = spawn(
    process.execPath,
    [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '4173', '--strictPort'],
    { cwd: root, env, stdio: 'inherit' },
  )
  try {
    const deadline = Date.now() + 120_000
    while (true) {
      if (server.exitCode !== null) throw new Error(`Vite exited with ${server.exitCode}`)
      try {
        const response = await fetch('http://127.0.0.1:4173/')
        if (response.ok) break
      } catch {
        if (Date.now() >= deadline) throw new Error('Vite did not start within 120 seconds')
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
    }

    const runner = spawn(
      process.execPath,
      [join(root, 'node_modules', '@playwright', 'test', 'cli.js'), 'test', '--config', 'development/playwright.config.ts', ...files],
      { cwd: root, env, stdio: 'inherit' },
    )
    const [code] = await once(runner, 'exit')
    return typeof code === 'number' ? code : 1
  } finally {
    server.kill()
    await Promise.race([
      once(server, 'exit'),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ])
  }
}

for (const files of suites) {
  const code = await runSuite(files)
  if (code !== 0) {
    process.exitCode = code
    break
  }
}
