import { env as workerEnv } from 'cloudflare:workers'
import { createGatewayFetcher } from './gateway.js'
import { fetchRemoteTextWithMetadata } from './remote.js'

type FetchOptions = Parameters<typeof fetchRemoteTextWithMetadata>

export function remoteFetchOrigins(): Set<string> {
  return new Set(workerEnv.REMOTE_FETCH_ORIGINS?.split(',').map(origin => origin.trim()) ?? [])
}

export function fetchRemoteTextWithPolicy(
  request: FetchOptions[0],
  fetcher = fetch,
  timeoutMs?: number,
  cancellation?: AbortSignal,
  limits?: FetchOptions[4],
) {
  // F04: the egress policy switch is decoupled from the key-compatibility
  // switch. EGRESS_POLICY_ENFORCE enables the origin allowlist independently;
  // the legacy REQUIRE_WORKER_SECRETS path keeps its previous behavior so
  // existing deployments are unchanged.
  const enforced = (workerEnv.EGRESS_POLICY_ENFORCE as string | undefined) === 'true'
    || (workerEnv.REQUIRE_WORKER_SECRETS as string | undefined) === 'true'
  const egress = fetcher === fetch && enforced
    ? {
        origins: remoteFetchOrigins(),
        // The former REMOTE_FETCH_GATEWAY service binding is merged in-process;
        // per-hop DoH validation and fail-closed behavior are unchanged.
        gateway: createGatewayFetcher(fetcher),
      }
    : undefined
  return fetchRemoteTextWithMetadata(request, fetcher, timeoutMs, cancellation, limits, egress)
}
