import type { UpstreamPreviewNode } from '../../shared/upstream-node-preview.js'
import type { Node } from './schema.js'

export function projectUpstreamPreviewNode(node: Pick<Node, 'displayName' | 'server' | 'port' | 'protocol' | 'regionLabel'>): UpstreamPreviewNode {
  const { displayName, server, port, protocol, regionLabel } = node
  return { displayName, server, port, protocol, regionLabel: regionLabel ?? null }
}
