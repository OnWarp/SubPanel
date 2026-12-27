import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'

const root = process.cwd()
const env = {
  ...process.env,
  // 域名验证 spec 以 Host 头探客户域名，vite 须放行这些测试主机名。
  SUBPANEL_ALLOWED_HOSTS: process.env.SUBPANEL_ALLOWED_HOSTS || '.example.test,sub.warp.dpdns.org',
  BOOTSTRAP_SECRET: process.env.BOOTSTRAP_SECRET || randomBytes(32).toString('base64url'),
  DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY || randomBytes(32).toString('base64url'),
  SESSION_KEY: process.env.SESSION_KEY || randomBytes(32).toString('base64url'),
  CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true',
  SUBPANEL_EXTERNAL_SERVER: '1',
  XDG_CONFIG_HOME: join(root, '.wrangler', 'xdg'),
}

// 本地 e2e 种子环境密钥清单。vite dev 的 Worker 只读 `.dev.vars`，
// 只往进程 env 里加到不了 Worker，所以启动 vite 前先把缺失项补进 `.dev.vars`：
//   BOOTSTRAP_SECRET: 32 字符 hex（randomBytes(16).toString('hex')）；
//     setup 校验要求长度 >= 32，否则 POST /api/setup 403
//   DATA_ENCRYPTION_KEY: 43 字符 base64url（randomBytes(32).toString('base64url')）
//   SESSION_KEY: 43 字符 base64url，同上
//   P5_REDEMPTION_FINGERPRINT_KEY: 43 字符 base64url；缺失时
//     POST /api/admin/redeem-codes 抛 503 REDEMPTION_UNAVAILABLE
//   REDEMPTION_HMAC_KEYS: {"active":"v1","keys":{"v1":"<43 字符 base64url>"}}；
//     缺失时兑换码创建 500
// 缺失项自动生成本地随机值写入（进程 env 里有就沿用），已有项保留。
// `.dev.vars` 为 gitignored 临时文件，验证完删除，密钥值永不入仓。
// 注意：spec 从进程 env 读 BOOTSTRAP_SECRET 发 setup，Worker 从 `.dev.vars`
// 校验，两边须是同一值，ensureDevVars 返回的定稿值会回填子进程 env。
const devVarsPath = join(root, '.dev.vars')
const devVarGenerators = {
  BOOTSTRAP_SECRET: () => randomBytes(16).toString('hex'),
  DATA_ENCRYPTION_KEY: () => randomBytes(32).toString('base64url'),
  SESSION_KEY: () => randomBytes(32).toString('base64url'),
  P5_REDEMPTION_FINGERPRINT_KEY: () => randomBytes(32).toString('base64url'),
  REDEMPTION_HMAC_KEYS: () => JSON.stringify({ active: 'v1', keys: { v1: randomBytes(32).toString('base64url') } }),
  // P3 Telegram e2e: fake Bot token (never a real one) + random webhook secret
  // so the local Worker can validate the channel config and the binding
  // webhook end to end. Real sends are impossible with this token.
  TELEGRAM_BOT_TOKEN: () => `123456789:AAE2e_test_${randomBytes(12).toString('base64url').replaceAll(/[^A-Za-z0-9_-]/gu, 'x')}`,
  TELEGRAM_WEBHOOK_SECRET: () => randomBytes(24).toString('base64url'),
}

function ensureDevVars() {
  const raw = existsSync(devVarsPath) ? readFileSync(devVarsPath, 'utf8') : ''
  const lines = raw ? raw.split('\n') : []
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const indexByKey = new Map()
  lines.forEach((line, index) => {
    if (line.startsWith('#')) return
    const eq = line.indexOf('=')
    if (eq > 0) indexByKey.set(line.slice(0, eq).trim(), index)
  })
  const filled = []
  const values = {}
  for (const [key, generate] of Object.entries(devVarGenerators)) {
    const index = indexByKey.get(key)
    if (index !== undefined) {
      const value = lines[index].slice(lines[index].indexOf('=') + 1)
      if (value.trim() !== '') {
        values[key] = value
        continue
      }
      values[key] = process.env[key] || generate()
      lines[index] = `${key}=${values[key]}`
    } else {
      values[key] = process.env[key] || generate()
      lines.push(`${key}=${values[key]}`)
    }
    filled.push(key)
  }
  if (filled.length > 0) {
    writeFileSync(devVarsPath, `${lines.join('\n')}\n`)
    console.log(`[test-e2e] .dev.vars: filled missing keys: ${filled.join(', ')}`)
  }
  return values
}

const requested = process.argv.slice(2)

async function runLocalD1(action, args) {
  const wrangler = spawn(
    process.execPath,
    [join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'd1', ...args],
    { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit'] },
  )
  const [code, signal] = await once(wrangler, 'exit')
  if (code !== 0) throw new Error(`Local D1 ${action} failed (${code ?? signal})`)
}

async function runSuite(files, outputArgs = []) {
  rmSync(join(root, '.wrangler', 'state'), { recursive: true, force: true })
  await runLocalD1('migration', ['migrations', 'apply', 'subpanel-d1', '--local'])

  // Plans and activity read D1 directly. Account setup writes its own ready marker.
  const readyFlags = [
    'catalog_d1_ready', 'apps_d1_ready', 'delivery_d1_ready', 'shares_d1_ready',
    'unified_subscription_ready', 'unified_subscription_public_ready',
  ]
  const values = readyFlags.map(key => `('${key}','true','1970-01-01T00:00:00.000Z')`).join(',')
  await runLocalD1('fixture setup', [
    'execute', 'subpanel-d1', '--local', '--command',
    `INSERT INTO system_settings (key,value,updated_at) VALUES ${values} ON CONFLICT (key) DO NOTHING`,
  ])

  // spec 从进程 env 读 BOOTSTRAP_SECRET 发 setup，Worker 从 .dev.vars 校验，
  // 两边须是同一值，所以以 .dev.vars 为准回填子进程 env（否则 setup 403）。
  const devVars = ensureDevVars()
  for (const [key, value] of Object.entries(devVars)) {
    env[key] = value
    process.env[key] = value
  }
  const server = spawn(
    process.execPath,
    [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '4173', '--strictPort'],
    { cwd: root, env, stdio: 'inherit' },
  )
  const serverExit = once(server, 'exit')
  // Record a spawn error immediately, including when it occurs during the readiness poll.
  let serverError
  serverExit.catch((error) => { serverError = error })
  try {
    const deadline = Date.now() + 120_000
    while (Date.now() < deadline) {
      if (serverError) throw serverError
      if (server.exitCode !== null || server.signalCode !== null) {
        throw new Error(`Vite exited with ${server.exitCode ?? server.signalCode}`)
      }
      const response = await fetch('http://127.0.0.1:4173/', {
        signal: AbortSignal.timeout(Math.min(1_000, Math.max(1, deadline - Date.now()))),
      }).catch(() => null)
      if (response?.ok) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    if (Date.now() >= deadline) throw new Error('Vite did not start within 120 seconds')

    const runner = spawn(
      process.execPath,
      [join(root, 'node_modules', '@playwright', 'test', 'cli.js'), 'test', '--config', 'development/playwright.config.ts', ...outputArgs, ...files],
      { cwd: root, env, stdio: 'inherit' },
    )
    const [code] = await once(runner, 'exit')
    return typeof code === 'number' ? code : 1
  } finally {
    if (server.pid) {
      server.kill()
      const forceStop = setTimeout(() => server.kill('SIGKILL'), 5_000)
      try {
        await serverExit
      } finally {
        clearTimeout(forceStop)
      }
    }
  }
}

if (requested.length) {
  process.exitCode = await runSuite(requested)
} else {
  const specs = readdirSync(join(root, 'development', 'tests', 'browser'))
    .filter((name) => name.endsWith('.spec.ts'))
    .sort()
  if (!specs.length) throw new Error('No browser spec files found')

  const results = []
  for (const spec of specs) {
    console.log(`\n[test-e2e] RUN ${spec}`)
    let code
    try {
      code = await runSuite([spec], ['--output', join(root, 'test-results', spec)])
    } catch (error) {
      console.error(`[test-e2e] ERROR ${spec}`, error)
      code = 1
    }
    results.push({ spec, code })
  }

  console.log('\n[test-e2e] File summary')
  for (const { spec, code } of results) {
    console.log(`[test-e2e] ${code === 0 ? 'PASS' : 'FAIL'} ${spec} (exit ${code})`)
  }
  const failed = results.filter(({ code }) => code !== 0).length
  console.log(`[test-e2e] ${results.length - failed} passed, ${failed} failed, ${results.length} files total`)
  process.exitCode = failed ? 1 : 0
}
