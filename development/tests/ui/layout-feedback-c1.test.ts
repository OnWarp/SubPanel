import { expect, it, vi } from 'vitest'
import { adaptContractToast } from '../../../src/features/layout-feedback/toast-contract-c1'

const legacy = () => ({ notify: vi.fn(), notifyError: vi.fn(), dismiss: vi.fn() })

it('maps C1 progress and outcomes to the standalone toast without clearing unrelated messages', () => {
  const base = legacy()
  const toast = adaptContractToast(base)
  toast.start('mitce-test-example', '测试连接中')
  toast.update('mitce-test-example', '连接检查中')
  toast.succeed('mitce-test-example', '连接成功')
  toast.fail('distribution-platform-save', '保存平台设置失败')
  toast.dismiss('distribution-platform-save')
  expect(base.notify.mock.calls).toEqual([['测试连接中'], ['连接检查中'], ['连接成功']])
  expect(base.notifyError).toHaveBeenCalledExactlyOnceWith('保存平台设置失败')
  expect(base.dismiss).not.toHaveBeenCalled()
  toast.dismiss()
  expect(base.dismiss).toHaveBeenCalledTimes(1)
})

it('preserves the shared contract operation ID and retry callback when available', () => {
  const shared = { ...legacy(), start: vi.fn(), update: vi.fn(), succeed: vi.fn(), fail: vi.fn() }
  const toast = adaptContractToast(shared)
  const retry = vi.fn()
  toast.start('activity-settings-save', '保存中')
  toast.fail('activity-settings-save', '保存设置失败', { retry })
  toast.start('notification-template-save', '保存中')
  toast.succeed('notification-template-save', '模板已保存')
  expect(shared.start.mock.calls).toEqual([
    ['activity-settings-save', '保存中'], ['notification-template-save', '保存中'],
  ])
  expect(shared.fail).toHaveBeenCalledExactlyOnceWith('activity-settings-save', '保存设置失败', { retry })
  expect(shared.succeed).toHaveBeenCalledExactlyOnceWith('notification-template-save', '模板已保存')
  expect(shared.notify).not.toHaveBeenCalled()
  expect(shared.notifyError).not.toHaveBeenCalled()
})
