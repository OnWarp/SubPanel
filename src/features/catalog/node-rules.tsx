import { Plus, Trash2 } from 'lucide-react'
import type { RegionLabel, RenameRule } from '../../app/api'
import { Input } from '../../ui/Controls'
import { HintTip } from '../../ui/HintTip'
import { Switch } from '../../ui/Switch'

export const REGION_OPTIONS: Array<{ value: RegionLabel; label: string }> = [
  { value: 'jp', label: '日本' },
  { value: 'sg', label: '新加坡' },
  { value: 'us', label: '美国' },
  { value: 'tw', label: '台湾' },
  { value: 'hk', label: '香港' },
  { value: 'eu', label: '欧洲' },
  { value: 'apac', label: '亚太' },
  { value: 'other', label: '其他' },
]

export function regionLabelText(label: RegionLabel | null | undefined): string {
  return REGION_OPTIONS.find((option) => option.value === label)?.label ?? '未标注'
}

export const emptyRenameRule = (): RenameRule => ({ replacements: [] })

export function renameRuleIsEmpty(rule: RenameRule): boolean {
  return !rule.prefix?.trim() && !rule.stripPrefix?.trim()
    && rule.replacements.every((item) => !item.from.trim())
}

// Mirrors the server rename layers so the preview matches what sync or
// subscription generation will produce.
export function applyRenamePreview(
  name: string,
  rule: RenameRule,
  context: { source?: string; plan?: string } = {},
): string {
  let result = name
  if (rule.stripPrefix && result.startsWith(rule.stripPrefix)) {
    result = result.slice(rule.stripPrefix.length)
  }
  for (const { from, to } of rule.replacements) {
    if (from) result = result.split(from).join(to)
  }
  if (rule.prefix) {
    result = rule.prefix
      .replaceAll('{source}', context.source ?? '')
      .replaceAll('{plan}', context.plan ?? '') + result
  }
  result = result.trim()
  return result === '' ? name : result.slice(0, 256)
}

export function cleanRenameRule(rule: RenameRule): RenameRule | null {
  const replacements = rule.replacements
    .map((item) => ({ from: item.from.trim(), to: item.to }))
    .filter((item) => item.from !== '')
  const cleaned: RenameRule = { replacements }
  if (rule.prefix?.trim()) cleaned.prefix = rule.prefix
  if (rule.stripPrefix?.trim()) cleaned.stripPrefix = rule.stripPrefix
  return renameRuleIsEmpty(cleaned) ? null : cleaned
}

export function RenameRuleEditor({ rule, onChange, previewNames, context, prefixHint, label }: {
  rule: RenameRule
  onChange: (rule: RenameRule) => void
  previewNames: string[]
  context: { source?: string; plan?: string }
  prefixHint: string
  label: string
}) {
  const updateReplacement = (index: number, patch: Partial<{ from: string; to: string }>) => {
    onChange({
      ...rule,
      replacements: rule.replacements.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item),
    })
  }
  const preview = previewNames.slice(0, 5)
  return (
    <div className="form-stack node-rule-editor">
      <label className="field">
        <span>去前缀</span>
        <Input aria-label={`${label}去前缀`} value={rule.stripPrefix ?? ''} maxLength={128}
          placeholder="名称以此开头时去掉" onChange={(event) => onChange({ ...rule, stripPrefix: event.currentTarget.value })} />
      </label>
      <div className="field">
        <span>关键词替换</span>
        {rule.replacements.map((item, index) => (
          <div key={index} className="node-rule-row">
            <Input aria-label={`${label}替换原文 ${index + 1}`} value={item.from} maxLength={128} placeholder="原文"
              onChange={(event) => updateReplacement(index, { from: event.currentTarget.value })} />
            <span aria-hidden="true">→</span>
            <Input aria-label={`${label}替换为 ${index + 1}`} value={item.to} maxLength={128} placeholder="替换为，可留空"
              onChange={(event) => updateReplacement(index, { to: event.currentTarget.value })} />
            <button className="button secondary" type="button" aria-label={`删除替换 ${index + 1}`}
              onClick={() => onChange({ ...rule, replacements: rule.replacements.filter((_, itemIndex) => itemIndex !== index) })}>
              <Trash2 aria-hidden="true" size={15} />
            </button>
          </div>
        ))}
        <button className="button secondary" type="button" disabled={rule.replacements.length >= 32}
          onClick={() => onChange({ ...rule, replacements: [...rule.replacements, { from: '', to: '' }] })}>
          <Plus aria-hidden="true" size={15} />添加替换
        </button>
      </div>
      <label className="field">
        <span>加前缀</span>
        <span className="sp-hint-row">
          <Input aria-label={`${label}加前缀`} value={rule.prefix ?? ''} maxLength={64}
            placeholder={prefixHint} onChange={(event) => onChange({ ...rule, prefix: event.currentTarget.value })} />
          <HintTip text={prefixHint} />
        </span>
      </label>
      {preview.length ? (
        <div className="node-rule-preview" aria-label={`${label}预览`}>
          <span>预览</span>
          <ul>
            {preview.map((name, index) => {
              const renamed = applyRenamePreview(name, rule, context)
              return <li key={`${name}-${index}`}>{name}{renamed !== name ? <> → <strong>{renamed}</strong></> : null}</li>
            })}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

export function KeywordEditor({ keywords, onChange, label }: {
  keywords: string[]
  onChange: (keywords: string[]) => void
  label: string
}) {
  return (
    <div className="node-keywords">
      <ul aria-label={label}>
        {keywords.map((keyword, index) => (
          <li key={`${keyword}-${index}`}>
            <span>{keyword}</span>
            <button type="button" aria-label={`删除关键词 ${keyword}`}
              onClick={() => onChange(keywords.filter((_, itemIndex) => itemIndex !== index))}>
              <Trash2 aria-hidden="true" size={13} />
            </button>
          </li>
        ))}
        {keywords.length === 0 ? <li className="node-keywords-empty">暂无关键词</li> : null}
      </ul>
      <KeywordAdd disabled={keywords.length >= 64} onAdd={(value) => {
        if (!keywords.includes(value)) onChange([...keywords, value])
      }} />
    </div>
  )
}

function KeywordAdd({ disabled, onAdd }: { disabled: boolean; onAdd: (value: string) => void }) {
  const add = (input: HTMLInputElement | null) => {
    const value = input?.value.trim() ?? ''
    if (value) onAdd(value.slice(0, 64))
    if (input) input.value = ''
  }
  return (
    <div className="node-rule-row">
      <Input name="keyword" aria-label="新增过滤关键词" maxLength={64} placeholder="输入关键词后添加" disabled={disabled}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            add(event.currentTarget)
          }
        }} />
      <button className="button secondary" type="button" disabled={disabled}
        onClick={(event) => add(event.currentTarget.parentElement?.querySelector('input') ?? null)}>
        <Plus aria-hidden="true" size={15} />添加
      </button>
    </div>
  )
}

export function FilterSwitch({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return <Switch label="过滤信息节点" checked={checked} onChange={onChange} />
}
