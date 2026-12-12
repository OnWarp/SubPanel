import { env as workerEnv } from 'cloudflare:workers'
import { createGatewayFetcher } from './gateway.js'
import { fetchRemoteTextWithMetadata } from './remote.js'

type FetchOptions = Parameters<typeof fetchRemoteTextWithMetadata>

export function fetchRemoteTextWithPolicy(
  request: FetchOptions[0],
  fetcher = fetch,
  timeoutMs?: number,
  cancellation?: AbortSignal,
  limits?: FetchOptions[4],
) {
  const egress = fetcher === fetch && (workerEnv.REQUIRE_WORKER_SECRETS as string | undefined) === 'true'
    ? {
        origins: new Set(workerEnv.REMOTE_FETCH_ORIGINS?.split(',').map(origin => origin.trim()) ?? []),
        // The former REMOTE_FETCH_GATEWAY service binding is merged in-process;
        // per-hop DoH validation and fail-closed behavior are unchanged.
        gateway: createGatewayFetcher(fetcher),
      }
    : undefined
  return fetchRemoteTextWithMetadata(request, fetcher, timeoutMs, cancellation, limits, egress)
}
