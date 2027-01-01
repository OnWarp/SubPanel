import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const singaporeDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Singapore',
  year: '2-digit',
  month: '2-digit',
  day: '2-digit',
})
const versionPattern = /^\d{2}\.\d{2}\.\d{2}\.\d+$/
const sequencePattern = /^[1-9]\d*$/

export function singaporeDateParts(date) {
  const parts = Object.fromEntries(singaporeDate.formatToParts(date).map(({ type, value }) => [type, value]))
  return { year: parts.year, month: parts.month, day: parts.day }
}

export function formatVersion({ year, month, day }, sequence) {
  return `${year}.${month}.${day}.${sequence}`
}

export function nextVersion(parts, tags) {
  const prefix = `v${formatVersion(parts, '')}`
  let max = 0n
  for (const tag of tags) {
    if (!tag.startsWith(prefix)) continue
    const sequence = tag.slice(prefix.length)
    if (!sequencePattern.test(sequence)) continue
    const number = BigInt(sequence)
    if (number > max) max = number
  }
  return formatVersion(parts, max + 1n)
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function remoteTags(pattern) {
  const refs = git('ls-remote', '--tags', '--refs', 'origin', pattern)
  return refs.split('\n').filter(Boolean).map(line => line.split('\t')[1].slice('refs/tags/'.length))
}

export function nextReleaseVersion(date = new Date()) {
  const parts = singaporeDateParts(date)
  const pattern = `v${formatVersion(parts, '*')}`
  return nextVersion(parts, [...remoteTags(`refs/tags/${pattern}`), ...git('tag', '--list', pattern).split('\n')])
}

export function tagRelease(version, commit = 'HEAD') {
  if (!versionPattern.test(version) || !sequencePattern.test(version.split('.').at(-1))) {
    throw new Error(`Invalid release version: ${version}`)
  }
  const tag = `v${version}`
  const ref = `refs/tags/${tag}`
  if (git('tag', '--list', tag) || remoteTags(ref).includes(tag)) {
    throw new Error(`Release tag already exists: ${tag}`)
  }
  git('tag', '--no-sign', tag, commit)
  try {
    git('push', '--no-follow-tags', 'origin', `${ref}:${ref}`)
  } catch (error) {
    throw new Error(`Local release tag ${tag} was created, but its push failed. Resolve the push before deploying again.\n${error.message}`)
  }
  return tag
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    if (args[0] === 'next' && args.length === 1) {
      console.log(nextReleaseVersion())
    } else if (args[0] === 'tag' && args.length === 2) {
      console.log(tagRelease(args[1]))
    } else {
      throw new Error('Usage: node scripts/release-version.mjs next | tag <version>')
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
