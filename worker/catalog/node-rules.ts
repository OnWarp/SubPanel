import { z } from 'zod'
import { catalogRegions, classifyCatalogName, isInformationName, type CatalogRegion } from './regions.js'

// Inbound filter / rename rules shared by the source sync pipeline, the
// plan outbound rename layer and the admin API. Rules are plain JSON stored
// on sources (inbound_filter / inbound_rename) and plan_definitions
// (outbound_rename); null means "use the default" for the filter and
// "no rename" for rename layers.

export const DEFAULT_FILTER_KEYWORDS = [
  '官网', '官方网站', '订阅', '有效期', '到期', '剩余流量', '流量', '套餐',
  '公告', '客服', '群组', '余额', '重置', '通知', '提示',
] as const

export const inboundFilterSchema = z.strictObject({
  enabled: z.boolean(),
  keywords: z.array(z.string().trim().min(1).max(64)).max(64),
})
export type InboundFilter = z.infer<typeof inboundFilterSchema>

export const renameRuleSchema = z.strictObject({
  replacements: z.array(z.strictObject({
    from: z.string().min(1).max(128),
    to: z.string().max(128),
  })).max(32).default([]),
  prefix: z.string().max(64).optional(),
  stripPrefix: z.string().max(128).optional(),
})
export type RenameRule = z.infer<typeof renameRuleSchema>

export const regionLabelSchema = z.enum(catalogRegions)
export type RegionLabel = CatalogRegion

export function defaultInboundFilter(): InboundFilter {
  return { enabled: true, keywords: [...DEFAULT_FILTER_KEYWORDS] }
}

export function parseInboundFilter(raw: string | null | undefined): InboundFilter {
  if (!raw) return defaultInboundFilter()
  try {
    return inboundFilterSchema.parse(JSON.parse(raw))
  } catch {
    return defaultInboundFilter()
  }
}

export function parseRenameRule(raw: string | null | undefined): RenameRule | undefined {
  if (!raw) return undefined
  try {
    return renameRuleSchema.parse(JSON.parse(raw))
  } catch {
    return undefined
  }
}

// A node is an information / filler node when its name matches the built-in
// information pattern (官网/剩余流量/到期… with separators) or contains any
// configured keyword. Keyword matching is a plain substring test so admins
// can predict exactly what a keyword removes.
export function isFilteredNodeName(name: string, filter: InboundFilter): boolean {
  if (!filter.enabled) return false
  if (isInformationName(name)) return true
  const text = name.normalize('NFKC')
  return filter.keywords.some(keyword => keyword !== '' && text.includes(keyword))
}

export type FilterOutcome<T> = { kept: T[]; filtered: T[] }

export function partitionFilteredNodes<T extends { displayName: string }>(
  nodes: readonly T[],
  filter: InboundFilter,
): FilterOutcome<T> {
  const kept: T[] = []
  const filtered: T[] = []
  for (const node of nodes) {
    if (isFilteredNodeName(node.displayName, filter)) filtered.push(node)
    else kept.push(node)
  }
  return { kept, filtered }
}

// Rename layers: strip a literal prefix, apply keyword replacements in
// order, then prepend the prefix template. Templates may reference
// {source} (inbound) or {plan} (outbound); unknown placeholders are left
// untouched. The result is trimmed and never empty — an empty result falls
// back to the original name so a rule cannot blank out a node.
export function applyRenameRule(
  name: string,
  rule: RenameRule | undefined,
  context: { source?: string; plan?: string } = {},
): string {
  if (!rule) return name
  let result = name
  if (rule.stripPrefix && result.startsWith(rule.stripPrefix)) {
    result = result.slice(rule.stripPrefix.length)
  }
  for (const { from, to } of rule.replacements) {
    result = result.split(from).join(to)
  }
  if (rule.prefix) {
    const prefix = rule.prefix
      .replaceAll('{source}', context.source ?? '')
      .replaceAll('{plan}', context.plan ?? '')
    result = prefix + result
  }
  result = result.trim()
  return result === '' ? name : result.slice(0, 256)
}

export function regionLabelForName(name: string): RegionLabel | undefined {
  return classifyCatalogName(name)
}
