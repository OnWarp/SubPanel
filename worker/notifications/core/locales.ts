import { z } from 'zod'

// Per-user notification locale (P2). Stored in notification_user_locales and
// consulted by emitNotification when the producer does not pin a locale; the
// template engine falls back to the default locale when no version exists.

export const NOTIFICATION_LOCALES = ['zh-CN', 'en-US'] as const
export type NotificationLocale = (typeof NOTIFICATION_LOCALES)[number]

export const notificationLocaleInput = z.enum(NOTIFICATION_LOCALES)

export async function readUserLocale(db: D1Database, userId: string): Promise<string | null> {
  try {
    const row = await db.prepare('SELECT locale FROM notification_user_locales WHERE user_id=?')
      .bind(userId).first<{ locale: string }>()
    return row?.locale ?? null
  } catch {
    // Missing table (pre-0062 database) keeps the default locale.
    return null
  }
}

export async function saveUserLocale(
  db: D1Database,
  userId: string,
  locale: NotificationLocale,
  now = new Date().toISOString(),
): Promise<void> {
  await db.prepare(`INSERT INTO notification_user_locales (user_id, locale, updated_at)
    VALUES (?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET locale=excluded.locale, updated_at=excluded.updated_at`)
    .bind(userId, locale, now).run()
}
