# SubPanel 订阅 V2 P5 审计与实施方案

审计基线为本工作树 HEAD `5a592efbf7cb6b043c276a530fb7a2812f114f9a`。P5 范围按简报转述的 §11 和 §13；本树未定位到该设计原文。下文新增表、接口、错误码、数值上限均为拟议契约，待裁决后实施。更细粒度设备数／速率限制不在 P5 范围。

## 现状与接入边界

| 范围 | 本地证据与实施约束 |
|---|---|
| 历史演进 | [P0 现状](docs/subscription-v2-current-state.md)、[P1](REPORT_SUB_V2_P1.md)、[P2](REPORT_SUB_V2_P2.md)、[P3](REPORT_SUB_V2_P3.md)、[P4](REPORT_SUB_V2_P4.md) 记录历史交付。0021 的 `subscription_creation` 支持旧 `subscriptions` 创建；0022 的独立 `entitlement_templates`、`entitlement_template_versions`、`subscription_template_origins`、`subscription_nodes` 支持版本和直选。0023 的 `redemption_batches`、`redemption_codes`、`redemption_records` 与后续绑定兑换共存。P3 支持批次、一次性明文、HMAC 摘要、用次/流水/审计同批；详见报告。 |
| 当前套餐栈 | 0031 建 `plan_definitions`、`plan_node_groups`、`user_plans`、`subscription_tokens`、`redeem_codes`、`redemptions`、`legacy_subscription_routes`；0032 增组元数据；0033 导入模板、旧计划、绑定、聚合凭据及收据，部分导入收据无实例，月／年映射成秒仅是历史迁移；0034 增平台 renderer。套餐定义可编辑，`version` 是并发版本。实例强制有用户，状态为 active/paused/revoked，期限是毫秒。归档是定义字段，历史归档订阅在迁移时被排除。 |
| 两套入口 | [套餐兑换](docs/plan-redeem-api.md)、[管理](docs/plan-admin-api.md)、[用户](docs/plan-user-api.md) 与 `worker/app.ts`、`worker/plans/{routes,redeem,service,repository,entitlements,tokens}.ts` 对照。两个 `/api/me/.../redeem` 别名共用 `redeemForUser`，现在默认新建实例及 package token。新栈 `redeem_codes.batch_id` 是分组标识，现状没有对应批次表外键；`redemptions` 强制 `user_plan_id` 唯一及 `(user_id,request_id)` 唯一。旧 `/api/me/redemptions` 和 `/api/admin/redemption-batches` 走旧授权模板入口。P5 只给新栈发行新动作码，旧入口原样兼容；导入映射不得同时开启同一逻辑码的两处消费，切换前核对源与目标用次、额度和收据。|
| 交付／账号 | `worker/delivery/{plans,plan-routes,routes,lifecycle,compiler,bindings,unified-routes}.ts` 显示旧计划、绑定、手动和新解析路径并存。现有公开 `/sub/:token/:client?` 先由 `readAliasTarget` 解析 aggregate/package，再由套餐授权解析和渲染，授权检查早于 ETag；旧链接按 [P1 兼容契约](docs/subscription-v2-p1-compatibility.md) 验证。聚合 token 每用户一个活跃凭据，package token 每实例一个。拉取统计只计请求，`traffic-usage.ts` 的实际测量返回 null。`worker/accounts/{admin-routes,d1-repository}.ts` 对账号状态和存量实例做保护；新增成员/作业关系需纳入停用、软删和未来硬删的检查。 |
| 页面 | `src/app/router.tsx` 下 `/plans` 使用 `PlansPage`，`/delivery/redemptions` 使用 `RedeemCodesPage`，用户详情订阅标签使用 `UserPlansPanel`。 `/subscriptions` 使用 `MySubscriptionsPage`，个人中心 `MinePage` 通往 `/me/plans`、`/me/plans/:instanceId`（`MyPlansPage`、`MyPlanDetailPage`）；`RedeemPlanDialog` 已调新套餐兑换。订阅页仍可见旧 `PersonalRedemptions` 路径，P5 新码入口统一链接到新弹窗。 |

P1 约束贯穿五项。权益模板独立于旧 `plans`，模板版本与转换模板各自管理；计划撤销／归档只阻止新发放及本文建议的促销操作，已发有效实例继续授权。手动创建保留完整字段和显式节点配置，手动无计划按该配置解析；归属用户由新写路径校验。用户仍可有 0..N 个自己拥有的实例。后台沿用独立兑换码页面与轻量标签，复用表格、表单、抽屉和空白间距，采用 Linear 式信息密度和 Apple 式留白。

## 共用存储和 API 约定

新表默认主键 TEXT NOT NULL，FK 均 RESTRICT，业务时间为 UTC 毫秒 INTEGER，额度和时间校验整数、安全范围及上下限。历史 ISO 时间原样保留。新增索引需按预览、聚合和账务查询做本地计划检查。D1 是交易事实源，功能开关分开控制发行、写入和激活/授权读取。提交成功后再更新 UI/cache，读取不得以异步任务或缓存作为授权依据。

0035 先建立 P5 的版本固定引用：`p5_plan_snapshots(id TEXT PK, plan_id TEXT FK plan_definitions, definition_version INTEGER >0, template_version_id TEXT NULL FK entitlement_template_versions, config_json TEXT NOT NULL CHECK json_valid, created_at INTEGER NOT NULL)`，索引 `(plan_id,definition_version)`，发布后只追加不可变行，创建时以同一 DB 版本读取并校验定义、模板发布指针和权益配置。0035 给 `user_plans` 和 `redeem_codes` 各加可空 `p5_snapshot_id TEXT FK` 和引用索引。快照存授权组/直选节点、配额规格、时长单位和值及模板出处，解析组的现行目录成员；目录停用、删除和账号权限实时生效。模板来源必填模板版本 ID，普通套餐可空。接口和解析器先确认关联快照属于同一个 plan_id（事务守卫）；有码快照的新建实例继承同一快照。将旧 `inherit` 等契约限于存量兼容；新发行的新建码固定版本且无隐式动作切换。历史行缺快照先保持现有读取并列出对账，待确认原版本和额度后分批固定；无法证明原版本的标记为待对账，P5 相关动作拒绝，禁用按当前模板猜测回填。

0035 的 `p5_redeem_batches(id TEXT PK, plan_snapshot_id TEXT NOT NULL FK, purpose TEXT NOT NULL CHECK IN ('create','renew','traffic'), created_by TEXT NOT NULL FK users, created_at INTEGER NOT NULL, disabled_at INTEGER NULL)`，索引 `(purpose,created_at,id)`；`redeem_codes` 加 `p5_batch_id TEXT NULL FK` 和索引，保留既有 `batch_id`。增加 `p5_redemption_effects(redemption_id TEXT PK FK redemptions, target_id TEXT NOT NULL, user_id TEXT NOT NULL, purpose TEXT CHECK IN ('renew','traffic') NOT NULL, request_fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL, before_expiry INTEGER NULL, after_expiry INTEGER NULL)`，复合 FK `(target_id,user_id) → user_plans(id,user_id)`，索引 `(target_id,created_at)`。续期/流量的主收据 `redemptions.user_plan_id` 留 NULL，效果行保存目标，避免与实例唯一约束冲突；新建保持旧收据契约。管理流水用效果行补目标，为新建收据另存校验指纹（`redemptions.request_fingerprint TEXT NULL`），已迁入旧流水不补造。指纹以稳定的专用 HMAC 密钥计算，覆盖码、动作、目标和请求契约；不记录明文，跨签发密钥轮换仍能验证同请求。保留 P3 的 `REDEMPTION_HMAC_KEYS` 兼容；新栈密钥配置与旧码导入验收后统一审核。

用户使用 Cookie 会话和 Origin 防护，身份取 principal，管理员接口要求 admin，目标资源只按 owner 读取，外部目标统一 404。沿用错误 envelope 和既有 `CODE_INVALID` 等错误，新增错误只在有效码匹配动作且已验证归属后返回。管理员通过 `POST /api/admin/redeem-codes` 追加 `purpose` 及动作配置，沿用 1–100 码和每管理员 30 次/小时，返回 201、批次 ID、仅一次明文；列表与收据按 purpose 筛选，只展示末四位。拟加 `POST /api/admin/redeem-code-batches/:id/disable`，入参为空、204 幂等，沿用管理写限额，记批次停用审计。单码停用与批次停用只影响后续消费。

用户拟增 `POST /api/me/plans/redeem/preview`，输入 `{code}`，200 返回 purpose、固定权益摘要及本人候选实例；输入 `targetInstanceId` 时给预测结果，不占用次数。原两个确认别名扩展输入 `{code,idempotencyKey,targetInstanceId?}`，确认时在库内重新检查。预览与确认共用用户/IP/会话失败保护，用户窗口维持 30 次/10 分钟（重放计入请求限额），429 返回可重试时间。确认按新旧响应兼容，动作码首次 201 返回 `{purpose,instance,redemptionId,effect,replayed:false}`，相同重试 200 返回原收据/效果，动作码不透出 token；旧客户端遇到动作码没有目标时收到 `400 TARGET_REQUIRED`。收据按当时效果返回，实例摘要可按当前权限读取，同键更换码或目标 409。

并发以 `worker/plans/redeem.ts` 的条件扣次与 `D1.batch` 为基础。事务内核验码种、批次、码有效期、总/每账号用次、账号状态、快照、目标状态/版本及权限；条件写入零行必须以同批断言使事务失败。扣次、主收据、目标变更或新发放、效果及 `audit_logs` 同批提交。失败先查原请求收据，未成功且仅版本竞争才重读并有限重试；所有目标校验随重试重新执行。沿用每码签发额度；首版动作码推荐 `maxUses=perUserLimit=1`，同码双击和跨两个别名消费都靠库内约束。审计保存 actor、requestId、批次/码 ID（或尾码）、目标、动作及变更前后值。通用审计中间件去重，禁止记录码、token、指纹和用户提交的敏感正文。

## 1. 兑换续期 · 0035_p5_redemption_renewal.sql

- **模型与时长**。除共用表，`p5_redeem_batches` 加 `renew_months INTEGER NULL`，续期批次必须为正整数（拟 1–36），其他用途为空。与新建码同一字符格式与 HMAC 域，按固定批次 purpose 分开签发；`renew` 码只能延长其快照对应 plan_id 下明确选中的本人实例，保持目标原权益快照、`starts_at`、聚合及 package token。只接收有效有限期实例；自然月从提交时最新的原到期日向后算，调用 `shared/subscription-duration.ts#expiryFromDuration` 的 UTC 月底夹取，例如 1 月 31 日至 2 月末。每次按当前到期日独立计算及显示，不引入跨笔记忆的月底锚点。存量期限不重算，无用户旧记录无候选。
- **接口与提示**。沿用共用预览/确认，发码传 `{purpose:'renew',planId,renewMonths,...}`，效果返回旧/新到期日期。多份订阅要求明确确认某一 ID，一份可预选后确认。提交时到期（含等于当前时间）返回 `409 TARGET_EXPIRED`「这份套餐已到期，请选择仍有效的套餐」；暂停、撤销、待激活分别返回 `TARGET_PAUSED`、`TARGET_REVOKED`、`ACTIVATION_REQUIRED`，归档定义的本人实例返回 `TARGET_ARCHIVED` 并提示联系管理员，历史归档记录不可成为目标。永久实例 `TARGET_PERMANENT`、套餐/快照不匹配 `TARGET_INELIGIBLE`，均 409 且不扣次。管理员原秒数续期接口保持兼容，全部实例期限变更共享 version/CAS。两个不同续期码竞争同一实例时，后提交者从新的到期日再次计算；同码用次只扣一次。
- **界面与回滚**。兑换码页加「用途」筛选、自然月字段和收据日期。用户弹窗展示候选、原到期和预计到期，结果页展示实扣后日期，套餐详情刷新。风险是月底、同时管理改期或撤销。关闭续期签发和确认，保留已提交日期与收据、放弃尚未提交操作。纠错需独立授权、按最新版本核对后续账务再作有审计的补偿，禁止按旧日期批量覆写。

## 2. 流量包 · 0036_p5_traffic_grants.sql

- **模型**。 `p5_redeem_batches` 加 `traffic_bytes INTEGER NULL`，仅 traffic 有效且为正安全整数。 `p5_traffic_grants(id TEXT PK, redemption_id TEXT NOT NULL UNIQUE FK redemptions, instance_id TEXT NOT NULL, user_id TEXT NOT NULL, bytes INTEGER NOT NULL CHECK >0, granted_at INTEGER NOT NULL, revoked_at INTEGER NULL, revoked_by TEXT NULL FK users, revoke_reason TEXT NULL)`，复合实例/用户 FK，索引 `(instance_id,revoked_at)`。撤销字段同空或同有值，撤销时间不早于授予，授予事实不可改。授予时核验基础配额明确且有限，基础额度和所有有效 ledger 行求和（在事务内检查安全上限并串行化同实例修改）。快照中需明确 `quotaKind=finite|unlimited|unknown`，有限值用整数 bytes，旧可信 GB 按 1024³ 换算并核对可表示性；0 作为旧不限额，unknown 不推断。无用户旧订阅与无法考证额度的行排除。
- **生命周期**。每笔追加到指定实例，包随当前实例有效期结束，提前续期则包一并继续，暂停时保留且不可用，撤销或过期后不再计入有效额度；账本保留原额，无独立期限和未用量结转。实例过期后即使管理纠错恢复期限，首版建议不把已到期失效包带回有效总额，实施时由统一期限变更写路径锁定原到期时的结算状态（加 `closed_at INTEGER NULL`，索引计入 closed_at，读端实时按 expires_at 闭门，无须等待定时任务）。多个有效包可累加，每笔兑换唯一。
- **接口**。发码传 `{purpose:'traffic',planId,trafficBytes,...}`；确认只允许本人符合资格的有效且已激活实例，返回 `{grantId,addedBytes,quotaBytes}`，不限额／未知额度 `409 QUOTA_UNLIMITED/QUOTA_UNKNOWN`，溢出 `409 QUOTA_LIMIT`。数量和权限复用共用规则。管理员拟用 `POST /api/admin/traffic-grants/:id/revoke`，输入 `{reason,idempotencyKey}`，同键重放 200，返回 grant 状态，重复不同操作 409，未知 404，每管理员 30 次/10 分钟。撤销 SQL 和审计同批、同一实例串行化，原码不自动退次数。无退款结算入口；核准补发单独签码，收据中关联原流水。
- **界面与回滚**。后台兑换码页用 GB 输入并显示字节口径、流水与撤销确认；用户弹窗给出加额前后，套餐详情及订阅页展示总额度、加额明细和「该实例有效期内」。现状只支持额度展示，产品文案明确「额度记录」范围，无可核实的已用/剩余或用尽断流。若批准按实际用量销售，先接可归因计量、数据面执行和退款结算，再开放该模式。回滚停止新包与核销，保留读取和已承诺额度；经批准的个别撤销追加审计，回滚部署不批量扣额度。

## 3. 首次激活期限 · 0037_p5_first_activation.sql

- **模型与时钟**。批次加 `activation_window_seconds INTEGER NULL`，只允许新建批次，建议默认空、启用时 1 小时至 30 天。 `p5_instance_activations(instance_id TEXT PK, user_id TEXT NOT NULL, redemption_id TEXT NOT NULL UNIQUE FK redemptions, deadline_at INTEGER NOT NULL, activated_at INTEGER NULL, activation_request_id TEXT NULL, created_at INTEGER NOT NULL)`，复合实例/用户 FK，唯一 `(user_id,activation_request_id)`，待激活截止部分索引 `(deadline_at) WHERE activated_at IS NULL`，截止晚于创建、激活时间位于创建与截止之间且与请求键同空同有值。发放同批写行。建议创建时设置 `starts_at`、计算 `expires_at`，截止为服务器兑换成功时间加窗口并取有限订阅到期的较早者。到期边界为左闭右开。激活仅改变授权门槛，有效期从兑换时消耗。旧实例和默认新建码无门槛。
- **接口与状态**。用户本人 `POST /api/me/plans/:instanceId/activate` 输入 `{idempotencyKey}`，200 返回 `activatedAt,expiresAt,activationStatus`；错误 `404 INSTANCE_NOT_FOUND`、`409 ACTIVATION_EXPIRED/INSTANCE_UNAVAILABLE`、`429`。建议每用户 10 次/分钟，审计关联原收据和时间。事务锁定当前账号及实例、比较 deadline/expiry 和 activated_at，同行重试返回原时刻。用户显式点击，公开拉取无写入副作用；待激活无节点、不展示链接，package/aggregate、别名、节点、分享和 ETag 均使用共用门槛。待激活超时派生 `activationExpired` 且不可恢复，兑换码已消耗一次，剩余次数仍按原规则，允许管理员核准签新码并追溯原收据。受保护实例的原兑换接口仍返回实例，令牌省略，激活后通过本人详情领取既有实例凭据；常规旧响应不变。
- **界面与回滚**。兑换码页设置窗口并预览规则。用户领码后显示「待激活」、明确截止与订阅到期，个人中心与套餐详情提供操作，后台用户订阅标签显示原因和审计。风险是发放成功但客户端误认为能拉取及缓存绕过；检查 304、节点列表和逾期边界。停新窗口签发/兑换，保持已发门槛及激活端点直到存量结清；保留超时收据与拒绝授权，硬回退到不识别门槛的 Worker 会提前开放权限，禁止直接切换。

## 4. 模板批量分配 · 0038_p5_batch_assignments.sql

- **模型**。 `p5_assignment_jobs(id TEXT PK, actor_id TEXT NOT NULL FK users, snapshot_id TEXT NOT NULL FK p5_plan_snapshots, request_key TEXT NOT NULL, input_fingerprint TEXT NOT NULL, remark TEXT NULL, created_at INTEGER NOT NULL, state TEXT NOT NULL CHECK IN ('queued','running','completed','cancelled'), UNIQUE(actor_id,request_key))`，索引 `(state,created_at,id)`。`p5_assignment_items(job_id TEXT NOT NULL FK, user_id TEXT NOT NULL FK users, state TEXT NOT NULL CHECK IN ('queued','success','failed','cancelled'), instance_id TEXT NULL UNIQUE, error_code TEXT NULL, finished_at INTEGER NULL, PRIMARY KEY(job_id,user_id))`，复合实例/用户 FK，索引 `(job_id,state,user_id)`，成功必须绑定实例、失败必须有错误，终态记录时间。复用单用户发放构造和聚合凭据规则，补行级事务防重（现有单用户预查幂等不能单独保证并发），实例保持 `source=admin`、`source_id` 关联批次项，快照版本在接单时固定。每成功用户生成独立实例，在该行创建成功时起算；存量实例和手动入口原样保留。
- **接口**。管理员拟用 `POST /api/admin/plan-assignments/preview` 输入 `{planId,templateVersionId,userIds}`，200 返回候选、摘要和排除理由；`POST /api/admin/plan-assignments` 加 `idempotencyKey,remark`，202 返回 `{jobId,state}`，同键同请求 200，异文 409。 `GET /api/admin/plan-assignments/:id?limit&cursor` 返回计数和逐项状态；`POST .../:id/cancel` 取消排队项，200 返回当前状态。建议手选搜索结果内账户、去重后上限 100；项目级 5 批/10 分钟/管理员及同时 1 个运行批次，429 或 409，分页查询 60 次/分钟。非法输入 400，未授权模板版本 404／409。提交时冻结目标、版本和参数，未知账号作为预检输入错误返回，已禁用或执行间变更的账号独立失败，明细带 `USER_UNAVAILABLE/PLAN_NOT_ASSIGNABLE/ASSIGNMENT_CONFLICT`。按用户逐笔提交并继续，重启可重扫 queued；以项目行状态的原子抢占断言保护发放、package/aggregate 凭据、项目结果和审计同批。作业新建、逐项结果、收尾/取消均可追溯；取消与执行竞态以提交顺序为准。
- **界面与回滚**。`/plans` 套餐详情「用户」标签添加批量分配和结果入口，复用用户列表搜索和单人抽屉字段，个人中心只展示实际发出的套餐。线下先对 100 用户的配额、作业恢复和部分失败演练。停止接单、取消未提交项，已发保留；误分配经批准逐实例撤销并记原因，避免回退其他来源的套餐。

## 5. 共享订阅 · 0039_p5_subscription_memberships.sql

- **模型与权限**。建议主实例＋具名成员。 `p5_subscription_memberships(id TEXT PK, instance_id TEXT NOT NULL, owner_user_id TEXT NOT NULL, member_user_id TEXT NOT NULL FK users, status TEXT NOT NULL CHECK IN ('invited','active','removed','declined','expired'), invited_at INTEGER NOT NULL, invite_expires_at INTEGER NOT NULL, accepted_at INTEGER NULL, ended_at INTEGER NULL, version INTEGER NOT NULL CHECK >0)`，复合实例/owner FK，成员不等于 owner、邀请截止晚于邀请时间，终态必填 ended_at、active 必填 accepted_at；部分唯一 `(instance_id,member_user_id) WHERE status IN ('invited','active')`，索引 `(member_user_id,status)` 与 `(instance_id,status)`。建议 owner 仅可共享管理员许可的快照实例（给快照加 `sharing_allowed INTEGER NOT NULL DEFAULT 0 CHECK IN (0,1)`，新版本创建时设置，存量默认关）；管理员仅能查阅和应急移除。成员接受后可见本实例节点及自己的链接，不能编辑、续期、加额、再分享、看 owner 或其他成员凭据。挂起邀请用具名用户校验并在截止后处理终态。
- **凭据与授权**。 `p5_membership_tokens(id TEXT PK, membership_id TEXT NOT NULL FK, token_digest TEXT NOT NULL UNIQUE, token_ciphertext TEXT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER NULL)`，每 membership 仅一个有效 token 的部分唯一索引，摘要复用现有 43 字符编码校验；跨 token 表及历史别名做统一唯一性守卫。成员链接独立，沿用 `/sub/:token/:client?` 路由和渲染格式，解析为明确成员 scope，仅取主实例的固定权益，不纳入成员本人 aggregate 或套餐计数；owner 的 aggregate/package 保持原语义。公开拉取及 304 事先核验两账号、成员凭据、关系和主实例，包括暂停、期限、撤销、激活及实时目录限制。移除、成员退出、实例撤销时同步阻断成员链接并撤销相关凭据；到期实时阻断，暂停时停止授权，恢复时仅恢复仍有效关系。再次邀请创建新关系/凭据，owner 轮换不分发其 token。旧 `/s` 分享与新共有成员独立；上线前核查原分享、直接节点输出及已缓存节点配置的数据面影响。
- **流量归属和上线门槛**。建议 owner 配额池，成员流量归入同一实例，按成员凭据归因统计；含有效流量包，额度耗尽参与者新流量统一拒绝（含 owner），无优先级。须验证数据面提供 per-instance/per-member 可撤销凭据、可信字节计数、并发总额执行及误差/断流边界；token 只控制订阅文档，不能撤回已下载配置。owner 的聚合输出也必须能在数据面识别该实例和成员边界；同节点多套餐不能凭节点名归因。生产首版推荐在上述条件通过前关闭共享发行，上线验收包括已获取配置的成员移除、计量缺失及耗尽。若选择改为子配额，需重新裁决分配、归还及耗尽顺序后设计。
- **接口**。拟 `GET/POST /api/me/plans/:instanceId/members` 给 owner（列表 200；发邀 `{memberUserId,idempotencyKey}` 201，建议应用内邀请，7 天有效，合计 5 个有效/待接受成员）；`GET /api/me/shared-plans` 返回本人收到与已接受关系和最小套餐摘要。`POST /api/me/shared-plans/:membershipId/accept`、`.../decline`、`.../leave` 给目标成员，输入幂等键；`POST .../subscription-link` 给有效成员，返回本人链接，禁止缓存；owner `DELETE /api/me/plans/:instanceId/members/:membershipId`，管理员 `DELETE /api/admin/user-plans/:instanceId/members/:membershipId` 带原因。接受/移除 200 返回状态，版本竞争、满员、重复邀请、过期或不可共享为相应 409，越权目标 404，限流 429（变更每账号 10 次/分钟，公开复用 token 与账号拉取限额）。关系状态、成员 token 失效、请求幂等记录与审计同批；拟 `p5_membership_requests(actor_id TEXT FK users, request_key TEXT, membership_id TEXT FK, action TEXT, fingerprint TEXT, result_json TEXT CHECK json_valid, created_at INTEGER, PRIMARY KEY(actor_id,request_key))`，以上列均必填，结果只存无密钥状态。可靠的数据面撤销需单独确认执行回执与失败重试，失败时状态呈现待撤销直至验收。
- **界面与回滚**。套餐详情增加 owner「成员」区，个人中心套餐列表独立「受邀／共享给我」区域，后台用户订阅页显示成员及审计。禁新邀和领链时保留成员管理及拒绝已移除关系的读取。终止共享时先落实数据面失效及计量结清，再停用成员链接和服务；保留主实例、已发凭据历史及审计，勿全库恢复覆盖后续授权。

## 依赖顺序、冲突点与交付门槛

```text
退役 A / templates 合同确认 → 0035 固定快照、兑换事务和续期
                               → 0036 流量赠额账本
                               → 0037 激活门槛
                               → 0038 批量模板分配
                               → 0039 共享关系与授权
```

编号按本地顶层最高 0034 顺延（另有 `migrations/down/`）。0036/0037 复用 0035 批次、收据和目标校验，激活进入共享前必须进入所有授权读路径。0038 依赖固定模板版本与发放服务，业务上可与 0036/0037 的开发并行，SQL 仍按序。0039 依赖固定权益、统一激活及流量归属，数据面是额外上线门槛。

1. **无用户旧订阅**。按简报 A_BLOCKED，旧 CRUD 允许 null owner 而 `user_plans.user_id NOT NULL`。续期/加额只消费绑定本人实例，批量只认存在的账号。保留旧记录与兼容链路等待退役线裁决；若要迁移需业主批准明确归属、权限和 alias 映射，并用独立对账覆盖，P5 不虚构用户。
2. **绑定版本及 token 重置**。 `unified-routes.ts` 的管理 `/users/:id/template-bindings` 仍依赖旧 `readUserAccess`，重置分支也有旧 revision 读写。绑定版本兼容修复超出退役 A 授权范围，模板绑定列表和可能 409 的重置依赖集成切换。P5 接新实例读模型，不以旧列表为候选真值，不调用旧重置完成发放/激活/共享。若共享详情复用原重置 UI 或改聚合展示，等切换后以 plan-only 用户及历史 alias 回归复核。
3. **templates 线**。按简报该线未落盘。0035 快照引用、发码、0038 版本选择界面与 0039 模板许可都依赖其模板 CRUD、不可变版本发布/归档、删除保护与绑定合同。落盘后复核版本 FK、私有模板授权、同一快照的解析和 0033 导入语义。发现定案冲突时暂停相应实现，交 Roye 裁决。

## 迁移、验收与回滚纪律

未来实施先在离线生产形状副本演练并对账，集成方按授权先备份，确认 `d1_migrations` 为空，逐一审批并单文件执行，禁止 `migrations apply --remote`。逐文件核对列、索引、FK、快照引用、旧 token/alias/收据映射及余额，失败先检查前次执行落点，再生成只补缺项的文件。迁移默认加法，无自动删表、清数据、轮换旧 token，旧字段清理单独审批。按最小灰度部署兼容读取，再开写入。回滚优先关入口并保留识别状态的兼容 Worker 和新增表。已续期保留新到期，已加额保留账本和额度；任何业务补偿都另立审计记录，基于当前事实核准，不以重置数据库恢复业务状态。

实施验收覆盖默认新建、旧 URL/平台别名与 ETag、手动无计划节点、定义归档后存量继续授权、固定版本、月底及闰年、同码多请求、双码同实例、重放跨路由、同键异请求、扣次/审计失败整批回滚、激活临界时刻及聚合隔离、批量并发与中断重启、成员退出/移除/超额和旧客户端。队列、限流和 D1 效果须在本地副本验证后方能排生产。

本次只读代码与文档审计。工作树无 `node_modules`，PATH 无 Wrangler、TypeScript、Oxlint，跳过 `wrangler types --check`、`tsc --noEmit`（app、node、worker）与无缓存 Oxlint，未安装依赖。未运行 Vitest、D1 检查/迁移或部署，未验证生产态与其他线工作树。

## 待裁决清单

| 事项 | 推荐与理由 |
|---|---|
| 续期资格与并发月底 | 只开已激活有限期有效套餐，固定用途码，按最新原到期逐次 UTC 自然月夹取。能保留已付有效期，用户可明确选目标和确认日期。 |
| 流量包上线及退款 | 先以有限配额实例的额度记录交付并明确展示能力；涉及实际用量销售则由计量与执行验收解锁。流量包随实例，纠错撤销、补发分别审计。 |
| 首激活起算与失效 | 从兑换成功起算窗口和订阅有效期，显式激活，超时保留已消费记录，仅人工核准补发。符合服务端起算既定规则，降低公开拉取触发误激活。 |
| 批量来源、上限和失败 | 先后台手选最多 100 人、固定模板版本、逐条结果。可回查与重试，组/标签和 CSV 待单独明确输入与隐私规则。 |
| 共享权限、配额模型与发布 | 允许 owner 对管理员许可的主实例邀具名成员，归入 owner 配额池，统一耗尽保护。数据面验收通过前保持发行关闭，避免承诺无法执行的撤销与配额。 |
| 退役及历史版本 | 业务方裁定无 owner 记录归属与兼容，templates 线确认版本合同；缺原版证据的历史行留待裁决而不进入 P5 可操作集合。 |

P5_PLAN_DONE
