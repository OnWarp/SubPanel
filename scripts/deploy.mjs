import { execFileSync } from 'node:child_process'
import { nextReleaseVersion, tagRelease } from './release-version.mjs'

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function cleanHead() {
  if (git('status', '--porcelain', '--untracked-files=no', '--ignore-submodules=none')) {
    throw new Error('Deployment requires a clean tracked working tree.')
  }
  return git('rev-parse', 'HEAD')
}

function deploy(args) {
  const preview = args.length === 1 && args[0] === '--preview'
  if (args.length && !preview) throw new Error('Usage: node scripts/deploy.mjs [--preview]')

  const now = new Date()
  const version = preview ? 'dev-preview' : nextReleaseVersion(now)
  const commit = cleanHead()
  execFileSync('git', [
    'fetch', '--prune', '--no-tags', '--no-prune-tags', 'origin', '+refs/heads/*:refs/remotes/origin/*',
  ], { stdio: 'inherit' })
  if (!git('branch', '-r', '--contains', commit, '--list', 'origin/*')) {
    throw new Error(`Deployment requires HEAD to be on origin: ${commit}`)
  }

  const release = {
    APP_VERSION: version,
    APP_COMMIT: commit,
    APP_DEPLOYED_AT: now.toISOString(),
  }
  const options = { env: { ...process.env, ...release }, stdio: 'inherit' }
  execFileSync('npm', ['run', 'build'], options)
  if (cleanHead() !== commit) throw new Error('HEAD changed during the build.')

  const command = preview ? ['versions', 'upload'] : ['deploy', '--tag', `v${version}`]
  const vars = Object.entries(release).flatMap(([key, value]) => ['--var', `${key}:${value}`])
  execFileSync('npm', ['exec', '--no', '--', 'wrangler', ...command, ...vars], options)

  if (!preview) {
    try {
      console.log(`Production release tagged: ${tagRelease(version, commit)}`)
    } catch (error) {
      throw new Error(`Worker deployment succeeded for ${version} (${commit}), but tag publication failed.\n${error.message}`)
    }
  }
}

try {
  deploy(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
