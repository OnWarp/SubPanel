import { apiError } from './api-error.js'

export function encodeCursor(key: string): string {
  return btoa(key).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function decodeCursor(cursor: string, keyPattern: RegExp): string {
  if (/^[A-Za-z0-9_-]{1,1024}$/.test(cursor) && cursor.length % 4 !== 1) {
    const key = atob(cursor.replaceAll('-', '+').replaceAll('_', '/'))
    if (keyPattern.test(key) && encodeCursor(key) === cursor) return key
  }
  throw apiError(400, 'INVALID_CURSOR', '分页游标无效')
}
