import { api } from '../../app/api'
import type { Notice } from '../notices/types'

export const noticesPath = '/api/notices'
export type NoticesResult = { notices: Notice[] }

export type NoticeSnapshot = { notices?: Notice[]; failed: boolean }

export async function refreshHomeNotices(signal: AbortSignal, apply: (update: (previous: NoticeSnapshot) => NoticeSnapshot) => void) {
  try {
    const result = await api<NoticesResult>(noticesPath, { signal })
    if (!signal.aborted) apply(() => ({ notices: result.notices, failed: false }))
  } catch {
    if (!signal.aborted) apply(previous => ({ ...previous, failed: true }))
  }
}
