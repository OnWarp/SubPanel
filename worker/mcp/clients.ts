import type { McpClient } from './oauth.js'

export const sdkLoopbackClient: McpClient = {
  id: 'subpanel-sdk-local',
  name: 'MCP SDK 本地测试',
  redirectUris: ['http://127.0.0.1:49157/callback'],
}

export const registeredClients: readonly McpClient[] = [sdkLoopbackClient]

export function clientMatchesIssuer(client: McpClient, issuer: string) {
  if (client.id !== sdkLoopbackClient.id) return true
  return ['localhost', '127.0.0.1'].includes(new URL(issuer).hostname)
}
