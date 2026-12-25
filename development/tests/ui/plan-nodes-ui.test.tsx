import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  KeywordEditor, RenameRuleEditor, applyRenamePreview, cleanRenameRule, regionLabelText,
} from '../../../src/features/catalog/node-rules'

describe('node rename rules', () => {
  it('previews strip prefix, replacements and prefix template in order', () => {
    const rule = {
      stripPrefix: '旧 ',
      replacements: [{ from: '东京', to: 'Tokyo' }, { from: ' 01', to: '' }],
      prefix: '{plan} · ',
    }
    expect(applyRenamePreview('旧 东京 01', rule, { plan: 'AI订阅' })).toBe('AI订阅 · Tokyo')
    expect(applyRenamePreview('大阪', { replacements: [], prefix: '{source} ' }, { source: 'qianlink' }))
      .toBe('qianlink 大阪')
    expect(applyRenamePreview('节点', { replacements: [{ from: '节点', to: '' }] })).toBe('节点')
  })

  it('cleans empty rules to null and labels regions', () => {
    expect(cleanRenameRule({ replacements: [{ from: ' ', to: 'x' }] })).toBeNull()
    expect(cleanRenameRule({ replacements: [], prefix: 'A ' })).toEqual({ replacements: [], prefix: 'A ' })
    expect(regionLabelText('jp')).toBe('日本')
    expect(regionLabelText(null)).toBe('未标注')
  })

  it('renders rename editor with preview and keyword chips', () => {
    const html = renderToStaticMarkup(<>
      <RenameRuleEditor
        label="入站重命名"
        rule={{ replacements: [{ from: '官网', to: '' }], prefix: '{source} · ' }}
        onChange={() => undefined}
        previewNames={['东京 01']}
        context={{ source: 'qianlink' }}
        prefixHint="可用 {source} 代表来源名"
      />
      <KeywordEditor label="过滤关键词" keywords={['官网', '有效期']} onChange={() => undefined} />
    </>)
    expect(html).toContain('去前缀')
    expect(html).toContain('关键词替换')
    expect(html).toContain('qianlink · 东京 01')
    expect(html).toContain('删除关键词 官网')
    expect(html).toContain('新增过滤关键词')
  })
})
