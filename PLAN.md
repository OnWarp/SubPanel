# SubPanel 核心功能完善开发方案

> 基准：`OnWarp/SubPanel`，`main`，提交 `9e7fef9720b1b3d1b32744f6d0b8dea240949d84`（2026-11-21）。  
> 定位：Cloudflare Workers + D1 + KV 的个人/小团队订阅管理与分发平台。  
> 目标：**在不推翻现有双布局和业务模型的前提下，补齐“来源 → 节点 → 分组 → 计划 → 订阅 → 转换 → 客户端”的可靠闭环。**

## 0. 代码核查结论与边界

### 已有能力（应复用，不重复造轮子）

- 来源：远程 HTTPS、手工/文件导入、定时同步、同步错误、失败保留节点、多个格式解析。
- 节点：规范化模型、协议适配、启停、来源关联；分组支持来源、显式包含/排除节点、顺序。
- 订阅：用户绑定、计划绑定、分组交集、有效期、启停、令牌、客户端格式、预编译产物。
- 输出：`worker/renderers/index.ts` 提供 Mihomo、sing-box、Surge、Loon、Quantumult X、v2rayN、NekoBox、Shadowrocket、generic 等渲染入口；公共 `/sub/:token` 和 `/sub/:token/:client` 已有 UA 推断及别名映射。
- 附加配置：已有 Mihomo YAML 模板、草稿/发布版本、默认模板及订阅绑定；包含 `proxy-groups`、`rules`、`rule-providers` 的验证。
- 平台展示与域名：已有管理员可控制的客户端展示与订阅域名配置。
- 权限与存储：D1 持久化业务数据，KV 保留加密材料和派生订阅缓存等用途；不是“纯 D1 无 KV”。
- UI：桌面侧栏/顶栏双布局，移动 Dock，设计令牌、共享页面头、表格、筛选和编辑抽屉已经存在。

### 尚不能直接认定为已完成

1. **完整订阅转换**：现有“格式渲染”不等于“完整客户端配置转换”。当前模板仅在 Mihomo 输出路径接入，其他客户端的完整 DNS、分流、策略组/规则集仍需要专门实现。
2. **规则模式导入**：生成配置中有规则并不意味着客户端必然以规则模式运行；必须验证生成配置、客户端导入及用户本地覆盖的差异。
3. **流量/设备限制真实执行**：计划模型包含 `trafficGb`、`deviceLimit`，但仅有字段不足以证明已实现精确流量计量或设备识别与封禁；不得宣传为已强制执行。
4. **大规模编译扩展性**：当前 `compileAllSubscriptions` 遍历订阅、对多个客户端编译，需压测和任务化。
5. **完整兼容性**：有测试夹具不等于所有客户端版本与协议组合均已实机验证。

以下任务均要求先做测试基线，避免重复开发。

---

## 1. 产品核心模型与使用流程

### 1.1 唯一推荐主链路

`来源 Source → 节点 Node → 节点组 Group → 权益计划 Plan → 用户订阅 Subscription → 转换配置 Profile → 客户端 Client`

各对象职责：

| 对象 | 负责 | 不负责 |
|---|---|---|
| Source | 拉取、解析、同步、错误、来源元数据 | 用户授权 |
| Node | 协议、连接参数、启停、命名、排序、标签 | 订阅有效期 |
| Group | 组织节点，来源/节点选择、排除、排序 | 规则集解析 |
| Plan | 可使用的组、时长、配额定义 | 实际转换内容 |
| Subscription | 用户、计划、组选择、有效期、令牌、默认客户端 | 节点原始维护 |
| Profile | 平台目标、配置模板、策略/规则/DNS、转换版本 | 更改节点真实连接凭据 |
| Client Link | 订阅域名、格式/参数、导入指引 | 赋予超出订阅权限的节点 |

**不可绕过的授权公式：** 输出节点 = 当前启用节点 ∩ 订阅所选组解析结果 ∩ 当前有效计划允许的组。转换层只可过滤/重排，不得扩大授权范围。

### 1.2 管理员与用户最短路径

管理员：新增来源 → 预览识别 → 同步节点 → 配组 → 创建计划 → 为用户创建订阅 → 选择转换配置 → 预览测试 → 发布。

用户：打开“我的订阅” → 查看有效状态和可用节点 → 选择客户端 → 复制/导入 → 查看更新状态、错误与指引。

**默认展示少量关键字段**，高级选项按需展开；与现有扁平化设计和双布局保持一致。

---

## 2. P0：订阅基础可靠性（必须先做）

### 2.1 生命周期与状态统一

建立单一状态计算器，区分：

- `pending` 未生效
- `active` 有效
- `disabled` 管理员停用
- `expired` 已过期
- `revoked` 计划撤销
- `owner_unavailable` 用户被停用/删除
- `no_plan` 未绑定有效计划
- `no_groups` 无授权分组
- `no_nodes` 无启用节点
- `incompatible` 目标客户端无兼容节点

服务端是状态唯一权威；前端不可自行用不同逻辑推断。对外订阅错误使用稳定错误码、合理 HTTP 状态；管理端提供原因与修复入口，用户端只展示安全信息。

验收：每个状态在 API、管理端、用户端、公共订阅接口表现一致；过期或撤销后旧链接不可继续获取节点；缓存不会绕过授权。

### 2.2 订阅管理

保留现有列表和编辑抽屉，补齐：

- 创建向导：用户 → 计划 → 组 → 生效/到期 → 默认客户端 → 配置绑定 → 确认。
- 编辑时即时显示“计划允许的组 / 实际选中的组 / 预计输出节点数”。
- 复制订阅（生成新令牌）、批量启停、批量换计划、批量更换转换配置。
- 安全重置令牌：明确旧链接立即失效，显示确认、审计记录。
- 订阅详情：状态、到期、授权节点、格式输出、最近拉取、配置版本、转换诊断。
- 分享与订阅本体权限分离，分享不能放宽订阅的计划/组权限。

**重要：** 计划字段 `trafficGb`、`deviceLimit` 标注为“配额定义/未强制执行”，直到完成实际计量和设备策略；不要伪造流量数字。

### 2.3 订阅链接与域名

- 继续支持多个订阅域名，用户侧默认只显示管理员指定的主域名；其余已验证域名可按既有策略提供相同服务。
- 统一链接构造函数，不允许页面各自拼接路径、平台别名或 token。
- 支持 `/sub/:token` 自动识别与 `/sub/:token/:client` 明确平台；自动识别失败回退到可预测的通用格式，并提示导入模式差异。
- 所有平台链接先通过服务端实际编译兼容性检查，不能“有链接但返回错误”而不解释。
- 令牌禁止进入分析日志、错误追踪、Referer；页面复制操作不泄露到第三方。
- 支持 `ETag` / 条件请求与适当缓存策略；**先实时授权，再判断 304**。

验收：所有展示平台与实际生成格式一致；更换主域名不改变 token 和权限；令牌重置旧链接失效。

---

## 3. P0：来源、节点、分组

### 3.1 来源管理

现有 SourcesPage 是 Design System V2 的示范页，沿用单标题、同排筛选、平面表格、抽屉编辑。

新增：

1. 来源类型统一为“远程订阅 / 手动文本 / 文件导入”；远程识别具体格式，允许人工覆盖。
2. 预览差异：新增、更新、失效、重复、跳过、解析失败数；确认后写入。
3. 失败保护：首次失败/连续失败分别记录；保持最后一次成功数据，不因暂时网络错误清空节点。
4. 定时策略：按来源配置间隔，失败退避、抖动、并发限制；支持手动同步、取消与最近运行记录。
5. 可观察性：上次成功时间、耗时、HTTP 状态、格式、ETag、节点数变化、错误代码；敏感 Header 脱敏。
6. 安全：保留 HTTPS、私网地址防护、跳转重验、超时/大小上限；进一步评估 DNS 重绑定和响应解压后的大小限制。

### 3.2 节点数据模型

保留原始导入信息和规范化字段，增加：

- `source_fingerprint`：同来源稳定身份；优先协议+关键连接标识，不仅靠名称。
- `origin_node_id` / `source_id`：可追溯来源。
- `display_name_override`：用户自定义名称不因同步被覆盖。
- `tags`：国家/地区、用途、手动标签；自动地区识别可后置。
- `last_seen_at`、`missing_since`：节点消失时延迟标记，避免瞬时误删。
- `compatibility`：按客户端显示兼容/降级/不支持，运行时计算或缓存。
- `raw_payload`：加密或限制读取，禁止在用户端泄露源站订阅与无关凭据。

节点合并要**按来源隔离去重**，跨来源相同节点仅提示潜在重复，不自动合并不同来源的身份和权限。

### 3.3 节点管理 UI

一张平面表格，字段默认：名称、协议、来源、分组、状态、最后同步、操作。

顶部：搜索｜协议筛选｜来源筛选｜状态筛选｜添加节点。批量工具栏仅在选中后出现。

抽屉分四段：基础信息、连接参数、TLS/传输、高级原始字段。只在用户选择协议后显示相关字段。实时校验必填项；支持“以此节点复制”“测试转换输出”（**不是**承诺 Workers 可以实际测试代理连通性）。

### 3.4 分组管理

- 组内按“来源包含 + 指定节点包含 - 排除节点”计算，保留现有排序规则。
- 新增规则预览：每条组显示“命中节点 / 已停用 / 不兼容”数量。
- 可选按标签、协议、名称正则、地区动态筛选；与现有手动包含/排除明确优先级。
- 组调整前展示影响订阅数；变更后只使受影响订阅的编译缓存失效。
- 禁止删除仍被有效计划/订阅引用的组，或必须走明确迁移/替换流程。

验收：来源更新后手动排序和自定义名称不丢失；同一节点在多个组中输出去重且顺序确定。

---

## 4. P1：真正的订阅转换中心（核心新增）

### 4.1 与现有“附加配置”兼容

当前 `worker/templates/validation.ts` 已有 Mihomo 模板和版本绑定；`worker/delivery/compiler.ts` 只在 Mihomo 分支应用有效模板。**不得再另建一套互相冲突的模板系统。**

推荐演进：

- 现有 `subscription_templates` 作为旧 Mihomo 模板的兼容入口。
- 新增通用 `conversion_profiles`、`conversion_profile_versions`、`conversion_bindings`，允许 `mihomo`、`singbox` 等平台各自有编译结果。
- 对旧模板提供兼容读取/迁移；旧绑定 `inherit/specific/base` 语义不变。
- 用户无需重新生成订阅链接；升级只改变经验证后的输出内容。

### 4.2 转换配置结构

建议分为四层：

1. **节点层**：名称前后缀、正则重命名、排除、排序、去重策略、客户端兼容处理。
2. **策略层**：自动生成策略组（手动选择、URL 测速、故障转移、负载均衡等，按平台能力适配）。
3. **规则层**：规则集、优先级、规则匹配、默认规则、兜底策略。
4. **客户端层**：DNS、TUN、模式、端口、嗅探、GeoData、特定客户端字段。

配置按平台编译，不能直接把 Mihomo YAML 原样塞进 sing-box JSON。

### 4.3 规则模式与配置有效性

对 Mihomo：

- 输出必须包含合法 `proxies`、`proxy-groups`、`rules`；按需求生成 `mode: rule`，避免导入后只有节点而没有分流策略。
- 验证组引用、规则目标、`MATCH` 兜底、provider 引用、规则顺序。
- 注意部分客户端会保留用户本地模式设置，服务端不能保证覆盖；提供导入后检查提示。

对 sing-box：

- 输出完整 JSON：`outbounds`、`route`、`dns`、必要的 `rule_set`。
- 按 sing-box 目标版本验证字段与迁移差异，禁止简单拼接未知键。
- 对不支持的节点/字段给出诊断，而不是静默丢弃。

对 Surge、Loon、Quantumult X：

- 使用各自原生配置结构、分流和策略段；如果暂不支持完整配置，应明确标注“仅节点订阅”，不展示“完整规则配置”选项。

### 4.4 管理端“转换中心” UI

在**订阅**一级导航下新增二级页签“转换配置”，而非再增加一个一级导航。原“系统设置 > 模板”可作为兼容入口/跳转，避免双重维护。

页面：
- 配置列表：名称、支持平台、状态、最近发布、绑定订阅数、操作。
- 编辑器：**基础模式**（表单化策略、规则源、DNS 开关）与**高级模式**（YAML/JSON 源码）。
- 右侧或底部预览：选择目标平台、订阅/节点样本，显示生成配置与诊断。
- 发布流程：编辑草稿 → 校验 → 对比差异 → 发布 → 灰度验证 → 回滚。
- 规则库：系统默认、管理员自建、远程规则集；规则来源有版本、最后成功拉取和错误状态。

用户端只提供“配置类型/平台选择”及导入指引；默认不开放危险的任意远程规则 URL 输入。

### 4.5 规则集来源与安全

- 规则来源 HTTPS 白名单或管理员可信来源，仍应用 SSRF 防护。
- 限制文件大小、规则数量、嵌套深度、重定向、超时。
- 支持 ETag / Last-Modified，失败保留上一成功版本。
- 发布时校验远程引用是否可用；运行时可选择由客户端自行下载规则集，或由服务端转换成目标平台可识别的引用。
- 不做无上限的规则下载/合并，避免 Workers CPU、内存和请求数超限。

### 4.6 转换诊断

每次预览输出：
- 输入节点数 / 授权节点数 / 成功输出数 / 跳过数
- 不兼容协议和缺失字段列表
- 策略组引用错误、规则集错误、格式错误
- 当前 profile 版本、renderer 版本、输出摘要

任何错误均可从管理端订阅详情跳转至对应配置版本。

---

## 5. P1：订阅分发、刷新与性能

### 5.1 避免全量重编译

当前 `compileAllSubscriptions` 会遍历所有订阅及多个客户端格式。改为依赖驱动：

- 来源更新 → 识别受影响节点 → 关联组 → 关联订阅 → 标记特定平台产物失效。
- 转换配置发布 → 仅标记使用该配置的订阅与平台。
- 计划变更 → 仅标记绑定计划的订阅。
- 公共请求 → 优先验证实时权限和 revision，再使用可验证产物；需要时按需编译。
- 大批量操作 → 分页任务、Cron 批次或 Cloudflare Queues（需单独配置与预算）。

推荐缓存键含 `subscriptionRevision + catalogRelevantRevision + profileVersion + rendererVersion + platform`，**不得仅依赖全局 catalog revision 造成全站失效**。

### 5.2 缓存与一致性

- D1 为订阅权限、配置绑定和计划状态的权威来源。
- KV 仅存派生产物及必要密钥；KV 旧值不得授权已失效订阅。
- 令牌轮换、停用、过期、转移所有权后必须立即拒绝旧请求。
- 生成失败保留上次成功版本仅限**授权仍有效且版本允许回退**的情况。
- 为公共接口设置速率限制、异常抓取监控；对令牌进行脱敏。

### 5.3 拉取统计

最小可行统计：`last_fetch_at`、平台、成功/失败、状态码、耗时范围（聚合）。避免每次请求写 D1；通过采样/批处理记录。UA 不等于设备身份，不能据此精确计算设备数。

---

## 6. P2：配额、设备与用户体验

### 6.1 流量配额

**必须明确限制**：Workers 分发订阅配置，并不代理用户实际网络流量，因此无法仅凭订阅拉取量得知代理流量。

可选路径：
- A：只展示计划额度，标明“未接入实时流量统计”。
- B：接入支持用量上报的上游节点管理系统（例如受信任的代理服务控制面），同步实际使用量。
- C：不做流量计量，仅做有效期与分组授权。

如果选择 B：定义上报方身份、计量窗口、幂等事件、时钟容差、负数/回滚保护、异常审计和超额策略。

### 6.2 设备限制

订阅链接本质是 Bearer Token，客户端 UA、IP、下载次数无法可靠标识唯一设备。不要以“按 IP 数量”冒充设备限制。可选：不强制执行；或通过有身份认证的客户端/代理控制面做设备注册与绑定。先说明产品边界再开发。

### 6.3 用户端“我的订阅”

每条订阅优先展示：名称、状态、到期时间、可用节点、主要操作“复制链接 / 导入客户端”。

展开后显示：平台切换、二维码、规则配置版本、更新说明、错误提示。隐藏管理员内部 ID、来源凭据、规则原始敏感 URL。对“节点订阅”和“完整规则配置”给出清晰标签。

---

## 7. UI/UX 设计约束（与当前仓库一致）

1. 保留 `AppShell.tsx` 的桌面侧栏/顶栏双布局和移动 Dock；**不再引入第三套导航**。
2. 管理后台一级导航继续维持：概览、节点、订阅、用户、运营、设置。
3. “节点”下：节点 / 来源 / 分组；“订阅”下：订阅 / 分享 / 订阅计划 / **转换配置**。
4. 单一页面标题、右侧主要动作；筛选与搜索同排；表格细线分隔，避免卡中卡。
5. 详情/编辑使用现有 `EditDrawer`，危险操作使用 `ConfirmDialog`，统一 `Toast`/`ErrorState`/`EmptyState`。
6. 复杂转换编辑器使用“基础/高级”切换，移动端预览放到独立页签，不在窄屏强塞左右分栏。
7. 每页保留一个主要 CTA，二级操作放到行菜单；批量工具仅选中后出现。
8. 状态文案优先清晰中文，专业格式名保留原文；错误必须有修复建议。

---

## 8. 建议 API（新增部分）

沿用现有 API 命名与鉴权中间件，具体路径在实现前与现有 routes 核对：

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/admin/conversion-profiles` | 配置列表 |
| POST | `/api/admin/conversion-profiles` | 创建草稿 |
| GET | `/api/admin/conversion-profiles/:id` | 配置详情/版本 |
| PATCH | `/api/admin/conversion-profiles/:id` | 更新草稿 |
| POST | `/api/admin/conversion-profiles/:id/validate` | 静态校验 |
| POST | `/api/admin/conversion-profiles/:id/preview` | 指定订阅与平台预览 |
| POST | `/api/admin/conversion-profiles/:id/publish` | 发布不可变版本 |
| POST | `/api/admin/conversion-profiles/:id/rollback` | 回滚到指定版本 |
| GET | `/api/admin/conversion-profiles/:id/usage` | 绑定订阅数与影响 |
| GET | `/api/admin/catalog/sync-runs` | 来源同步运行记录 |
| POST | `/api/admin/catalog/sources/:id/preview-diff` | 同步差异预览 |
| GET | `/api/admin/subscriptions/:id/diagnostics` | 订阅编译诊断 |

所有写接口要求管理员权限、Zod 输入验证、审计、幂等/冲突处理。预览接口禁止未授权读取其他用户订阅内容。

---

## 9. D1 数据结构建议

**先以 `migrations/0018_subscription_plans.sql` 为最新迁移基线核对。** 新表使用新编号，绝不修改已部署的历史迁移。

```sql
CREATE TABLE conversion_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('active','archived')),
  default_for_platform TEXT,
  published_version_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE conversion_profile_versions (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES conversion_profiles(id),
  version_number INTEGER NOT NULL,
  format TEXT NOT NULL,
  definition TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(profile_id, version_number)
);

CREATE TABLE conversion_bindings (
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('inherit','specific','base')),
  profile_id TEXT REFERENCES conversion_profiles(id),
  PRIMARY KEY(subscription_id, platform),
  CHECK ((mode='specific' AND profile_id IS NOT NULL)
      OR (mode!='specific' AND profile_id IS NULL))
);

CREATE TABLE catalog_sync_runs (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  status TEXT NOT NULL,
  added_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  removed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
```

注：此为**设计草案**，不是可直接上线的完整迁移。正式迁移需补齐外键策略、索引、profile 默认约束、版本引用约束、旧模板映射与回滚方案。草稿建议独立存储并设置乐观锁 `revision`。

---

## 10. 核心代码改造映射

| 现有文件/目录 | 开发任务 |
|---|---|
| `worker/catalog/remote.ts` | 同步元数据、退避、安全边界 |
| `worker/catalog/import-service.ts` | 稳定指纹、差异预览、覆盖规则 |
| `worker/catalog/groups.ts` | 动态筛选、影响分析、顺序保证 |
| `worker/catalog/{routes,schema,d1-repository}.ts` | 新字段、管理 API、迁移 |
| `worker/delivery/compiler.ts` | 统一转换编排、增量失效 |
| `worker/renderers/index.ts` | 拆分平台适配器、能力矩阵、诊断 |
| `worker/templates/*` | 旧 Mihomo 模板兼容/迁移 |
| `worker/public-subscriptions.ts` | 输出类型、授权、条件请求 |
| `worker/delivery/{plans,service,routes}.ts` | 生命周期、配置绑定、批量操作 |
| `worker/domains/platforms.ts` | 展示平台与实际能力统一 |
| `src/features/catalog/{Nodes,Sources,Groups}Page.tsx` | 节点/来源/分组体验 |
| `src/features/delivery/{Subscriptions,MySubscriptions}Page.tsx` | 管理与用户订阅 |
| `src/features/system/TemplatesSection.tsx` | 旧入口兼容跳转 |
| `src/app/navigation.ts` | 新增订阅二级页签 |
| `src/ui/*`、`src/styles/tokens.css` | 复用，不重建设计系统 |

建议新建 `worker/conversion/`：`schema.ts`、`profiles.ts`、`bindings.ts`、`validate.ts`、`compile.ts`、`adapters/`、`routes.ts`。避免继续把所有平台逻辑堆入 `worker/renderers/index.ts`。

---

## 11. 测试矩阵与发布门槛

### 必测路径

- 导入格式：URI、Base64、Mihomo、sing-box、Surge、Loon、Quantumult X、SIP008。
- 协议：SS/SS2022、SSR、VMess、VLESS、Trojan、Hysteria/Hysteria2、TUIC、WireGuard、AnyTLS 等；以目标平台能力为准。
- 节点变更：重命名、重复、来源消失、失败保留、组排除、手动排序。
- 订阅权限：未生效、过期、撤销、用户停用、计划换组、令牌轮换、并发请求。
- 转换：有效/无效规则、缺失策略目标、无兼容节点、旧模板绑定、配置回滚。
- 安全：SSRF、恶意 YAML 别名、超大文件、注入字段、Header 泄露、Token 泄露。
- UI：桌面两种布局、390/768/1440 视口、浅色/深色、键盘与焦点恢复、表单草稿保留。
- 性能：1/100/1,000/10,000 订阅、批量来源更新、同一时刻大量客户端拉取。

### 必须通过的门槛

`npm run check`、`npm test`、页面测试、`npm run build`、相关 Playwright 场景、D1 迁移与回滚演练、真实客户端导入验证。基准报告的既有测试通过记录不能替代新代码实跑。

---

## 12. 开发顺序与里程碑

| 阶段 | 优先级 | 交付物 | 完成标准 |
|---|---|---|---|
| A. 基线审计 | P0 | 状态机、能力矩阵、API/数据流清单 | 找出实际缺口，不重复开发 |
| B. 订阅闭环 | P0 | 状态一致、链接可靠、诊断与管理优化 | 用户可稳定导入并更新 |
| C. 来源与节点 | P0 | 同步差异、指纹、组预览、失败保留 | 来源变动不误删/乱序 |
| D. 转换 MVP | P1 | Mihomo 完整规则配置、模板继承、预览发布 | 规则模式可正确导入 |
| E. 多平台转换 | P1 | sing-box 完整配置；其他平台分级支持 | 兼容矩阵与实机验证 |
| F. 增量编译 | P1 | 依赖失效、任务化、缓存一致性 | 大批量更新不超时 |
| G. 高级运营 | P2 | 规则库、批量工具、统计 | 可维护、可审计 |
| H. 可选配额 | P2 | 上游流量/设备接入或明确不支持 | 不出现虚假额度承诺 |

### 每阶段提交要求

1. 独立 PR，先测试再改业务。
2. 不改现有 URL 和用户 token，除非安全性要求且提供迁移方案。
3. 数据库迁移向前兼容；旧模板和旧配置仍可用。
4. UI 遵循双布局、扁平结构，不引入第三套视觉规范。
5. 提供变更文件清单、API 示例、迁移/回滚、测试结果、截图。
6. 所有新功能都有“失败状态”，不是只做成功路径。

---

## 13. 最优先的 8 个开发工单

1. **CORE-01**：订阅状态统一与公共接口错误码、实时授权回归测试。
2. **CORE-02**：平台能力矩阵，明确节点订阅 vs 完整规则配置。
3. **CORE-03**：来源同步差异预览、失败保留与稳定指纹。
4. **CORE-04**：节点/分组实际输出预览与权限交集解释。
5. **CORE-05**：Mihomo 模板增强：`mode: rule`、策略组、规则引用与发布预览。
6. **CORE-06**：转换中心基础模型、版本、继承与旧模板兼容。
7. **CORE-07**：sing-box 原生完整配置编译与实机导入测试。
8. **CORE-08**：受影响订阅增量失效与批量编译任务化。

## 14. 不建议做的事情

- 不再开发一个与现有模板并列、互不兼容的“第二套附加配置”。
- 不把所有客户端都标成“支持完整分流”，先明确能力等级。
- 不在 Worker 中做不可信代理节点的 TCP/UDP 连通性测速承诺。
- 不根据订阅下载次数推断实际流量或设备数量。
- 不把来源 URL、敏感 Headers、完整 Token 输出到公开日志。
- 不为了 UI 改造重写所有业务页面或改变现有双布局。
- 不先做花哨统计和动画，优先保证订阅确实可用。

---

## 15. 交付验收定义

用户能从一个稳定订阅链接获得其**被授权**的节点；管理员可以从来源同步到节点分组，再到计划、订阅、规则配置，完成一次全链路操作；Mihomo 能正确导入完整规则配置；sing-box 在其支持版本内能导入原生配置；不支持的客户端清晰标明“仅节点”；来源故障不误删节点；停用或过期立即失效；每个失败都有可定位诊断；双布局与移动端交互保持一致。

**推荐实施策略：先把“订阅正确性 + 节点可靠性 + Mihomo 完整规则转换”做成稳定闭环，再扩展其他客户端。**
