import { Check, CircleAlert, Clock, Minus, type LucideIcon } from 'lucide-react'

export type DomainKind = 'panel' | 'subscription'
export type VerificationStatus = 'pending' | 'verified' | 'failed'
export type ProbeState = 'unchecked' | 'pending' | 'ok' | 'failed'

export type DomainHealth = {
  https?: unknown
  service?: unknown
  reachability?: unknown
} | null

export type DomainItem = {
  id: string
  hostname: string
  purpose: DomainKind
  note: string
  enabled: boolean
  isPrimary: boolean
  verificationStatus: VerificationStatus
  health: DomainHealth
  verifiedAt: string | null
  updatedAt: string
  createdAt: string
  lastCheckAt: string | null
  lastCheckError: string | null
}

export type DomainPayload = Partial<Omit<DomainItem, 'purpose' | 'verificationStatus' | 'health' | 'isPrimary'>> & {
  id?: string
  hostname?: string
  purpose?: string
  isPrimary?: boolean
  verificationStatus?: string
  health?: unknown
}

export type DomainsResponse = {
  panel: DomainItem[]
  subscription: DomainItem[]
  primaryPanelDomainId: string | null
  primarySubscriptionDomainId: string | null
  restrictionEnabled: boolean
}

export type PlatformEditor = { mode: 'add' } | { mode: 'edit'; platform: string }

export type Challenge = { nonce: string; challengeId: string; expiresAt: string }
export type DetailRequest = { kind: DomainKind; id: string; nonce: number; autoStart: boolean }
export type VerifyOutcome =
  | { phase: 'idle' }
  | { phase: 'running' }
  | { phase: 'success'; text: string }
  | { phase: 'failed'; text: string }

export const REASON_TEXT: Record<string, string> = {
  PROBE_FAILED: '探针未取回证明，请确认域名已通过 HTTPS 绑定到当前实例',
  CHALLENGE_EXPIRED: '验证挑战已过期，请重试',
  CHALLENGE_INVALID: '验证挑战无效，请重试',
  PROOF_INVALID: '实例证明无效',
  INSTANCE_MISMATCH: '该域名指向的不是当前实例',
  TIMEOUT: '验证超时，请重试',
  DNS_MISMATCH: 'DNS TXT 记录与验证挑战不一致',
  PLATFORM_DENIED: '部署平台未确认该域名',
}

export const KIND_LABEL: Record<DomainKind, string> = { panel: '面板域名', subscription: '订阅域名' }
export const PASSING = new Set(['ok', 'pass', 'passed', 'healthy', 'reachable', 'success', 'verified'])
export const FAILING = new Set(['failed', 'fail', 'error', 'unreachable', 'unhealthy'])
export const WAITING = new Set(['pending', 'checking', 'running'])

export const VERIFICATION: Record<VerificationStatus | 'unknown', { label: string; icon: LucideIcon }> = {
  verified: { label: '已验证', icon: Check },
  pending: { label: '待验证', icon: Clock },
  failed: { label: '验证失败', icon: CircleAlert },
  unknown: { label: '状态未知', icon: CircleAlert },
}

export const PROBE: Record<ProbeState, { label: string; icon: LucideIcon }> = {
  unchecked: { label: '未检测', icon: Minus },
  pending: { label: '检测中', icon: Clock },
  ok: { label: '正常', icon: Check },
  failed: { label: '异常', icon: CircleAlert },
}
