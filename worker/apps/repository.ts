import { apiError } from '../platform/api-error.js'
import { APPS_D1_READY_KEY, isModuleReady, markSnapshot, sameBackend, type DataEnv } from '../db/module-switch.js'
import { persistAppsSnapshot, readAppsFromD1 } from './d1-repository.js'
import {
  APPS_KEY,
  MAX_APPS_BYTES,
  appsSnapshotSchema,
  emptyAppsSnapshot,
  type AppsSnapshot,
} from './schema.js'

export { APPS_KEY, MAX_APPS_BYTES }

export async function readAppsKv(kv: KVNamespace): Promise<AppsSnapshot> {
  const raw = await kv.get(APPS_KEY)
  if (raw === null) return emptyAppsSnapshot()

  try {
    return appsSnapshotSchema.parse(JSON.parse(raw))
  } catch {
    throw new Error('Apps snapshot is corrupt')
  }
}

function prepareAppsWrite(snapshot: AppsSnapshot, now: string): AppsSnapshot {
  const result = appsSnapshotSchema.safeParse({
    ...snapshot,
    revision: snapshot.revision + 1,
    updatedAt: now,
  })
  if (!result.success) throw new Error('Apps snapshot validation failed')

  const serialized = JSON.stringify(result.data)
  if (new TextEncoder().encode(serialized).byteLength > MAX_APPS_BYTES) {
    throw new Error('Apps snapshot is too large')
  }
  return result.data
}

export async function readApps(env: DataEnv): Promise<AppsSnapshot> {
  if (await isModuleReady(env.DB, APPS_D1_READY_KEY)) return markSnapshot(await readAppsFromD1(env.DB), true)
  return markSnapshot(await readAppsKv(env.DATA), false)
}

export type AppsWriteStatements = (next: AppsSnapshot) => D1PreparedStatement[]

export async function writeApps(
  env: DataEnv,
  snapshot: AppsSnapshot,
  now = new Date().toISOString(),
  statements?: AppsWriteStatements,
  original?: AppsSnapshot,
): Promise<AppsSnapshot> {
  const next = prepareAppsWrite(snapshot, now)
  const d1 = await isModuleReady(env.DB, APPS_D1_READY_KEY)
  if (!sameBackend(snapshot, d1) || (original && !sameBackend(original, d1))) {
    throw apiError(409, 'STORAGE_CHANGED', '存储已切换，请重新加载后重试')
  }
  if (d1) {
    const previous = original ?? await readAppsFromD1(env.DB)
    if (previous.revision !== snapshot.revision) throw new Error('Apps revision conflict')
    await persistAppsSnapshot(env.DB, next, statements?.(next), previous)
  } else {
    if (statements) throw apiError(409, 'APPS_NOT_READY', '应用审计写入需要先完成迁移')
    await env.DATA.put(APPS_KEY, JSON.stringify(next))
  }
  return markSnapshot(next, d1)
}
