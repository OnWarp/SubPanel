# REPORT-HOME-NOTICES-TOP — 用户端首页公告板块置顶

执行会话：Vibe（Mistral Large 4），分支 `task/home-notices-top`，基底 main aaba780。按 BRIEF-HOME-NOTICES-TOP.md 执行。

## 一、改动

| 文件 | 改动 |
|---|---|
| `src/features/user/HomePage.tsx` | `AccountHome` 渲染顺序调整：`<HomeNotices user={user} />` 移到第一位（`<ServiceSummary>` 之前），其余顺序与内容不动；公告板块自身内容/样式/行为不动（无公告仍返回 null 不占位）；移动端与桌面端同一 HomePage，两端同时生效 |
| `development/tests/browser/home-top-notices-split-stats.spec.ts` | 唯一断言旧顺序的用例：标题改为「places notices above the two equal-width stats…」，纵向断言改为 `noticeBox` 整体在 `summaryBox` 之上（`noticeBox.y + noticeBox.height < summaryBox.y`），其余不变 |
| `development/screenshots/home-top-notices-split-stats/after-home-{390,1440}-{light,dark}.png`、`development/screenshots/stage4/home-{390,1440}-{light,dark}-after.png` | Playwright 重跑生成的首页截图证据（公告在顶） |

## 二、验证数字（无 `.dev.vars` 工作树）

- `npm run check`：**0 errors**（84 warnings 存量，与基底一致）
- `npm run check:patterns`：**通过**（未发现不符合模板的改动）
- 受影响单测（`user-pages-style.test.tsx`、`review-pr1.test.tsx`，经 `development/vitest-pages-node.config.ts`）：**2 files，18 passed**
- 全量 `npm test`（`--config development/vitest.config.ts`，确认无 `.dev.vars`）：**112 files passed，868 passed + 1 skipped (869)，exit 0**
- Playwright 首页相关用例（手动起 vite dev 于 127.0.0.1:4173，`SUBPANEL_EXTERNAL_SERVER=1` 跑 `./node_modules/.bin/playwright test`）：
  - `home-top-notices-split-stats.spec.ts`：**7 passed** —— 390px/1440px 下「公告在服务摘要之上」断言通过、空公告不占位用例通过、light/dark 各 4 张截图
  - `user-four-pages-stage3.spec.ts`：**4 passed**（首页四板块/公告失败提示等）
  - `user-four-pages-stage4.spec.ts`：**6 passed**
  - `user-subscriptions.spec.ts`：1 例失败为环境性——该例需 `BOOTSTRAP_SECRET`（依赖 `.dev.vars`）走真实 `/api/setup`，本环境无 `.dev.vars` 时 setup 返回 422，在访问首页前即失败，与本次改动无关；其余 17 passed
- 截图证据：桌面端 `development/screenshots/home-top-notices-split-stats/after-home-1440-light.png`、移动端 `after-home-390-light.png`，均可见「公告」（3 条 +「全部公告」）位于「服务摘要」之上

## 三、验收

- 登录后用户端首页公告板块在最顶部（订阅大卡之上）：Playwright 390px/1440px 断言 + 双端截图确认
- 有公告时显示最近 3 条 +「全部公告」链接：通过；无公告时不占位：通过（`omits the notices section…` 用例）

## 四、未做事项

- 未合 main、未部署、未动生产 D1（红线未触碰）

DONE-HOME-NOTICES-TOP
