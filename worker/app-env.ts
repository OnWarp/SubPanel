import type { RefreshMessage } from './catalog/refresh-queue.js'

declare global {
  interface Env {
    APP_VERSION?: string
    APP_COMMIT?: string
    APP_DEPLOYED_AT?: string
    CATALOG_REFRESH_QUEUE?: Queue<RefreshMessage>
    BOOTSTRAP_SECRET?: string
    MCP_PUBLIC_ORIGIN?: string
    CATALOG_ENCRYPT_AT_REST?: string
    PUBLIC_FETCH_GLOBAL_LIMIT?: string
    REQUIRE_WORKER_SECRETS?: string
    REMOTE_FETCH_ORIGINS?: string
    EGRESS_POLICY_ENFORCE?: string
    REDEMPTION_ROLLOUT_PERCENT?: string
  }

  interface Env {
    DB: D1Database
    DATA_ENCRYPTION_KEY?: string
    SESSION_KEY?: string
    P5_REDEMPTION_FINGERPRINT_KEY?: string
    P5_ISSUANCE_ENABLED?: string
    P5_REDEMPTION_WRITES_ENABLED?: string
    REDEMPTION_HMAC_KEYS?: string
    RESEND_API_KEY?: string
    SMTP_URL?: string
    MAIL_FROM?: string
    // Telegram (P3): referenced by name from the telegram channel config;
    // values never enter D1, logs or API responses.
    TELEGRAM_BOT_TOKEN?: string
    TELEGRAM_WEBHOOK_SECRET?: string
  }

  namespace Cloudflare {
    interface Env {
      CATALOG_ENCRYPT_AT_REST?: string
      REMOTE_FETCH_ORIGINS?: string
      EGRESS_POLICY_ENFORCE?: string
    }
    interface Env {
      DB: D1Database
      DATA_ENCRYPTION_KEY?: string
      SESSION_KEY?: string
      REDEMPTION_HMAC_KEYS?: string
      RESEND_API_KEY?: string
      SMTP_URL?: string
      MAIL_FROM?: string
      TELEGRAM_BOT_TOKEN?: string
      TELEGRAM_WEBHOOK_SECRET?: string
    }
  }
}

export type Principal = {
  id: string
  username: string
  role: 'admin' | 'user'
  sessionVersion: number
}

export type AppEnv = {
  Bindings: Env
  Variables: {
    principal: Principal
    validatedBody: unknown
    adminActionAudited?: boolean
  }
}
