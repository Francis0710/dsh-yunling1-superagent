# SuperAgent 插件 · 总体设计大纲

> 版本：v0.8-draft ｜ 日期：2026-12-03 ｜ 状态：M1–M8 已实现并在本机（Win x64 · DSH 0.2.2-rc.5）实机验收｜ v0.2 补附录 C 八问决议 + §19/§20 投影与派发契约；v0.3 增 §21 开源用户问题对策（43 条 → D1–D25）；**v0.4 对运行时 `DSH 0.2.2-rc.5`（app.asar 源码）逐条复核，修订 9 项关键断言（附录 D），并补 M0 实机验证清单（`M0-VERIFY.md`）；v0.5 用 `m0-probe` 探针跑完 M0 五项，结果见附录 D.3，据此定稿 meta.gate / 超时 / 崩溃恢复三处细节**；v0.6 增 §19.8 子代理在场视图（多光标演示每个子代理在干什么）；v0.7 回填 M1–M7 落地与实机结论（附录 D.6），presence 通道改为认证 fetch 路由
> 参考项目：`deepseek-ai/dsh-superagent-prototype`
> 形态：**DSH 薄插件**（bundle + preset + tools + sessionProjections + 文件工件），非独立运行时
> 工作目录：仓库根目录（本设计在本地工作目录成稿）

---

## 0. 导读

本大纲把前期讨论的全部共识固化为可实施的设计：三步走编排（企划→执行→验收）、人控主会话、子会话分工、模型预审 + 人终验、免配置跨模型审核。漏洞清单 H1–H21 逐条落到强制层与实现位置（§7）。

**v0.2 深化**：§19（投影与事件映射）+ §20（子代理派发契约）把薄插件核心落到 DSH 真实 seam（源码实证，附录 A）；§5 工件 schema / §6 工具签名 / §8 预算 / §9 reviewer 路由 / §10 隔离与附录 C 决议对齐。

阅读顺序建议：§1 定位 → §3 状态机 → **§19 投影与事件映射 → §20 派发契约**（实现核心）→ §5 工件 → §6 工具面 → §7 硬约束映射 → §9 reviewer 路由 → §15 MVP 边界 → §17 路线图。

**核心原则（贯穿全文）：能硬约束绝不放 prompt。** 强制力从高到低：schema 校验 > 状态机闸门 > 工具守卫（`tools.guard`）> host 计时/计数 > prompt 软行为。prompt 只兜底无法硬化的软行为。

---

## 1. 定位与设计哲学

### 1.1 一句话定位

把"企划→执行→验收"编排成一个**由人控制主会话、子会话分工执行、模型预审过滤 + 人终验裁决**的可审计流程插件。主会话只路由与决策，技术活全部派子会话。

**形态边界（v0.3 明确）**：本插件是 DSH 的编排层，不是独立 CLI/CI 工具；DSH 提供安装、模型路由、沙箱与审批。没有 DSH 的环境无法使用（§21 D1/D24）。

### 1.2 五条哲学

1. **注意力经济**：人只在 3 个触点被打扰（批准计划 / 阻塞提问 / 终验），其余静默；模型预审不打扰人。
2. **会话日志是唯一事实来源**：插件状态是从 committed session events 派生的缓存（`sessionProjections`），fork/resume/replay 都从日志重建。插件不自建第二事实源。
3. **能硬约束绝不放 prompt**：见 §7 分层。
4. **主会话只路由决策**：`tools.restrict()` 裁掉重活工具，prompt 节声明"只路由决策"；主会话永远留上下文余量（H10）。
5. **验收是三层证据链**：integrator 客观证据 → reviewer 逐项判定 → 人验收卡片裁决；不是单一裁判（H11/H19）。

### 1.3 薄 vs 厚（已决策：MVP 薄）

| 维度 | 薄插件（MVP 选此） | 厚运行时（参考项目形态） |
|---|---|---|
| 主会话 | 就是用户聊天的 DSH 会话 + preset + tools | 自管 Session |
| 状态 | `sessionProjections` 从日志派生 + 工件落文件 | SQLite + Effects 队列 |
| 生命周期 | 会话关 / 进程重启 → 编排即停（可恢复） | 跨会话跨重启常驻 |
| 驱动 | 人在主会话驱动 | 外部事件驱动 + 面板 |
| 规模 | ~1–2k 行 | 1 万行起 |

**转厚触发条件**（满足任一才考虑）：① 监听外部事件自动开工；② 关会话后继续跑；③ 一个面板管多项目。

**薄→厚平滑迁移**：状态转移写纯函数、工件落结构化文件，将来原样搬进厚运行时，不重写领域逻辑。

---

## 2. 架构总览

### 2.1 组件

```
┌─ Host 插件 superagent-core ──────────────────────────────┐
│  · 状态机投影 (sessionProjections)                        │
│  · 台账 ledger + 槽位计数器                               │
│  · 调度守卫 (readyTasks / 状态闸门 / 预算)                │
│  · 工具注册 (defineTool) + 人-only 操作                   │
│  · reviewer 路由发现 (llm.listProviders/listModels)       │
│  · 持久化 (.superagent/ 工件) + 恢复                      │
│  · notify 白名单                                          │
└──────────────────────────────────────────────────────────┘
┌─ Preset superagent-lead（主会话）────────────────────────┐
│  persona + tools.restrict(裁重活) + systemPrompt.section  │
└──────────────────────────────────────────────────────────┘
┌─ Preset superagent-worker / integrator / reviewer ───────┐
│  按角色最小授权 scoped tools + persona + prompt 节        │
└──────────────────────────────────────────────────────────┘
┌─ 工件层 .superagent/ ────────────────────────────────────┐
│  plan-vN.json · reports/ · ledger 快照 · acceptance/      │
└──────────────────────────────────────────────────────────┘
┌─ 可选复用 dsh-agent-team 任务板（H5 DAG）────────────────┐
│  仅任务依赖/ownership；隔离/验收/路由仍自建               │
└──────────────────────────────────────────────────────────┘
```

### 2.2 数据流

```
人 → 主会话(lead) → plan_submit → [人 plan_approve] → dispatch 派发 worker(delivery:'parent')
   → 原生 settlement(task_report) 入 lead 日志 + 唤醒 → integrator(客观检查) → reviewer(模型预审)
   → [人 accept 终验] → Done
```

### 2.3 放置原则（compositions.md）

- **Host 插件**供共享服务：状态机 / 台账 / 路由发现 / 存储 / 调度。被 Host 消费的服务放 Host 配置。
- **Preset 插件**供 scoped 贡献：角色 tools / persona / prompt 节 / 策略。
- `scope` 控制贡献与事件可见性；`isolate` 控制服务实例。preset 内供服务的插件须把 provider 与所有 consumer 隔离在同一 realm。
- 可调值放插件 `Config`，用户在 `cordis.patch.yml` 改；用户 patch 层跨升级存活。

---

## 3. 领域模型与状态机

### 3.1 核心概念

| 概念 | 含义 | 工件 |
|---|---|---|
| Plan | 冻结的任务计划（版本化） | `plan-vN.json` |
| Task | 计划内一个可派发单元 | plan 内嵌 |
| Report | worker 结构化回执 | `reports/task-<id>.json` |
| Integration | 合并 + 全量客观检查 | `reports/integration.json` |
| Review | reviewer 逐项判定 | `reports/review.json` |
| Acceptance | 人终验裁决 | `acceptance/card-<id>.json` |
| Ledger | 台账（状态/槽位/预算/reworkCount） | 投影 + 快照 |

### 3.2 状态机

```
Draft → Planning → PlanReady ─[人批准]→ Executing → Integrating
                                          ↑              │
                                          │              ▼
                                       Rework ←── ModelReview ─[过]→ HumanAccept ─[人过]→ Done
                                          │              │
                                          │           [不过]→ Rework(只重做未过任务)
                                          │
                              reworkCount≥2 → 升级给人(继续+1轮 / dropped / 改标准走 replan)
                              人否决 → Rework(带人的反馈)
                              replan → plan vN+1 diff + 暂停受影响任务 + 人批准
```

### 3.3 转移表（守卫 / 触发者）

| 从 → 到 | 守卫条件 | 触发者 |
|---|---|---|
| Draft→Planning | 人发起企划 | 人/lead |
| Planning→PlanReady | `plan_submit` schema 校验通过 + 无环 | 模型 |
| PlanReady→Executing | **`plan_approve` 已记录**（人-only） | 人 |
| Executing→Integrating | 所有 ready 任务 report 校验通过 | host 调度 |
| Integrating→ModelReview | integration report 绿（客观检查全过） | host |
| ModelReview→HumanAccept | review 逐项判定全过 | host |
| ModelReview→Rework | 存在未过项 | host |
| HumanAccept→Done | 人裁决全过（写台账） | 人 |
| HumanAccept→Rework | 人否决（带反馈） | 人 |
| Rework→Integrating | 未过任务重做完成 | host |
| 任意→Paused | 人 pause（停派发、不打断在跑 turn） | 人 |
| Executing→Replanning | 人 replan / 改标准 | 人 |

**硬闸门**：非 `Approved` 拒派（H3）；无绿 integration 进不了 ModelReview（H12，人可跳过但卡片标"未做集成验证"）；reworkCount≥2 停循环升级（H20）。

### 3.4 状态投影

> 详规见 **§19**（投影定义 / 状态形状 / 事件→折叠映射 / 载体决策 / 恢复）。

- `sessionProjections` key `superagent`，`stateVersion: 1`，纯 `apply(state, event)`，忽略的事件返回同引用（照 `subagentTimingProjectionDefinition` 范式）。
- 状态 plain JSON；字段/折叠语义变更时 bump `stateVersion`。
- 读 `stateOf()`；`view()` 值不变返回同引用抑制发布。
- **不 append 新事件类型**（practices.md）：从现有事件派生——子回执经**原生 settlement `user/message`（`source.kind='subagent-settled'`）**折叠，编排工具经 `tool/result.meta` 折叠（§19.4 两类载体）；插件数据放 storage service / 文件工件。（v0.4：平台确有 `Session.appendPluginRecord()`，但文档限定 `packages/experimental/` 生产代码调用、record 标 ignorable、格式迁移仅 best-effort → 生产插件不依赖，见附录 D-6。）

---

## 4. 角色与授权

| 角色 | 上下文 | 工具授权 | 可写范围 | 并发槽 | 预算 |
|---|---|---|---|---|---|
| lead（主会话） | 用户会话 | 路由/决策工具；`tools.restrict` 裁重活 | 不直接写代码 | 1（常驻） | 永远留余量 |
| worker | 独立新子会话 | 按 `task.kind` 最小授权 | `allowedPaths` 内（guard） | write:3 / read:6 | maxTurns/maxWallClock/tokenCap |
| integrator | 独立新子会话 | 写合并目标 + 跑全量客观检查 | 合并目标 | 1（串行） | 同上 |
| reviewer | **独立新子会话（非 fork）** | 纯只读 | 无 | 1（串行） | 同上 |

- worker 按 `task.kind`（code/doc/research/design）授权不同工具集（H18）。
- integrator 只做客观检查（build/test/lint），**不做主观判断**。
- reviewer 输入 = 冻结标准 + 客观证据 + 产物，**剔除 worker 叙事**；对抗 framing"找拒绝理由"（H19）。
- 每角色一个 preset，最小授权（H17）。

---

## 5. 工件 Schema（zod 示意）

> 以下为设计示意，实现时以 schemastery/zod 落地并在工具边界校验。

### 5.1 plan-vN.json（H1/H2）

```ts
const Task = z.object({
  id: z.string(),
  title: z.string().max(120),                   // 卡片/台账一行
  brief: z.string().max(1200),                  // 自包含需求（H1：不依赖 lead 叙事）
  kind: z.enum(['code', 'doc', 'research', 'design', 'data']),
  serves: z.array(z.string()).default([]),      // 对应 brief 验收场景 id（覆盖矩阵）
  deps: z.array(z.string()).default([]),        // DAG，环检测
  allowedPaths: z.array(z.string()),            // 写隔离边界（相对 workspace.root）
  acceptance: z.array(z.string()).min(1),       // 冻结验收标准（优先可机器判定）
  evidenceRequired: z.array(z.string()),        // kind→证据映射
  budget: z.object({ maxTurns: z.number(), maxWallClockMs: z.number(), tokenCap: z.number() }),
  resourceClass: z.enum(['write', 'read']),
  risk: z.enum(['normal', 'high']).default('normal'),  // high→双审
  writeExclusive: z.boolean().default(false),   // lockfile/生成物：仅 integrator 可写
})
const Plan = z.object({
  version: z.number(),                          // vN
  hash: z.string(),                             // host 对 canonical JSON 计算
  briefHash: z.string(),                        // 绑需求基线（P0-1）
  objective: z.string().max(2000),
  nonGoals: z.array(z.string()).default([]),
  constraints: z.array(z.string()).default([]),
  scenarios: z.array(z.object({ id: z.string(), statement: z.string() })).min(1),
  tasks: z.array(Task).min(1).max(24),
  projectChecks: z.array(z.string()).default([]), // 终验端到端检查（D16）
})
```

> **规模硬限（D8）**：canonical JSON ≤ 48KB、任务 ≤ 24、单任务 brief ≤ 1200 字；超限返回 `SA-E06` + 缩减建议，**不截断任务**。`hash` 由 host 计算并写回，模型传入值仅作交叉校验。

### 5.2 task_report（H7 · worker 的 outputSchema）

> 此 schema 作 `startActivation({outputSchema})` 传给 worker；worker **MUST 经原生 `structured_output` 提交**（§20.2），成功 → `SubagentResult.structured`。**usage 不由 worker 自报**（不可信），host 在 settlement 折叠时从 `subagentTiming` + `assistant/message.usage` 实测填入（§20.4）。

```ts
// worker 提交部分（outputSchema）
const TaskReport = z.object({
  taskId: z.string(),
  attemptId: z.string(),                        // host 派发时生成，幂等结算键（P0-4）
  planVersion: z.number(),                      // 过期标"依据过期计划"，不得进验收
  status: z.enum(['done', 'blocked', 'failed']),
  blockedKind: z.enum(['permission','workspace','dependency','ambiguous','checks-failed','timeout','other']).optional(),
  changedFiles: z.array(z.string()),
  evidence: z.array(z.object({ kind: z.string(), ref: z.string() })),
  blockers: z.array(z.string()),
  summary: z.string().max(2000),                // bounded 自述，仅供人看，不进状态判定
  interfaceChanges: z.array(z.string()).default([]),
  noChecksNote: z.string().optional(),          // 仓库无可发现检查命令时显式声明（D6）
})
// host settlement 折叠时增补（非 worker 自报）
const RecordedReport = TaskReport.extend({
  usage: z.object({ turns: z.number(), wallClockMs: z.number(), tokens: z.number() }),
  stopReason: z.enum(['completed','aborted','error','max-tokens','refusal']),
  childId: z.string(),
  contaminated: z.boolean(),                    // 子会话收到人的输入（D11）
})
```

### 5.3 integration_report（H12）

```ts
const IntegrationReport = z.object({
  mergedTasks: z.array(z.string()),
  objectiveChecks: z.array(z.object({ name: z.string(), pass: z.boolean(), log: z.string() })),
  green: z.boolean(),                           // 全过才 green
})
```

### 5.4 review_report（H19/H21 · reviewer 的 outputSchema，与 C.1 一致）

```ts
// reviewer 只提交判定；路由/家族/模式由 host 盖戳（P1-7）
const ReviewReport = z.object({
  items: z.array(z.object({
    taskId: z.string(),
    criterionId: z.string(),                    // 逐项对冻结标准
    reasoning: z.string(),                      // 先推理
    verdict: z.enum(['pass','fail','insufficient-evidence']),
    evidenceRefs: z.array(z.string()),
  })),
  missingEvidence: z.array(z.string()),
})
// host 折叠时增补 RecordedReview：{ reviewerRoute, family, crossFamily, failOnly, mode, schemaVersion, stampedAt }
```

### 5.5 acceptance_card（H11/H13）

```ts
const AcceptanceCard = z.object({
  scope: z.enum(['task', 'wave', 'project']),   // 默认 wave（D16）
  taskIds: z.array(z.string()),
  criteria: z.array(z.string()),                // 冻结标准
  evidenceLinks: z.array(z.string()),           // workspace 相对路径，可点击
  prefilledVerdict: z.enum(['pass', 'fail', 'mixed']),
  humanVerdict: z.enum(['pass', 'rework', 'dropped']).nullable(),
  flags: z.array(z.enum(['同模型预审','预审缺失','未做集成验证','预审偏松','子会话被人插话','无检查命令','存在阻塞项'])),
  warnings: z.array(z.string()).default([]),    // 全绿但项目 smoke 未过等（D16）
})
```

### 5.6 ledger

投影态：每任务一行 `{id, state, planVersion, reworkCount, slot, usage, reviewerRoute}`；槽位计数器 `{write, read}`；人推翻预审比率（近 10 次 >20% 标"预审偏松"，按 reviewer 模型维度统计）。

### 5.7 状态载体（投影折叠源，§19.3/§19.4）

> 编排态从 lead 日志派生，两类载体：① **插件编排工具的 `tool/result.meta`**（host authored，`isJsonValue` 可序列化，`Session.append` 校验、replay 复现）；② **原生 settlement `user/message`**（`source.kind='subagent-settled'`，运行时 authored，模型不能伪造）。**无自造 intake 记录工具**——子回执经原生 settlement 入日志（§19.4）。

```ts
// ① 插件编排工具 tool/result.meta（host authored）
// plan_submit.meta
{ version: number, hash: string, taskIds: string[] }
// dispatch.meta
{ dispatched: string[], queued: string[], rejected: {id,reason}[] }
// integrate.meta / review_dispatch.meta
{ childId: string, target?: string, reviewerRoute?: string, crossFamily?: boolean }
// host gate 的唯一 durable 记录 = tool/result.meta.gate（v0.4：不再假设回答会写成 user/message）
{ gate: { questionId, kind: 'plan-review'|'approval', selectedIds, answers, planHash, decidedAt } }

// ② 原生 settlement user/message（运行时 authored，投影折叠）
// source: SubagentSettledMessageSource
{ kind:'subagent-settled', form:'notice', summary:string,
  stopReason?:SubagentStopReason, senderSessionId:SessionId }
// content 文本块含：`Structured result: ${JSON.stringify(SubagentResult.structured)}`
//   → 投影判定顺序（v0.4）：① `source.kind === 'subagent-settled'` 类型守卫（版本稳定，首选）
//     ② 取最后一个 `Structured result: ` 开头的文本块 JSON.parse（仅兜底，格式漂移不致命）
//     ③ TaskReport/IntegrationReport/ReviewReport schema 校验；任一失败 → blocked，绝不静默 pass
//   → 完整 payload 另写 .superagent/reports/task-X.json（host 侧从 activation.result.structured）
```

---

## 6. 工具面

### 6.1 模型可见工具（defineTool，lead  scope）

> 与 §19.4/§19.6 一致：**模型发起动作，host + 运行时 authored 状态**。worker/integrator/reviewer 的结构化回执经**原生 `structured_output`**（子 scope，§20.2）+ **原生 settlement notice**（`delivery:'parent'`，自动入 lead 日志，§19.4）——**lead 无需 intake 记录工具**，投影直接折叠 settlement。lead 工具只负责"发起"（提交计划/派发/派集成/派预审/读台账）。

| 工具 | 作用 | 关键守卫 / meta |
|---|---|---|
| `plan_submit` | lead 提交计划（含 host 闸门） | schema 校验 + 环检测 + 规模上限；**execute 内调 `ctx.userQuestions.ask`（plan-review intent）**；host authored `meta{version,hash,taskIds,gate}`；写 plan-vN.json |
| `plan_amend` | lead 差量改计划 | 生成 vN+1 diff；旧 report 标过期；需人批准 |
| `dispatch` | lead 派发 ready 任务 | host 校验 phase===Executing + 槽位 + readyTasks(DAG)；`startActivation(delivery:'parent')`；`meta{dispatched,queued,rejected}` |
| `integrate` | lead 派 integrator | 写合并目标 + 全量客观检查；`startActivation(delivery:'parent')`；settlement 折叠 green/report |
| `review_dispatch` | lead 派 reviewer | host 侧路由发现（§9）；纯只读跨模型子会话；`delivery:'parent'`；settlement 折叠 review |
| `request_acceptance` | lead 请求人终验 | phase∈{HumanAccept,Rework} 才可；execute 内 host 闸门（detail=验收清单+证据）；只接收 `{scope,taskIds?}`，**不接收 verdict** |
| `ledger_view` | lead 读台账摘要 | bounded：每任务一行，原始输出留子会话/工件 |
| `superagent_doctor` | 只读预检（lead-only） | 检查 DSH 版本/preset/profile/模型能力/git/sandbox/reviewer 路由/闸门模式/锁；返回 `{ok, checks[], fixes[]}`；不写文件（§21 D1–D5） |
| `superagent_export` | 导出可分享工件包（lead-only） | 默认脱敏（绝对路径/密钥模式）；写 `.superagent/exports/<ts>/`；不执行外部命令（§21 D17/D19） |

> 子回执（worker/integrator/reviewer）**不是 lead 工具**：经原生 settlement `user/message`（`source.kind='subagent-settled'`）入 lead 日志，投影折叠（§19.3/§19.4）。lead 被 followup 自动唤醒后读 bounded notice 做路由决策。

### 6.2 人-only 操作（**不暴露给模型**）

| 操作 | 入口 | 语义 |
|---|---|---|
| `plan_approve` | host 闸门（`plan_submit` 的 execute 内 `ctx.userQuestions.ask`） | PlanReady→Executing 唯一闸门；超时/abort=拒绝（D7） |
| `accept` | host 闸门（`request_acceptance` 的 execute 内 ask） | 写台账才 Done；pass/rework/dropped；支持按波聚合（D16） |
| `pause` | `/superagent pause`（`ctx.commands`） | 停派发、不打断在跑 turn、deadline 顺延、持久化跨重启；命令自带 `command/run`+`command/done` 审计（v0.4） |
| `stop_task` | `/superagent stop [id\|all]` | `ctx.subagents.interrupt(childId,{kind:'user'})` + 撤授权标 stopped、不重试 |
| `replan` | `/superagent replan` | plan vN+1 + 暂停受影响任务 + 人批准 |
| 捎话 | `/superagent tell <id> <msg>`（→ `ctx.subagents.sendMessage`） | 记 Input，不打断 |

> **v0.3 修订（D7）**：模型面向 `ask_user_question` 的 schema 只映射 `id/question/header/options/multi_select`（`dsh-tool-ask-user/src/index.ts:100-110`），会丢弃 `detail`/`intent`；因此人闸门由 **host 在工具 execute 内直接调 `ctx.userQuestions.ask()`** 发起（`intent.kind='plan-review'`/`'approval'` + `detail` + `source`），模型既不能跳过也不能改写。`ask_user_question` 仅留给普通提问；worker/integrator/reviewer preset 不授予。
>
> **v0.4 修订（闸门记录载体）**：`ask()` 的答案只经 Promise 返回——live 请求由客户端 `answerQuestion()` 走 waterfall（`createWaterfallRequest`）直接 resolve，**不写 `user-question-reply` 消息**；只有 projection 里可作答的 `ask_user_question` 调用才由 `remote.userQuestions.answer()` 写消息（`publishContinuedQuestions`），插件自造提问不在其中。故闸门权威记录一律由插件写 `tool/result.meta.gate`；重启后"有 tool/call 无 tool/result"= 闸门未完成 → `blocked` 要人重问。
>
> **v0.5 实测（M0 ①②④，见附录 D.3）**：meta 落在 `tool/result` **事件级 `data.meta`**（不是 `message.meta`）；`output.presentationMeta` 必须返回 **lossless JSON**——含 `undefined` 字段会被平台直接判为 `output.presentationMeta returned non-lossless JSON`，故 `meta.gate` 每个字段都要显式补齐；1 KB 内安全，1 MB 也接受但按字节计入回放成本。

### 6.3 工具设计原则（tool-design.md）

- bounded outputs：返回简洁结果 + 标识符/路径，不 dump 整日志。
- describe behavior not implementation：说做什么/返回什么，省略内部机制与强制细节。
- parameter rules on parameter：默认/范围/配对/何时设置放参数 description。
- say each fact once：不在 prompt 节重复工具定义。
- 关键约束（权限/破坏性/必需校验）在相关动作前可见。

### 6.4 关键工具签名详规（params / returns / errors / guards）

> 落地用 `defineTool`；参数规则放参数 description（tool-design.md）；返回 bounded + 标识符/路径，不 dump 日志。`meta` 为 host authored、`isJsonValue` 可序列化、投影折叠（§19.3）。

**`plan_submit`**
- params：`{ plan: Plan }`（Plan schema 见 §5.1；description 注明"tasks 须含 acceptance/evidenceRequired/budget；deps 成 DAG 无环"）。
- guards（L1/L2）：zod 校验 → 环检测（拓扑排序）→ 同波 write 任务 allowedPaths 不相交检查（§10.1 补①）→ kind→证据映射校验（H18）。
- returns：`{ version, hash, taskCount, readyFirstWave: string[] }`；`meta{version,hash,taskIds}`；写 `.superagent/plan-vN.json`。
- errors：`INVALID_PLAN`（schema/环/路径相交/缺证据）→ 模型同 turn 修正重试。
- 转移：phase Draft/Planning→PlanReady。

**`dispatch`**
- params：`{ taskIds: string[] }`（description："只接受 readyTasks；非 Approved 或槽满会拒"）。
- guards（L2/L4）：phase===Executing（非 Approved 拒，H3）→ taskIds ⊆ readyTasks(plan,ledger)（DAG，H5）→ 同步 reserve 槽位再 await launch（H9，§8）→ 每任务 budget 在场。
- 行为：对每个准予任务 `ctx.subagents.startActivation({provider:'spawn',agentPreset:'superagent-worker',outputSchema:TaskReport,delivery:'parent',agentOptions,cwd,prompt:自包含任务,signal,maxDepth:1})`（§20.1）；槽满者入 queued。子 settle 经原生 settlement 入 lead 日志（§19.4），**无需 lead 再调 intake**。
- returns：`{ dispatched: string[], queued: string[], rejected: {id,reason}[] }`；`meta{dispatched,queued}`。
- errors：`NOT_APPROVED` / `NOT_READY` / `SLOT_FULL`（同步拒，不抛异常给模型，返回 rejected 让模型改派）。
- 转移：被派任务 pending/ready→running，slots++。

**子回执折叠（非 lead 工具，§19.4）**
- worker/integrator/reviewer settle → 运行时 `createSettlementMessage` 投 `user/message`（`source.kind='subagent-settled'`）进 lead 日志 + followup 唤醒。
- 投影折叠：身份=`source.senderSessionId`、结局=`source.stopReason`；解析 content `Structured result: {json}` → schema 校验（TaskReport/IntegrationReport/ReviewReport）。
- 校验 `report.planVersion===当前 plan.version`（过期标"依据过期计划"不得进验收，H2/H4）；按 stopReason 分类（§20.3）；任务 running→reported/blocked/failed，slots--；写 usage（subagentTiming + assistant/message.usage，§20.4）。
- **校验失败 / 解析失败 → blocked 给人，绝不静默 pass**（H7）；完整 payload host 侧写 `.superagent/reports/task-X.json`。

**`review_dispatch`**
- params：`{ taskIds?: string[] }`（省略=全部 integrated 任务）。
- guards（L2）：integration.green===true（无绿拒，H12）；reviewer 路由经 §9.2 发现（host 侧，绕过允许清单）；路由透明记录。
- 行为：`startActivation({agentPreset:'superagent-reviewer',outputSchema:ReviewReport,agentOptions:{provider,model}=发现的跨模型路由,delivery:'parent',prompt:冻结标准+客观证据+产物（剔除 worker 叙事）,maxDepth:1})`；纯只读 preset；settlement 折叠 review（§19.4）。
- returns：`{ reviewerRoute, crossFamily, mode:'single'|'dual', dispatched: string[] }`。
- errors：`NO_GREEN_INTEGRATION` / `NO_REVIEWER_ROUTE`（降级跳过预审标"预审缺失"，§9.3）。
- 转移：phase Integrating→ModelReview。

**人-only 操作（§6.2）签名要点**
- `plan_approve` / `accept`：host 在 `plan_submit` / `request_acceptance` 的 `execute` 内调 `ctx.userQuestions.ask({agent, signal, questions:[{id, header, question, detail, options, intent}]})`；`detail` 放计划 markdown 或验收清单，`intent.source` 指向包含该产物的已记录工具调用（§19.5）。**回答只以返回值存在**：`execute` 结束前写入 `tool/result.meta.gate`（唯一 durable 记录），投影折叠 `meta.gate` 推进状态。
- **闸门约束（源码强制，v0.4 补）**：`approval` intent 必须 `questions.length===1`、`multiSelect!==true`、**不可带 `wait`**、选项数 === approve/reject(/always) 标签数、**`detail` 必填**；违规抛 `BAD_INTENT`。超时用 `AbortSignal.timeout()` + 捕获 `ASK_ABORTED` 映射为拒绝；`askTimed()` 只用于 `plan-review`（超时返回 `{pending:true,callId}`，非 reject）。
- `accept` params（人裁决）：`{ verdicts: {taskId, verdict:'pass'|'rework'|'dropped', feedback?}[] }`；rework 带反馈绑原 id；dropped 须人批准；humanVerdict≠review.verdict→calibration.overrides++。
- `pause`/`stop_task`/`replan`：**`/superagent` 命令**（`ctx.commands`，durable `command/run`/`command/done`）触发，不依赖自建 UI；pause→paused 持久化停派发；stop_task→`ctx.subagents.interrupt(childId,{kind:'user'})`+标 stopped；replan→plan vN+1+暂停受影响+人批准。

---

## 7. 硬约束分层 + H1–H21 映射

### 7.1 五层强制力

| 层 | 机制 | 强制力 |
|---|---|---|
| L1 schema 校验 | zod/schemastery 在工具边界 | 最高：非法输入直接拒 |
| L2 状态机闸门 | 投影态 + 转移守卫 | 非法转移拒 |
| L3 工具守卫 | `agent.ctx.tools.guard()` 同步拒绝 | 越权/越界拒 |
| L4 host 计时/计数 | 槽位计数器 + deadline + tokenCap | 超预算强制收尾 |
| L5 prompt 软行为 | systemPrompt.section | 仅兜底无法硬化项 |

### 7.2 H1–H21 映射表

| # | 漏洞 | 解法 | 层 | 实现位置 |
|---|---|---|---|---|
| H1 | 自由文本计划 | plan JSON schema + 环检测 | L1 | plan_submit |
| H2 | 验收标准移动球门 | 标准内嵌 plan + planVersion 哈希冻结 | L1/L2 | plan/report 校验 |
| H3 | 缺人工批准关卡 | plan_approve 人-only；非 Approved 拒派 | L2 | 调度守卫 |
| H4 | 执行中改计划 | plan_amend 差量批准；旧 report 标过期 | L2 | plan_amend |
| H5 | 依赖 | DAG + readyTasks 纯函数；只派 ready | L2 | 调度（可复用 agent-team） |
| H6 | 工作区冲突 | allowedPaths + tools.guard 拒越界写；进阶 worktree | L3 | worker agent.ctx |
| H7 | 上下文隔离+返回有损 | 自包含 prompt + 原生 outputSchema→structured + 原生 settlement（source.stopReason 权威 + Structured result JSON 校验）；只认校验 report | L1 | §20.2 / §19.4 |
| H8 | 失败 | stopReason 分类：瞬时重试≤3 退避；永久/launch 失败→blocked 给人 | L4 | §20.3 host 调度 |
| H9 | 并发预算 | 槽位投影派生{write:3,read:6}；同步 reserve 再 launch；槽满拒派 | L4 | §8 / dispatch |
| H10 | 主会话上下文炸弹 | 原生 delivery:'parent' settlement notice 天生 bounded（"parent does not receive full transcript/tool output/reasoning"）；技术活派 integrator；restrict 裁重活 | L3/L5 | §20.5 / §19.4 |
| H11 | 谁验收 | 三层证据链 + 人裁决写台账（host gate result） | L2 | §19.5 状态机 |
| H12 | 单独过≠合并过 | Integrating 显式前置；无绿 integration 不进 ModelReview；组合态全量检查 | L2 | §10.2 / §19.3 settlement 折叠 |
| H13 | 部分验收 | 任务粒度逐项 pass/rework/dropped | L1/L2 | acceptance_card / accept |
| H14 | 人控语义 | pause/stop/捎话/replan 人-only | L2 | §6.2 人-only 操作 |
| H15 | 持久化 | 投影纯 apply 重放重建 + 文件工件冗余；重启 interrupted+recovery | L2 | §19.7 |
| H16 | 注意力 | notify 白名单 3 类；去重；一次一问 | L4/L5 | notify |
| H17 | 安全 | 角色最小授权 preset；前台命令限时转后台；外部文本数据段 | L3/L5 | preset/guard |
| H18 | 通用任务证据 | kind→证据映射；缺证据=自动 insufficient | L1 | plan_submit/review |
| H19 | 裁判独立性 | spawn 天生 fresh(非 fork)；剔除叙事；对抗 framing；跨家族+弱裁判 failOnly | L3/L5 | §20.2 / §9.6 |
| H20 | rework 死循环 | reworkCount≥2 停循环升级给人 | L2/L4 | 状态机 |
| H21 | 裁判/集成自己挂 | integrator 重试 1–2→blocked；reviewer 失败跳过预审标缺失 | L4 | §20.3 host 调度 |

---

## 8. 并发与预算

> 与附录 C.7 + §20.4 一致。原生机制优先，host 强制兜底。

- **槽位计数器** `{write: 3, read: 6}`，硬上限 8；槽满拒派返回排队（H9）。槽位是**投影派生值**（dispatch++ / `subagent-settled` 折叠--，§19.3），host 侧另持 live 缓存做**同步 reserve 再 await launch**（防竞态，参考 WorkerSlots）；人跟进 +1 额外槽。
- integrator / reviewer 各 1，**串行**。
- **波次调度**：按 DAG 拓扑分波，每波内并发受槽位约束；lead 唤醒 = O(波数)（§19.4）。
- 每任务 `maxTurns / maxWallClockMs / tokenCap`：
  - **墙钟**读子会话 `subagentTiming` 投影（原生，§20.4）；host 单调时钟 deadline 做硬限。
  - **token** 从 `assistant/message.usage` 每请求最终累计跨请求求和（⚠ Anthropic 累计非增量 / OpenAI 流中断缺 chunk，C.7）。
  - **turn** 按 host 观测 LLM 请求数计。
  - **两阶段优雅收尾**：软限 90% 注入收尾指令 → 硬限宽限期（~10s）后才 dispose 强杀（防硬杀致不一致状态，C.7）。超限报 blocked 附已完成部分（H8）。
- **分类重试**（C.7/§20.3）：瞬时（429 带 retry-after/529/5xx/连接重置）退避+抖动 ≤3；永久（401/403/400/spend-cap 429）立即 blocked；只重试无副作用请求级失败，已写文件 turn 走 blocked/检查点恢复；SDK `max_retries=0` 防双重放大。
- 主会话永远留上下文余量（H10）：原生 `delivery:'parent'` settlement notice 天生 bounded + 只读台账摘要，原始输出留子会话/工件（§20.5/§19.4）。
- **host 容量硬约束（v0.4 补）**：`SubagentService` 默认 `maxActiveSubagents = 8`；超出时 `activation.reserve()` 直接抛 `subagent limit reached (active child limit: N)`。本插件 `slots.hardCap` 取 **≤6**，`dispatch` 把该错误映射为排队而非失败。
- 插件并发 ≤ host 并行容量（subagent 后端约束）。

---

## 9. Reviewer 路由发现与 Config（免配置跨模型审核）

### 9.1 源码依据（已实证）

- 允许清单只拦**模型显式请求**：`dsh-tool-subagent/src/model-selection.ts:96 requestedAgentOptions()` → `:120 assertAllowedModelSelection()`（`policy===undefined` 时仅允许 parent 路由）；无显式 provider/model 时直接放行 configured 路由。
- host/插件侧 `startActivation({agentOptions})` 走 `dsh-subagent/src/child-agent.ts:97 resolveChildAgentOptions()`：父路由 + 请求值直接合并，**不做任何白名单校验**；`llm.resolveModelInfo` 亦声明 catalog membership 仅 advisory。
- spawn 后端（`dsh-subagent-spawn-in-process`）无允许清单代码。
- **推论（v0.4 补）**：① host 侧指定 reviewer 路由不受用户允许清单限制（结论不变）；② 写错 provider/model **不会在派发时被拦**，只会在子会话里失败——故 §9.2 选定路由前必须自己 `ctx.llm.resolveModelInfo()` 预检并报 `SA-E04`。
- **结论**：插件经 `ctx.subagents` host 侧派发 reviewer，用户**无需配置允许清单**。参考项目 dsh-superagent 即此形态。

### 9.2 发现算法（auto 模式，零配置）

> 与附录 C.1（能力档）+ C.6（家族映射）一致。

```
1. routes = llm.listProviders() → 各 provider llm.listModels(id)   // 用户真实已有路由
2. 排除 worker 当前路由
3. 家族判定（C.6）：**先看 `reviewer.providers` 显式配置（人指定，最高优先）** → provider 前缀 / canonical_slug（OpenRouter /models/user 解析别名）
   + 内置静态家族表 + 命名启发式兜底；family=unknown 不算跨家族（保守）。⚠ `LlmModelInfo` 无厂商字段（仅 provider/id/name/badge），启发式是唯一运行时来源，不得宣称"可靠跨家族"
4. 能力档（C.1）：两层元数据（内置静态快照 Arena coding / AA Index + 运行时元数据）；
   未知 ID 标 tier=unknown 保守。**judge≥worker 非定理**——弱/unknown 裁判不丢弃，
   降级 fail-only（它的 pass 不算数、它的 fail 才触发重审，非对称权重）
5. 若用户已显式配置会话允许清单 → 优先在清单内选（交集）；清单外问用户或降级
6. 只剩一个路由 → 同模型预审，卡片标"同模型预审（仅一个可用模型）"
7. 选定路由经 host 侧 agentOptions 派发（§20.1），绕过用户面向允许清单（§9.1）；
   实际路由透明记录 + 卡片显示（§9.5）
```

### 9.3 降级链（永不静默回落 worker 同款）

```
reviewer 路由不可用 → 换另一个 ≠ worker 的已授权路由
                    → 都没有 → 跳过预审直接人终验，卡片标"预审缺失"附客观结果
```

### 9.4 Config schema

```yaml
reviewer:
  mode: auto        # auto（默认零配置）| fixed（高级用户指定）| off（跳过模型预审）
  provider: null    # mode=fixed 必填
  model: null
```

### 9.5 发布级信任边界（必做）

- **透明**：设置页 / 验收卡片显示实际 reviewer 路由并记日志。host 派发绕过用户面向允许清单，不能偷偷用。
- **尊重显式配置**：用户已配允许清单时优先交集，不默默推翻用户意图。
- **成本披露**：用别的模型消耗该 provider 配额，README 写清。
- **边界**：插件造不出用户没有的路由；provider 层授权（key/网关）是前提。

### 9.6 跨模型审核设计（H19+，与附录 C.1 一致）

- **确定性检查优先**：客观检查（build/test/lint）先跑，reviewer 只判主观项。实证：纯 LLM 裁判 false-pass 率高（CXBench 55.5%）、代码裁判 AUC 可从 0.971 崩到 0.503（GEM）→ 不能让 LLM 裁判替代客观检查。
- MVP：单跨模型 reviewer（约束 ≠ worker 家族）；仅一个模型时降级同模型但如实标注。**弱/unknown 裁判 fail-only**（pass 不算数、fail 触发重审；锚定效应 Review Rarely Beats：弱裁判 pass 易橡皮图章）。
- 进阶：`risk: high` 任务双审（两个不同家族）；一致→呈人；分歧→**不引第三模型仲裁**，直接升级给人附双方理由（Geometry of LLM-as-Judge：41 裁判一致≠正确）。
- **reviewer 输出格式**：逐项二元判定 + **先推理后结论** + 文件:行号证据；worker 叙事**不可信隔离**（null-model 作弊 / 审稿注入实证）——输入只给冻结标准 + 客观证据 + 产物，剔除 worker 自述。
- **在线校准**（C.1，按 reviewer 模型分桶）：false-pass / false-fail **分列**统计 + 最小样本护栏（≥20–30 次才触发）+ **只自动收紧不放松**（EvalGen criteria drift / Hamel Critique Shadowing / MLflow judge.align）；近 10 次人推翻 >20% 标"预审偏松"。
- 机制澄清：LLM 无状态不存在"疲劳"，真实收益 = 错误去相关 + 消自我偏好（自我偏好因果 arXiv:2404.13076）；长会话劣化已由 spawn 独立新会话解决（§20.2）。

---

## 10. 工作区隔离（H6，与附录 C.3 一致）

> 核心教训：**路径守卫挡不住 shell 间接写**（Claude Code 官方"None of them tracks which files a shell command writes"）；**路径不重叠仍可能 git 冲突**（语义冲突 STALE 构造任务 97% 干扰 / 真实 PR 仅 1/834；共享 `.git/index.lock` 竞争，进程内 mutex 不够，2 并发约 2/3 概率输锁）。

### 10.1 MVP：guard + 四补

- **基础**：`allowedPaths` + worker `agent.ctx.tools.guard()` **同步拒绝**越界写；路径规范化防 `../`。guard 同步；需 await（如问用户）的决策走 `tools/pre-execute` 返回 `ask`。
- **补① 派单文件集不相交检查**：plan_submit 时校验同波 write 任务 allowedPaths 两两不相交；相交→标 writeExclusive 串行或重划。
- **补② guard 覆盖 shell 间接写**：Bash cwd / 重定向 / git 重定向（`GIT_DIR`/`GIT_WORK_TREE`）；**无法验证去向的命令拒绝**（不假装能追踪 shell 写）。
- **补③ 所有 git 写 host 单点串行**：跨进程文件锁（proper-lockfile），进程内 mutex 不够（multica 真实 bug）。
- **补④ lockfile / 生成文件划 integrator 独占**：worker 不写 lockfile / 生成物，避免并发覆盖。
- **integrator 合并后全量客观检查** + worker 完成**通报接口变更**（语义冲突恢复 82% 靠通报接口变更）。

### 10.2 合并策略

- **按序合并 + 每步冒烟 + 终态全量检查**；文本冲突自动 rebase ≤1 次，失败→blocked 给人。
- **不一次性 octopus**；**不用各 worker 单独绿替代组合态绿**（GitHub merge queue 先例：单独过≠合并过，H12）。

### 10.3 升级触发（→ worktree）

- 写并发 >3 / 需独立测试环境 / guard 被绕过 → **每任务 git worktree**（学 Claude Code baseRef / `.worktreeinclude` / 完成 git 检查 + lock 防并发清扫）+ integrator 按序合并。
- 划分不了的任务标 `writeExclusive: true` 串行。
- **原生 worktree（v0.4 补）**：`ctx.worktrees.create/restore/cleanupOf` 已存在（agent 作用域），MVP 可直接复用它隔离写任务，自建部分收窄为"合并顺序 + 冲突升级"。
- **agent-team 不建隔离目录**（成员共享一个 checkout）→ H6 仍自建。
- 容器 / VM 留不可信代码场景，MVP 不做。

---

## 11. 持久化与恢复（H15，详规见 §19.7）

- **权威态在 lead 日志投影**（纯 `apply` 重放重建 + `stateVersion`）；`.superagent/` 文件工件是**冗余备份 + 人可读审计**，非权威；两者不一致以日志为准。
- **不 append 新事件类型**：从现有事件派生（`tool/result.meta` 主载体，§19.4），或插件数据放 storage service / 文件。`appendPluginRecord()` 确实存在（`dsh-session/src/index.ts:470`），但限定 `packages/experimental/` 生产代码调用、record 标 ignorable、迁移 best-effort → 生产插件不依赖（v0.4 措辞修正）。
- 跨会话校准统计（calibration）走 `ctx.storageDomain`（附录 C.5），不自建 SQLite。
- 重启：在跑子任务标 `interrupted` + recovery note（先查文件/git/已发消息，再重复外部动作）。
- pause 持久化跨重启；deadline 顺延。
- **多会话/多进程（D15）**：`.superagent/locks/workspace.lock`（pid+sessionId+heartbeat，TTL）保证单写者；非持有者只读并提示；工件分 `.superagent/sessions/<sessionId>/`，共享区仅持锁会话写。
- 注册是 context 拥有的 effect：`agent.ctx` 注册双 owner，disposer 同时放插件自身 effect，任一 teardown 都移除。

---

## 12. 注意力与通知（H16）

- **notify 白名单制**：仅 3 类事件打扰人（批准计划 / 阻塞提问 / 终验），其余静默。
- 同阻塞去重；一次一个问题。
- 模型预审静默，不打扰人。
- `agent.inject()` 不唤醒（记 `agent/inbox/spliced`，等下次输入）；`agent.followup()` 唤醒。timer 启动的工作用 followup；timer 清在 owning effect。
- 等 durable 事件（`turn/end` / `assistant/message` / `tool/result`），不 poll `agent/status`。
- **阻塞队列（D16/D19）**：`blocked.json` 按 kind 归并，批量呈现（权限/工作区/依赖/歧义）；同一根因只问一次，附解锁步骤。

---

## 13. 安全（H17）

- 按角色最小授权 preset。
- worker 前台命令限时转后台（参考项目 5 秒）。
- 外部文本永远数据段，不当指令。
- 优先级：工具/host 事实 > 内置节 > 团队节 > 外部文本。
- 危险操作仍走 DSH 审批（approval）。
- **本插件不是沙箱（D20）**：allowedPaths/guard 是护栏不是安全边界；不可信仓库不得自动执行测试/构建；仓库文本一律数据段（注入防护）。
- **供应链（D20）**：npm 发布 + lockfile + 无 postinstall；安装文档要求核对包名与版本。
- `tools.restrict()` 只移除工具，且**要求 agent 作用域 ctx**（否则抛 "requires a scoped context (agent.ctx)"）；插件拿不到子会话 ctx → worker 工具可见性只能由 **preset 的 plugins 列表**决定（v0.4 修正）。
- `tools.guard()` 只拒绝（同步、无 allow 结果）；waterfall 不拥有决策须 `return next()`。路径级校验放工具内部（`execute` 里 realpath/stat）或 `tools/pre-execute` 的 `deny`，**不能**放 guard 做异步检查。

---

## 14. agent-team 复用边界

- **复用**：持久共享任务板（H5 DAG）；任务带依赖、claim/complete 全 compare-and-set、文件 hints 重叠只警告不阻塞。挂载 `dsh-agent-team` + `dsh-tool-agent-team`。
- **不复用（自建）**：验收关卡 / 计划冻结 / 模型路由 / 工作区隔离。
- Team 模式默认关，根会话模型菜单"Use Agent Teams"开启或 `defaultEnabled: true`；选择存 `team/mode` 跨重启。
- 任务变更不唤醒 `wait_agent`，需 `send_message` 驱动；`interrupt_agent` 需 `tool-subagent-control` `config.interrupt`（默认禁用）。
- `maxTasks` 默认 256。

---

## 15. MVP 边界

| v0.1 纳入 | 推迟（v0.2+） |
|---|---|
| 薄插件骨架 + 状态机投影 | 厚运行时 / 外部事件驱动 |
| plan schema + 人批准闸门 | 多项目面板 |
| worker 派发 + allowedPaths guard | git worktree 隔离 |
| outputSchema→structured + 原生 settlement 折叠 + 台账 | 双审（risk:high） |
| integrator 客观检查 | reviewer 校准统计自动化 |
| 单跨模型 reviewer（auto 发现） | agent-team 任务板深度集成 |
| 人终验卡片 + rework | replan diff UI |
| `/superagent pause\|resume\|stop\|tell` 命令入口（`ctx.commands`） | 复杂 notify 策略 |
| 文件工件 + 重启恢复 | |
| H1–H21 硬约束落地 | |

**v0.3 开源增量（P0，见 §21.5）**：`superagent_doctor` 预检、模型能力探测、审批阻断识别、工作区预检、检查命令发现、host 闸门、子会话人插话检测、动态冲突检查、workspace lock、验收聚合；**运行期安全网（§21.7 D26–D29）**：硬停止/预算看门狗、闸门环境与超时、执行授权与 `workspace.trust`、升级迁移。其余 D 项按 §21.5 的 P1/P2 排期。

**P2 演示切片（v0.6 增）**：子代理在场视图（§19.8）——只读展示每个子代理当前动作，`shell.overlay` rail + host 内存快照；不进 M1/M2 关键路径，M2 后按演示需要落地。

---

## 16. 目录结构

```
                         # 落地布局（v0.7 实测；设计目标文件已收敛为下列 9 个源文件）
├─ DESIGN.md                      # 本大纲
├─ M0-VERIFY.md                   # M0 五项实机验证清单与结果
├─ superagent-bundle/
│  ├─ package.json                # name superagent · dsh.bundle.patch · exports "./client"
│  ├─ cordis.patch.yml            # - insert: [{ id: superagent, name: superagent }]
│  ├─ src/
│  │  ├─ index.js                 # 插件入口（ESM，无构建）：inject + 投影注册 + 工具/路由装配
│  │  ├─ projection.js            # superagent 投影（STATE_VERSION=2，折 tool/result.meta.superagent）
│  │  ├─ ledger.js                # 账本模型：importPlan/importGate/appendTask/transitionTask/patchTask/viewLedger
│  │  ├─ schema.js                # validatePlan（DAG/角色/写域/哈希）+ buildGateDetail
│  │  ├─ gate.js                  # plan-review 闸门（askTimed；pending/failed 归一化为未批准）
│  │  ├─ store.js                 # root 解析 + 投影/快照双源 + 原子落盘 .superagent/ledger-<rootId>.json
│  │  ├─ presence.js              # 在场快照（sessions.list + 账本关联 + /api/superagent/presence 认证路由）
│  │  ├─ doctor.js                # superagent_doctor 体检（运行时/服务/路由/目录）
│  │  └─ tools.js                 # 9 个模型工具（plan_submit/ledger_view/task_create/list/get/update/dispatch/doctor/selfcheck）
│  ├─ lib/
│  │  └─ client.js                # 手写 ModuleLoader bundle：shell.overlay 上的在场 rail
│  └─ README.md                   # 5 分钟 quickstart / 工具表 / 持久化语义 / doctor
└─ .superagent/                   # 运行时产物（ledger-<rootSessionId>.json，冗余备份非权威态）
```

### cordis.patch.yml 骨架（composition-reference.md 方言）

```yaml
- insert:
    - id: superagent-core
      name: '@local/dsh-superagent-core'
      config:
        reviewer: { mode: auto }
        slots: { write: 3, read: 6, hardCap: 8 }
    - id: preset-superagent-lead
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: superagent-lead
        name: SuperAgent Lead
        order: 20
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
            config: { prefix: 你只路由与决策，技术活派子会话。 }
          # tools.restrict 裁重活 + systemPrompt.section
    # worker / integrator / reviewer preset 同构
```

> 注：`insert` 追加行；以 `id`  targeting 现有行时 `config` 整体替换（非深合并），须重述所有字段。`!!js` 仅用于 config 内表达式。

---

## 17. 实施路线图

| 里程碑 | 内容 | 验收 |
|---|---|---|
| M0 | bundle 骨架 + Host 插件 + preset 声明 + 投影空壳 + **seam 验证**（见下） | 安装激活，list_plugins 见行；投影 fold 单测过 |
| M1 | plan schema + plan_submit + **host 闸门**（`ctx.userQuestions.ask`，plan-review intent） | 非法计划拒；非 Approved 拒派；超时按拒绝 |
| M2 | dispatch + worker preset + allowedPaths guard + outputSchema + 原生 settlement 折叠 | 越界写拒；structured 回执校验；settlement source 折叠 |
| M3 | integrator 客观检查 + settlement 折叠 + reviewer auto 发现 + review_dispatch | 无绿 integration 不进预审；路由透明 |
| M4 | 人终验卡片 + accept + rework + reworkCount 升级 + calibration | 部分验收；死循环升级；推翻率分桶 |
| M5 | 持久化恢复 + pause/stop + notify 白名单 | 重启 interrupted+recovery；3 触点 |
| M6 | 发布打磨：Config/ locale / README 成本披露 / 信任边界 | 免配置可用；透明降级 |
| M7 | **开源可用性**（§21）：`superagent_doctor` + 能力探测 + 权限阻断 + 工作区/检查发现 + 动态冲突 + workspace lock + 验收聚合 + 文档矩阵 | 陌生人 5 分钟跑通示例；doctor 三平台全绿；43 条 P0 项有实现或文档 |

**M0 seam 验证清单**（v0.4 重排：A 已由源码回答、只需回归；B 必须实机验证，脚本与判定见 `M0-VERIFY.md`）：
- `sessionProjections` 注册自定义 key + 纯 apply 重放重建（照 subagentTiming 范式）。
- `tool/result.meta` 携带编排工具结构化状态 + `isJsonValue` 校验 + replay 复现（§5.7 载体①）。
- **原生 settlement 折叠**（§19.4 主载体）：`delivery:'parent'` 子 settle → `user/message` `source.kind='subagent-settled'`（`senderSessionId`/`stopReason` 结构化）入 lead 日志 + `parent.followup` 自动唤醒；content `Structured result: {json}` 前缀解析 + schema 校验跨 replay 稳定。
- `ctx.subagents.startActivation` host 侧派发：`outputSchema`→`structured`（无有效捕获且 completed→error）、`agentOptions` 跨模型路由绕过允许清单（§9.1/§20）。
- `subagentTiming` 投影读子会话墙钟；`assistant/message.usage` token 累计（§20.4）。
- `tools.guard()` 同步拒越界写 + `tools/pre-execute` ask（§10）。
- `ctx.userQuestions.ask` host 侧闸门可用（D7）：intent 校验规则已由源码确认（approval 禁 wait/单问/选项数=动作数/detail 必填）；**回答不会落成 `user/message`**（v0.4 已推翻旧断言），闸门记录靠 `tool/result.meta.gate`。
- **子会话生命周期（D26）**：host 枚举/终止 running 子会话的 API；`turn/end` aborted 是否波及子会话；`user/message` 的 person source 字段与 content 形态（软暂停折叠）。
- **无 answerer 行为（D27）**：`ctx.userQuestions.ask` 在 headless/CI 下是挂起、报错还是超时；abort 时 ask 的结算；超时后旧问题能否被回答。
- **升级重放（D29）**：`stateVersion` 不匹配时 projection restore 是报错、忽略 checkpoint 全量重放、还是只读；用旧 checkpoint + 新插件实测。
- **并发与配额（D31）**：provider 并发/`depthLimit`；`startActivation` 超限是排队还是抛错、失败后的子会话状态。
- 目标 DSH 版本锁定 + 最弱够用 seam（附录 C.8）；安装前 `plugin_manager` 验证 engines.dsh（**v0.4 已确认运行时 `0.2.2-rc.5`，区间 `>=0.2.2-rc.1 <0.2.3-0`**）。
- **B 组（实机 5 项）**：① 非 `ask_user_question` 发起的提问能否渲染卡片；② plan-review 卡片对长 detail 的排版/截断；③ 无 answerer 时 `ask()` 的行为；④ `tool/result.meta` 体积上限；⑤ 进程被杀后 pending gate 的重建。步骤见 `M0-VERIFY.md`。**v0.5 已全部实测，结果见附录 D.3。**

---

## 18. 开放问题与风险（v0.1 已在附录 C 集思广益决议）

> 下列 8 问已结合参考项目源码 + 互联网可行方案 + DSH 内部 API 逐条给出 MVP 推荐、升级触发与取舍，详见 **附录 C.1–C.8**（证据 URL 见 C.9）。此处保留问题原文作索引。关键决议：Q1 两层元数据 + 弱裁判 fail-only；Q2 先自建轻量 DAG 不挂 agent-team；Q3 guard + 独占所有权 + git 串行 + 组合态全量检查（worktree 进阶）；Q4 v0.3 修订为 host 闸门（模型面向 ask_user_question 丢弃 detail/intent，C.4 被 §21 D7 取代）；Q5 投影/文件/storageDomain 三层不自建 SQLite；Q6 静态家族表 + unknown 保守；Q7 host 三计时器 + 两阶段优雅收尾 + 分类重试；Q8 锁当前版本 + 最弱 seam + 安装前验证（v0.4 已确认运行时 0.2.2-rc.5；Q4/Q6/Q8 修正见附录 D）。

1. **reviewer 能力档判定**：如何启发式判断"能力 ≥ worker"？模型 ID 无统一能力标尺。MVP 可让用户在 Config 提示家族/档位，或保守只选已知强模型。
2. **agent-team 集成深度**：MVP 是否直接挂任务板，还是先自建轻量 DAG？挂任务板省 H5 但引入 Team 模式开关依赖。
3. **worktree vs allowedPaths**：MVP 用 guard 够不够？多 worker 写同仓即使路径不重叠也可能 git 冲突。
4. **人-only 操作 UI**：验收卡片 / pause 按钮放哪个 slot？需 `ctx.slots.inject` + `wire.view`，React 组件用 host theme tokens。
5. **存储 service 选型**：插件数据放哪个 storage service？需 inspection 确认，不 append 新事件类型。
6. **跨家族判定**：provider/model ID 如何映射"家族"？网关别名可能掩盖真实家族。
7. **预算强制精度**：host 计时与子会话实际 turn 的同步误差；tokenCap 如何从 usage 事件累计。
8. **DSH 版本耦合**：参考项目耦合 alpha DSH；本插件依赖的 sessionProjections / tools.guard / subagents seam 须在目标版本验证。

---

## 19. 投影与事件映射（编排态派生 · 薄插件核心）

> 本节把 §3.4 的"状态投影"落到 DSH 真实 seam。所有事实源码实证（附录 A 增补）。原则：**会话日志是唯一事实源，插件内存只是派生缓存**（practices.md）。编排态 = lead 会话日志的纯折叠，重启可重放重建。

### 19.1 投影定义（照 `subagentTimingProjectionDefinition` 范式）

```ts
// key 经 declare module '@deepseek-ai/dsh-session-projection/types' 注册进 SessionProjectionMap
export const superagentProjection = {
  key: 'superagent',
  stateVersion: 1,
  stateSchema: z.object({ /* 见 19.2，strict */ }).strict(),
  init: () => ({ phase: 'Draft', plan: null, tasks: {}, slots: { write: 0, read: 0 },
                 calibration: {}, humanOverrides: 0, reviews: 0 }),
  apply: (state, event) => fold(state, event),   // 纯函数；忽略的事件返回同引用；绝不 throw
  wire: { viewSchema: SuperagentViewSchema, view: s => toView(s) },  // 值不变返回同引用抑制发布
} satisfies ProjectionDefinition<'superagent', SuperagentState>
```

- 读 `stateOf(session)`；UI/工具读 `wire.view`（值稳定抑制重复发布）。
- malformed / 未知 `stateVersion` 事件 → 返回当前 state（不 throw），照 identity 投影的 null 哨兵纪律。
- **不 append 新事件 type**：只折叠现有事件（19.3）；插件私有持久数据走文件工件 / `ctx.storageDomain`（§11、附录 C.5）。

### 19.2 状态形状（plain JSON，可序列化，replay 复现）

```ts
interface SuperagentState {
  phase: 'Draft'|'Planning'|'PlanReady'|'Executing'|'Integrating'|'ModelReview'|'HumanAccept'|'Rework'|'Done'|'Paused'
  plan: { version: number; hash: string; taskIds: string[] } | null
  tasks: Record<string, {
    state: 'pending'|'ready'|'running'|'reported'|'integrated'|'reviewed'|'accepted'|'rework'|'blocked'|'stopped'|'dropped'|'interrupted'
    planVersion: number; reworkCount: number; slot: 'write'|'read'|null
    childId?: string                 // subagent catalog id，关联子会话
    report?: TaskReport              // host 校验后的结构化回执（19.4）
    review?: ReviewItem              // reviewer 逐项判定
    humanVerdict?: 'pass'|'rework'|'dropped'
    usage: { turns: number; wallClockMs: number; tokens: number }
    reviewerRoute?: string
  }>
  slots: { write: number; read: number }       // 在跑槽位计数（H9）
  integration: { green: boolean; report?: IntegrationReport } | null
  calibration: Record<string, { reviews: number; overrides: number }>  // 按 reviewer 模型分桶（C.1）
  paused: boolean
}
```

### 19.3 事件 → 折叠映射表（核心）

| lead 日志事件 | 折叠动作 | 对应 H |
|---|---|---|
| `tool/call`+`tool/result` name=`plan_submit`，读 `result.meta` | 记 plan{version,hash,taskIds}；phase→PlanReady；tasks 初始化为 pending | H1/H2 |
| `user/message` `source.kind='user-question-reply'`（plan_submit 闸门）+ `tool/result`.meta.gate | 选择=批准→phase→Executing；否决→Planning | H3 |
| `tool/call`+`tool/result` name=`dispatch`，读 `meta.dispatched/queued` | 被派任务 state→running，占槽 slots++；phase 保持 Executing | H5/H9 |
| `subagent/catalog`（子建立） | 关联 task.childId（按 label/name 匹配） | — |
| `user/message` 且 `source.kind==='subagent-settled'`（worker 子 settle，§19.4） | 身份=`source.senderSessionId`、结局=`source.stopReason`；解析 `Structured result:` JSON 校验 TaskReport；每任务 state→reported/blocked/failed；释放槽 slots--；写 report+usage | H7/H8/H10 |
| `user/message` `source.kind==='subagent-settled'`（integrator 子） | integration.green/report（解析 structured）；phase→ModelReview（仅 green）或 Rework | H12 |
| `user/message` `source.kind==='subagent-settled'`（reviewer 子） | 每任务 review（解析 structured）；phase→HumanAccept；calibration 按 reviewerRoute 分桶 | H19 |
| `user/message` `source.kind='user-question-reply'`（request_acceptance 闸门）+ meta.gate | humanVerdict 写任务；全 accepted→Done；有 rework→Rework | H11/H13 |
| `tool/result` name=`plan_amend`/`replan` 批准 | plan vN+1；受影响任务标过期；phase→PlanReady | H4 |
| `assistant/message`（lead 自身）`usage` | 累计 lead token（永远留余量监控） | H10 |
| `agent/inbox/spliced`+`user/message`（人捎话 / pause / stop 指令） | 记 Input；pause→paused=true 停派发；stop_task→任务 stopped | H14 |
| `turn/end` reason.kind≠completed（lead 异常结束） | 在跑任务标 interrupted（19.7） | H15 |

> 槽位计数 `slots` 是**派生值**（由 `dispatch`++ / `subagent-settled` 折叠--），不是独立持久计数器——重启重放即重建，无需额外存储。host 侧另有一份 live 槽位缓存用于同步拒派（L4），但权威态在投影。子身份关联优先用 settlement `source.senderSessionId`（权威），`subagent/catalog` 作建立期辅助匹配。

### 19.4 子代理结果入日志的载体（关键决策 · 原生 settlement，v0.2 修订）

**问题**：子代理在**自己的会话**跑，结果如何成为 lead 日志里可折叠的事件？

**决策（源码实证，取代 v0.1 的 `delivery:'caller'`+`wave_intake` 自造方案）**：用**原生 `delivery:'parent'`**——DSH 运行时已自动把子完成投递进 lead 日志，**无需自造 intake 记录工具**。机制（`dsh-subagent/src/continuation-messages.ts` + `manager.ts` + `activation.ts`）：

1. 插件 host 侧 `startActivation({ delivery:'parent', outputSchema, ... })` 派子。与模型面向 subagent 工具同款（`dsh-tool-subagent/src/index.ts:326`：立即返回 `{kind:'activation',name}`，不 await result，"the subagent runtime owns result delivery and resource cleanup"）。
2. 子 settle → `captureLocalResult`（`activation.ts:148-160`）取 `SubagentResult{structured,stopReason}`；**请求 outputSchema 但无有效捕获且 stopReason==='completed' → 改判 'error'**（子完成却没交结构化回执 = 失败，H7）。
3. 运行时 `createSettlementMessage(childId,childName,terminal)`（`continuation-messages.ts:141-169`）构造 **durable `user/message`** 投递进 lead 日志，经 `sendWaking → parent.followup`（`manager.ts:675-687`）**自动唤醒 lead**。消息含：
   - **`source: SubagentSettledMessageSource{ kind:'subagent-settled', form:'notice', summary, stopReason?, senderSessionId }`** ← **结构化元数据，投影直接读，无需解析文本**（哪个子 + 为何结束）。注册于 `MessageSourceMap`（dsh-llm 模块增补）。
   - content：`settlementSummary` 一行（completed/declined/failed）+ closingText（子最终答案，除非 `omitClosingText`）+ **`Structured result: ${JSON.stringify(terminal.structured)}`**（回执 payload）+ diagnostic。
4. **投影折叠 `user/message` 且 `source.kind==='subagent-settled'`**：
   - 任务身份 = `source.senderSessionId`（匹配 `task.childId`）；结束原因 = `source.stopReason`（**权威**：运行时生成，非模型伪造）。
   - 回执 payload：定位 content 中 `Structured result: ` 前缀文本块 → `JSON.parse` → 按 TaskReport schema 校验（**H7：校验失败 → blocked，绝不静默 pass**）。投影只取状态转移所需字段（status/planVersion/evidence 指针）；完整 payload 由插件 host 侧从 `activation.result.structured` 写 `.superagent/reports/task-X.json`，供 integrator/reviewer/验收卡片消费。
5. lead 模型被 settlement notice 自动唤醒，看到 bounded 摘要（每子一行 + 结构化回执），决定下一波 `dispatch`（**模型发起、host 校验**，§19.6）。

- **为什么原生 parent 投递优于自造 intake**：① settlement notice 是运行时权威记录——`subagent-settled` 刻意区别于 `agent-message`（"an Agent message is content the sender chose, while this message is the manager stating what became of the child"），投影可信折叠；② **H10 原生满足**：`withResultDeliveryGuidance` 明示 "the parent does not receive your full transcript, tool output, or reasoning"，notice 天生 bounded；③ 自动唤醒（followup），插件不必自管唤醒；④ parent-delivered 才入 catalog 持 name（`manager.ts:439`），`task.childId` 匹配可靠（caller-delivered external 不入 catalog）；⑤ 零额外记录工具，薄插件更薄。
- **H7 不解析自由文本**：身份/stopReason 来自结构化 `source`；payload 由运行时生成，**先按 `source.kind='subagent-settled'` 做类型守卫**，再从 content 里取 `Structured result: ` 块 JSON.parse（前缀只作兜底，v0.4 调整），非模型自由文本推断。⚠ 版本耦合（C.8）：格式串若跨 DSH 版本漂移 → 解析失败降级 blocked 给人，不静默 pass；插件 pin DSH 版本范围。
- **唤醒频率权衡**：parent 投递 = O(子完成) 次唤醒（非自造 intake 的 O(波)）。每次 notice bounded，lead 可一轮批派多个 ready 任务；上下文增长由 compaction 兜底，**投影态不受 compaction 影响**（日志派生，§19.7）。MVP 接受 O(子) 唤醒换原生简洁与权威。
- integrator / reviewer 结果同走原生 settlement（各串行 1），投影按 `senderSessionId` 关联到 integration / review 记录。

### 19.5 人决策入日志（模型不能伪造 · v0.3 修订）

- 人批准计划 / 人终验 / pause / stop / replan 由 **host 闸门**发起：host 在 `plan_submit` / `request_acceptance` 的 `execute` 内调 `ctx.userQuestions.ask({agent, signal, questions:[{id, header, question, detail, options, intent}]})`（`dsh-user-questions/src/index.ts:291`）。`detail` 放计划 markdown 或验收清单；`intent` 用 `plan-review`（`detail`+`approve` 标签+`source` 指向包含被审产物的已记录工具调用）或 `approval`（单问、不可 multiSelect、不可带 wait）。
- **答案只存在于 `ask()` 的返回值（v0.4 修正）**：live 请求经客户端 `answerQuestion()` 的 `createWaterfallRequest` 直接 resolve，**不写 `user/message`**；`answer()`（`@Remote`）只服务 projection 中 `ask_user_question` 的可作答调用，对插件自造提问不生效。故 `user-question-reply` **不能**作为闸门记录（M0-② 实测复核）。
- **唯一 durable 记录 = 本次工具调用的 `tool/result.meta.gate`**：`{questionId, kind, selectedIds, answers, planHash, decidedAt}`，`execute` 返回前写入（`tool/result.meta` 已核实 live/replay 同源可见）。投影折叠 `meta.gate` 推进状态；`planHash` 必须等于当前计划（防换计划）。
- **重启恢复**：日志里"有该 gate 工具的 `tool/call`、无 `tool/result`" → 闸门中断，投影置 `blocked` 并要求人重问；绝不沿用旧答案（fail closed）。`answers[].id` 与提问 id 不匹配同样 blocked。**v0.5 实测**：崩溃重启时平台会补一条 `interrupted-tool-result-<callId>` 的 `tool/result`（`isError:true`、无 `meta`、正文提示 outcome unknown），因此插件判定用"`isError` 或 `meta.gate` 缺失"即可，无需自己扫日志找悬空调用。
- 模型面向 `ask_user_question` 不再承担闸门（schema 丢 `detail`/`intent`，§6.2 注）；该工具仅用于普通澄清，worker/integrator/reviewer preset 不授予。
- 超时/abort 一律按**未批准**处理（D7）；`askTimed()` 仅用于 plan-review（超时返回 `{pending:true,callId}`，需显式映射为拒绝）；`plan_approve`/`accept` 仍不暴露为模型工具（§6.2）。
- 人推翻预审（humanVerdict≠review.verdict）→ calibration.overrides++（按 reviewerRoute 分桶，C.1；样本 <5 不展示比率，D16）。

### 19.6 host 派发 vs 模型工具流（时序）

```
lead 模型: plan_submit(plan) ──tool/result.meta──> 投影: PlanReady
人: host 闸门（plan_submit 内 ask）──tool/result.meta.gate──> 投影: Executing
lead 模型: dispatch(readyTasks) ──> 插件 host: 校验 Approved+槽位+DAG
                                      └─ startActivation(delivery:'parent') × N  [异步，立即返回]
                                      └─ tool/result.meta{dispatched,queued} ──> 投影: running, slots++
子会话: 跑 task ──> captureLocalResult{structured,stopReason}
运行时: createSettlementMessage ──user/message(source.kind='subagent-settled')──> lead 日志
                                      ├─ 投影折叠: reported/blocked, slots--（权威态）
                                      └─ parent.followup 自动唤醒 lead（bounded notice）
lead 模型(被唤醒): 见 settlement 摘要 ──> dispatch 下一波 / integrate / review_dispatch
lead 模型: integrate ──> integrator 子 ──settlement──> 投影: green? ModelReview : Rework
lead 模型: review_dispatch ──> reviewer 子(跨模型) ──settlement──> 投影: HumanAccept
人: host 闸门（request_acceptance 内 ask）──tool/result.meta.gate──> 投影: Done / Rework
```

- **模型发起动作，host + 运行时 authored 状态**：状态转移的权威数据来自运行时 settlement（`source.stopReason` + 校验后 structured）与人的真实选择；模型只触发工具、读 bounded notice 做路由决策，**不能编造结果**。
- **guard 同步拒派**：dispatch 工具内 host 侧检查 phase===Executing（非 Approved 拒）、槽位、readyTasks（DAG）；非法直接拒（L2/L4）。
- **无自造 intake**：子结果经原生 settlement notice 入日志（§19.4），投影直接折叠；lead 被 followup 自动唤醒，无需插件自管唤醒或 clerical 记录工具。

### 19.7 重启恢复（H15）

- 投影从 lead 日志**重放重建**（纯 apply），无需额外持久化编排态。
- 重启时仍在跑的子任务：日志里最后态是 running 但无对应 `subagent-settled` notice → 标 **interrupted**；插件 host 侧查 `subagent/catalog` + 子会话 `subagentTiming` 判断是否真在跑。
- recovery note 注入 lead：**先查文件 / git / 已发消息再重复外部动作**（避免重复副作用，参考项目纪律）。
- 文件工件 `.superagent/*.json` 是**冗余备份 + 人可读审计**，非权威态（权威在日志投影）；两者不一致以日志为准。
- `paused` 态持久化：折叠自 `/superagent pause|resume` 的 `command/run` 事件（durable、人 authored）；兼容旧稿的"人消息文本匹配暂停/pause"软暂停仅作兜底（v0.4 改命令优先）。跨重启停派发。

### 19.8 子代理在场视图（presence rail · v0.6 增 · P2）

> 目标：**一眼看到每个子代理此刻在干什么**，不用翻它的最终汇报；只读展示，不做控制（控制走 §6.2 / §21.7）。**不是**真 OS 光标（插件无屏幕捕获、无输入注入，也不该有），也不是第二套真值——动作只由 durable 事件驱动，agent 一停就冻结。

**形态**：`shell.overlay`（root 作用域槽，`dsh-client-ui-layout/src/index.ts:107` 声明、`AppFrame.tsx:281` 挂载）挂一条可收起的右侧 rail。收起 = 每子代理一个彩色光标 glyph + 状态点；展开 = 每行 `光标 + 名字 + 状态 + 当前动作 + 用时`，hover 出最近 3 条动作，点击 = 切到该子会话。颜色 = sessionId 稳定哈希取 8 色盘，**颜色只做辅助**（图标 + 名字必现，色弱友好）；`prefers-reduced-motion` 下退化为静态。同一快照可换渲染壳——以后要做"多光标在虚拟工位间走动"的演示，只换 client 渲染器，host 数据契约不变。

**数据源（三层，全 durable）**：
1. `subagent/start` / `subagent/end`（root scope 上的生命周期事件，payload `SubagentRunInfo { runId, provider, parentSessionId, id, local }`，`dsh-subagent/src/index.ts:158-168`、`manager.ts:1080`）→ 子代理名单与结局。
2. **子会话事件流**：`ctx.on('session/event', (session, event) => …)`（post-commit 追加 feed，`dsh-session/src/index.ts` 声明；作用域过滤：agent-scoped 监听只看本 agent 进入过的会话，**app 根作用域监听收全部**）→ 每个子代理的 `step/start` / `tool/call` / `tool/result` / `turn/end`。**此条须 M1 实测**（根 listener 是否真能收子会话事件；收不到则降级为"只在子会话页内显示自己的在场条"）。
3. 人类标签：子会话 `session/title`（自动标题）；无标题时用 root 日志里 `subagent` 工具 `tool/call` 的 `description` 前 40 字。

**状态派生**（每子代理，纯函数）：`spawned → thinking(step/start) → tool:<name>(tool/call→tool/result) → waiting(tool/call 超 M 秒无 result，或 gate meta 未决) → settled(ok|error|interrupted)`。"当前动作" = 工具名 + 参数摘要（文件路径/命令/web query 各截 60 字）；`waiting` 单独高亮——那是人需要出手的地方，与 §12 通知同一判据。

**传输**：host 侧 `presence.ts` 用内存快照（**不投影**——`sessionProjections` 只折本会话，跨会话收不到）：`ctx.provide('superagentPresence')` + `@Remote list({ rootSessionId })`；client 每 800 ms–1 s 轮询（页面 `visibilityState === 'hidden'` 时暂停）。上限：≤ 8 行（`maxActiveSubagents` 默认 8）× 每行最近 8 条动作；`settled` 保留 10 分钟后淘汰。

**边界**：只显示当前 root 会话树的 descendants；重启后内存清空（子代理已死，历史看 §19 投影与汇报）；不做跨会话聚合；不读真实 DOM 布局（不依赖选择器，避免跨版本漂移）。

**验收**：并发 3 个子代理时每行"当前动作"在 1 s 内更新；点行可跳子会话；收起态零遮挡；关掉面板不影响主流程；动作守恒——子代理停下后 rail 上的动作不再变化。

**实现回填（v0.7 · M5 实机通过）**：落地版不监听 `session/event`，数据直接取 `ctx.sessions.list()` 的 live 会话（插件 `inject` 显式声明 `sessions`；子会话按 `header.origin==='subagent'` + `header.parentSession` 上溯归树），动作由会话事件尾部派生（`turn/start`/`step/start`/`tool/call`/`tool/result`/`turn/end`），账本任务按 `owner === childSessionId` 关联并替换显示名。传输从"`@Remote` + 自持 Service"改为**认证连接通道**：`connection.fetch.register({ path:'/api/superagent/presence', methods:['GET','POST'], requestBody:'buffered' })`，client 每 1.5 s POST 轮询（`fetch('/api/superagent/presence')`）。踩坑：裸 `webServer.register` 的路由会被 connection 认证层挡成 401（见 D.5 v0.7 条）。已知差异：子会话 settle 被回收即从 rail 消失（**未实现"留 10 分钟"**）；点击跳子会话、hover 最近 3 条动作未做。


**估算**：host ~120 行 + client ~150 行，0.5–1 人日（不含动效）；P2，排在 M2 的"演示"切片，不进 M1 关键路径。

---

## 20. 子代理派发契约（原生 spawn API · 实证）

> 本节把 §4 角色 / §9 reviewer 路由 / §10 隔离落到 `ctx.subagents` 真实 API。事实源码实证（附录 A 增补）。**插件经 host 侧 `startActivation` 派发，不经模型面向的 subagent 工具**——故绕过用户面向允许清单（§9.1）；用**原生 `delivery:'parent'`**：运行时自动把 bounded settlement notice 投递进 lead 日志并 followup 唤醒（§19.4），既保持 lead 上下文经济（H10）又免去自造 intake。

### 20.1 派发 API

```ts
const activation = await ctx.subagents.startActivation({
  provider: 'spawn',                 // SpawnInProcessProvider，capabilities 全 true
  label: `worker:${taskId}`,         // catalog 短标签
  name: `w-${taskId}`,               // 可选，1–32 小写字母数字连字符，非 'lead'
  delivery: 'parent',                // 原生：settlement notice 自动入 lead 日志 + followup 唤醒（H10，§19.4）
  agentPreset: 'superagent-worker',  // 角色 preset 拥有 persona + 工具组合
  outputSchema: taskReportJsonSchema,// object-rooted；子 MUST 调 structured_output 提交
  agentOptions: { provider, model }, // host 侧路由（reviewer 跨模型）；合并过父 route
  cwd: taskCwd,                      // 相对父 cwd
  prompt: selfContainedTaskBlocks,   // 自包含任务（H7：剔除 lead 叙事）
  parent: leadAgent,
  signal: exec.signal,               // 取消通道
  maxDepth: 1,                       // 递归帽（worker 不再派子）
})
// activation: { childId, name, result: Promise<SubagentResult>, dispose() }
// delivery:'parent' 下运行时已把 settlement 投进 lead 日志（投影权威态来源，§19.4）；
// 插件 host 侧仍可 await activation.result 取 structured 做预算强制/写报告工件/交叉校验，
// 但**编排态只从日志投影派生**，不以 host 内存为权威。result 不因子级失败 reject（20.3）。
```

### 20.2 每角色派发参数

| 角色 | provider | agentPreset | outputSchema | agentOptions | delivery | maxDepth | 备注 |
|---|---|---|---|---|---|---|---|
| worker | spawn | superagent-worker | TaskReport | 继承父 route（或 task 指定） | parent | 1 | 按 kind 授权；allowedPaths guard；settlement 入 lead 日志 |
| integrator | spawn | superagent-integrator | IntegrationReport | 继承父 route | parent | 1 | 写合并目标；跑全量客观检查 |
| reviewer | spawn | superagent-reviewer | ReviewReport | **§9 发现的跨模型 route** | parent | 1 | 纯只读；独立新会话（spawn 天生 fresh，H19） |

- **spawn 子天生 fresh**："a spawned child starts fresh — never sees the parent conversation" → reviewer 独立性（H19）+ worker 上下文隔离（H7）**原生满足**，无需 fork。
- **preset 拥有 persona + 工具组合**：每角色 preset 内 `tools.restrict()` 裁工具 + `systemPrompt.section` 注角色行为（L3/L5）。
- **outputSchema 原生结构化**：子 scope 注册 `structured_output` 工具，子 MUST 调它提交（plain text 不算）；`attachStructuredRuntime` 两阶段提交（authoritative tool/result 成功后 commit）；成功 → `SubagentResult.structured` = 校验后回执。**H7 不解析自由文本，原生解决**。

### 20.3 失败分类（stopReason → H8）

`SubagentResult.stopReason`（merge-extensible，镜像 harness turn-end 词汇）：

| stopReason | 含义 | 插件处理 |
|---|---|---|
| `completed` | 正常完成 | 读 structured 回执；校验 planVersion；state→reported |
| `error` | 模型/传输失败 | **瞬时**（429 带 retry-after / 529 / 5xx / 连接重置）→ 退避+抖动重试 ≤3；**永久**（401/403/400 / spend-cap 429 `enforced_spend_limit_reached`）→ 立即 blocked 给人（C.7） |
| `max-tokens` | token 上限 | 超预算 → 两阶段收尾（20.5）；报 blocked 附已完成部分 |
| `aborted` | signal/dispose 取消 | 人 stop_task / pause → 标 stopped，不重试 |
| `refusal` | 子拒绝任务 | blocked 给人（附 diagnostic） |

- **`activation.result` 不因子级失败 reject**：模型/传输失败 resolve 成 `stopReason:'error'`；**仅 seam 无法表示的基础设施 fault 才 reject**（如 `PROVIDER_CHANGED` provider 被移除/替换）→ 单独 catch，标 blocked + recovery note。
- `diagnostic`（provider 非 assistant 失败详情，≤4096 字节，无凭证/文件内容）→ 附给人看的 blocker 说明，**不进 lead 模型上下文**（H10）。
- **只重试无副作用的请求级失败**；已写文件的 turn 失败走 blocked / 检查点恢复，不盲目重试（C.7，避免重复外部动作）。
- SDK 层 `max_retries=0` 或计入插件重试预算，**防双重放大**（C.7）。

### 20.4 墙钟与 token（原生计时 + 两阶段收尾）

- **墙钟**：读子会话 **`subagentTiming` 投影**（`stateOf(childSession).settledMs` = 已完成 post-descriptor turn 累计毫秒；`active.since` = 在跑 turn 起点）。**DSH 原生计时，插件不必自计时**（C.7）。host 侧另设单调时钟 deadline 做硬限宽限期。
- **token**：从子会话 `assistant/message.usage`（`TokenUsage`，随 assistant 消息走，无独立 usage 记录）**每请求最终累计、跨请求求和**。⚠ 两陷阱（C.7）：Anthropic 流式 usage 是**累计非增量**（取每请求最终值，勿逐 chunk 相加）；OpenAI 流中断缺 usage chunk（需 `stream_options.include_usage`）。
- **两阶段优雅收尾**（C.7，防硬杀致不一致状态）：
  - 软限（90% 预算）→ 经 `sendMessage` 注入收尾指令（"总结已完成、报 blocked"）。
  - 硬限（100%）→ 宽限期（参考 `SHUTDOWN_STOP_MS=10s`）后才 `dispose()` 强杀。
  - 不学 AutoGen `cancellation_token` 硬杀（致不一致状态）；优雅用外部终止信号。
- **turn 计数**：按 host 观测的 LLM 请求数计（不学 LangGraph superstep 语义，C.7）。

### 20.5 上下文经济（H10）

- **原生 `delivery:'parent'` settlement notice 天生 bounded**：`withResultDeliveryGuidance` 明示 "the parent does not receive your full transcript, tool output, or reasoning"——lead 只收一行 summary + 子最终答案 + 结构化回执，**H10 原生满足**（§19.4）。
- lead preset `tools.restrict()` 裁重活（不直接写代码/跑 build）；技术活派 integrator。
- 原始子输出留子会话 / 文件工件（`.superagent/reports/`）；lead 只读投影台账摘要（每任务一行）+ bounded settlement notice。
- `diagnostic` / 失败详情给人看；notice 中 diagnostic 虽入 lead 日志但 bounded（≤4096 字节、无凭证/文件内容）。

### 20.6 取消与生命周期

- `signal`（exec.signal）：发布前 reject 清理 partial resources；发布后取消剩余 turn。
- `activation.dispose()`：停且释放此 activation，幂等；teardown 失败 reject。
- ctx 事件 `subagent/start` / `subagent/end`（`SubagentRunEndInfo` + stopReason + lastAssistantMessage?）/ `subagent/provider-removed`。
- `sendMessage(sender, targetId, content, options)`：树内 steer（收尾指令 / 人捎话转达）。
- 人 stop_task → `dispose()` 对应 activation + 投影标 stopped（不重试）。
- pause → 停派发（不打断在跑 turn），deadline 顺延，paused 持久化跨重启。

---

## 21. 开源用户问题对策（v0.3 增补）

> 背景：插件将以上线 GitHub 的方式交给**陌生用户 + 陌生环境**。本章把 43 条"用户可能踩的坑"逐条转成守卫、提示、降级与文档；原则是**失败显式、可恢复、给下一步**，且**不假装是独立产品**。问题编号（1–43）沿用发布前清单，逐条映射见 §21.6。

### 21.1 六条发布原则

1. **Fail closed, fail loud, fail actionable**：拒绝必须带错误码、原因、修复步骤；不静默降级。
2. **Doctor before dispatch**：任何派发前先跑只读预检；预检不过不进入企划。
3. **Degrade explicitly**：无跨家族 reviewer、无检查命令、无 git 都要在卡片/台账显式标注，不伪装通过。
4. **Human gates are host-authored**：人闸门由 host 调 `ctx.userQuestions.ask`，模型不能跳/改/伪造（D7）。
5. **护栏不是沙箱**：allowedPaths/guard 防误写，不防恶意；不可信仓库不自动执行代码（D20）。
6. **默认能用，全部可覆盖**：零配置可跑示例；每个默认都有 `superagent.yml`/Config 覆盖点。

### 21.2 逐条对策（D1–D25）

#### D1 分发、preset 与 profile（问题 1/3/4）

**问题**：装了插件但没选 `SuperAgent Lead` preset，模型照常聊天、工具不存在；没有 DSH 的人以为能当 CLI 用；装错 profile。

**决策**：
- bundle 声明并安装 lead/worker/integrator/reviewer 四个 preset；README 首屏三行：需要 DSH **0.2.2-rc.1 及以上**（以 `engines.dsh` 为准，doctor 打印实际版本）、需要支持 tool calling 的模型、**不是独立 CLI/CI**。
- `superagent_doctor` 首查"当前会话 preset 是否 `superagent-lead`"；非 lead 调 `plan_submit` → `SA-E01`，给切换 preset 的具体菜单路径。
- lead preset 的 persona 首句写明用途；编排工具只注册在 lead scope（§6.2）。
- profile 检测：doctor 打印 profile 名与 `cordis.patch.yml` 路径；安装文档按 profile 给命令。

**验收**：新 profile 未选 preset → 明确错误 + 修复步骤；选了但模型无 tool calling → 同一错误码给模型建议。

#### D2 版本矩阵与上游漂移（问题 2/39）

**决策**：
- `engines.dsh` 锁 **`>=0.2.2-rc.1 <0.2.3-0`**（v0.4 更正：`2.0.24` 是桌面壳版本；运行时版本由 `dsh-app-boot/package.json` 提供，当前 `0.2.2-rc.5`）；peerDependencies 同范围；加载时 `MIN_DSH_VERSION` 检查，失败只提示不崩溃（`SA-E02`）。
- CI 矩阵：当前版 + 上一 minor；seam 契约测试覆盖 projection/guard/subagents/userQuestions。
- `superagent_doctor` 打印 DSH/Electron/Node/插件版本；issue 模板必填 doctor 输出。
- 维护：CHANGELOG + 迁移 note；seam 变更走 minor bump；**不承诺跨大版本**。

**验收**：旧版本加载给出单条可操作错误；矩阵 CI 绿。

#### D3 模型能力与降级（问题 7/8）

**决策**：
- 预检三能力：lead tool calling；worker tool calling + `structured_output`；reviewer `structured_output`。
- 探测顺序：`resolveModelInfo`/`listModels` 的 capability → 内置已知表 → `unknown`；unknown 要求用户在 Config 确认（`models.assumeCapabilities`）。
- reviewer 不支持 structured → `reviewer.mode='none'`，卡片显式"预审缺失"；**绝不解析自由文本冒充结构化**。
- 单供应商/同家族 → `crossFamily=false` + `failOnly=true`（pass 不作数，fail 只作建议），卡片标"同模型预审"或"预审缺失"。

**验收**：Ollama 模型在派发前被拒并给替代模型建议；reviewer 缺失不阻塞终验。

#### D4 权限阻断与解锁（问题 9）

**决策**：
- 子会话 approval 固定 `never` 是 DSH 机制（不是 bug）；沙箱拒绝表现为工具错误。host 在 settlement 里按 `blockedKind='permission'` 归类（含 "sandbox"/"denied"/"approval required" 模式）。
- 卡片给三步解锁：① 主会话切 `workspace-write` 或 `danger-full-access`；② 同 `attemptId` 重派；③ 或收窄 `allowedPaths`。**插件不自动提权**。
- 默认不把整个工作区设为 `danger-full-access`；只给建议。

**验收**：写工作区外被拒 → blocked 卡含解锁步骤，不静默 failed。

#### D5 工作区预检（问题 10）

**决策**：
- doctor 检查：git 仓库、dirty、monorepo、`.superagent` 可写、忽略规则。
- 非 git：默认拒绝（`workspace.allowNonGit=false`）；开启后禁用 checkpoint/回滚，卡片标注。
- monorepo：`workspace.root` 必填，allowedPaths 相对 root；doctor 建议 root。
- 脏树：企划前强提示；integrate 前要求 clean 或人显式确认。

**验收**：非 git 仓库给出开关；dirty 树不阻断但强提示。

#### D6 检查命令发现（问题 11）

**决策**：
- 发现顺序：`superagent.yml checks` > package.json scripts（test/build/lint/typecheck）> Makefile > pyproject > Cargo.toml > go.mod > 无。
- 结果写入 `plan.projectChecks` 与 integrator prompt；**模型不得自创命令**（prompt 只给发现到的命令）。
- 无命令：只跑 `git diff --check` + `git status --porcelain`，`noChecksNote` 必填，卡片标"无检查命令"。

**验收**：node/python/rust 三仓演示发现；无命令时卡片警告。

#### D7 人闸门权威化（问题 12）

**决策**：
- `plan_submit` / `request_acceptance` 在 `execute` 内调 `ctx.userQuestions.ask`；`intent.kind='plan-review'`（detail=计划/清单 markdown，approve 标签，source=被审产物的工具调用）或 `'approval'`。
- **记录（v0.4 修正）**：答案只从 `ask()` 返回值取，写入 `tool/result.meta.gate` 作为唯一 durable 记录；**不假设**平台会把回答写成 `user-question-reply` 消息。
- 校验：answers 的 id 必须匹配提问 id；planHash 必须等于当前；超时/abort 一律拒绝；**不存在"超时自动继续"**；重启后"有 tool/call 无 tool/result" → blocked 重问。
- `ask_user_question` 工具不用于闸门；worker/integrator/reviewer preset 无该工具（平台对 subagent 调 `ask` 抛 `DELEGATED_CALLER`，天然兜底）。

**验收**：超时 → 仍 PlanReady；伪造 selected → 拒绝；换计划内容 → hash 不匹配拒绝。

#### D8 计划规模/截断/质量（问题 13/14/15）

**决策**：
- Plan ≤48KB、任务 ≤24、单任务 brief ≤1200 字；超限 `SA-E06` + 拆分建议，不截断。
- plan_submit 参数用对象（非长字符串），host 写文件并算 hash；返回 taskCount/首波。
- 批准卡显示：目标、任务数、写任务数、预估成本、每任务验收条数；人可 replan。
- 任务 ≥3 或含写操作才走三步；1–2 个只读任务 → triage 建议直做（D10）。

**验收**：30 任务计划被拒并提示；小任务提示"可直接做"。

#### D9 手改与 hash（问题 16）

**决策**：
- host 计算 hash；检测到 plan 文件被外部修改 → 重算并展示 diff 摘要，要求人**重新批准**（新 questionId）。
- `plan_amend` 走差量；`plan diff` 人可读；不允许编辑 plan-vN.json 后继续。
- task.planVersion 冻结；不匹配 → blocked，不静默用新计划。

**验收**：手改后继续派发 → 拒绝并展示 diff。

#### D10 小任务 triage（问题 13）

**决策**：
- 企划入口先 triage：任务数 ≤2、无写、无跨文件 → 建议"主会话直接做或单 worker"，一键跳过编排。
- `triage.simpleTaskThreshold` 可调；不强制。

**验收**：示例小任务不产生三步开销。

#### D11 子会话人插话（问题 18）

**决策**：
- host 订阅子会话 `user/message`（source=person）→ 标 `contaminated`、注入"回到任务契约或报 blocked"、通知 lead；验收卡标"子会话被人插话"。
- README 不承诺"子会话只读"；明确"可围观，插话会污染证据"。

**验收**：在子会话发一句话 → 任务卡出现 flag。

#### D12 停止/长命令/孤儿（问题 19/22）

**决策**：
- pause 只停派发不打断 turn；stop_task 调 `ctx.subagents.interrupt(childId,{kind:'user'})`/`dispose()` 并释放槽位；Windows 清理进程树。**v0.4 更正**：人控入口落成 `/superagent pause|resume|stop|tell` 命令（`ctx.commands`，durable 审计），不再依赖"DSH 原生控件"，也不再列为 P2。
- worker prompt 禁 dev server；命令超时 5 分钟转后台，日志 `.superagent/run/<task>.log`；任务结束检查残留进程。
- 半写文件：settlement 前 `git status` 归因，未完成写标 interrupted 而非 done。

**验收**：stop 后无子进程残留；dev server 任务被拒/清理。

#### D13 动态冲突与共享产物（问题 20）

**决策**：
- dispatch 时对 **live running** 集合做 allowedPaths 相交检查（不只同波静态检查）；共享产物（lockfile/生成代码/schema）默认 `writeExclusive` 仅 integrator。
- 冲突 → 排队或拒绝，附冲突任务 id；integrator 合并后跑全量检查（§10.2）。

**验收**：两个 running 任务路径相交 → 第二个被拒。

#### D14 git 安全（问题 21）

**决策**：
- 所有 git 写操作 host 单点串行（跨进程文件锁）；不自动 stash/commit/push；integrator 显式 `git add <paths>` + 一次 commit。
- integrate 前检查：分支、dirty、hooks 超时、CRLF；checkpoint 指针写 `checkpoints.json`。
- 失败/冲突 → blocked 附冲突文件；不 octopus 合并。

**验收**：脏树合并被拒或需确认；hooks 超时不挂死。

#### D15 崩溃恢复与多会话锁（问题 23/24）

**决策**：
- `workspace.lock`（pid+sessionId+heartbeat TTL）；非持有者只读并提示。
- 启动 reconcile：running 无 settlement → interrupted；`superagent.resume` 给人三选：重派/标完成/放弃。
- `.superagent/sessions/<sid>/` 隔离；残留锁按 pid 存活检测清理。

**验收**：杀进程重启 → interrupted + resume 卡；两会话同开 → 第二个只读。

#### D16 验收聚合与"全绿≠可用"（问题 25/26/29）

**决策**：
- 默认按波聚合一张卡；任务详情折叠；无 blocker 时"全部接受"一键。
- 项目级 smoke（`projectChecks`）不过 → 卡片警告"全绿但项目不可用"，禁止一键通过。
- 校准：样本 <5 不显示比率；只显示"人推翻 N 次"；不自动调权重。

**验收**：10 任务一张卡；smoke 失败卡住。

#### D17 证据与回滚（问题 27/28）

**决策**：
- 证据用 workspace 相对路径 + 行号；导出包重写为包内相对路径，不暴露绝对路径。
- checkpoint：integrate 前记录 commit/tag；回滚是人执行 `git reset --hard <checkpoint>`，卡片给可复制命令；**不自动回滚**。

**验收**：卡片链接可点；回滚命令可复制。

#### D18 成本与预算（问题 30）

**决策**：
- 批准卡显示估算（任务数 × 平均 token × 静态单价）+ 硬上限 `budget.maxTotalTokens`。
- 软限 90% 注入收尾；硬限 blocked 待人加预算；台账显示累计 usage。

**验收**：估算与实际偏差在卡上标注；超限不静默继续。

#### D19 隐私、跨供应商与密钥（问题 31/32/33）

**决策**：
- 跨供应商 reviewer 首次弹一次确认"允许把代码发给 <provider>？"；可设 `never`。
- `.superagent/` 默认建议加入 `.gitignore`（doctor 提示，不自动改）；导出默认脱敏（绝对路径/`sk-`/token 模式）。
- 插件不额外注入密钥；文档写明"不要在会话环境放长期密钥"。

**验收**：首次跨供应商有确认；导出包抽查无绝对路径/密钥。

#### D20 安全边界、注入与供应链（问题 34/35/36/37）

**决策**：
- README 安全节：不可信仓库不自动跑测试/构建；仓库文本一律数据段；guard 是护栏不是沙箱。
- 实现：外部内容用分隔符包裹；reviewer 只读且禁止执行；allowedPaths 先 realpath 规范化（symlink/junction 解析后仍须在 root 内）。
- 供应链：npm 发布（非 git URL）、lockfile、无 postinstall、发布 provenance；安装文档核对包名。

**验收**：symlink 越界写被拒；注入样例不改变 reviewer 判定格式。

#### D21 可复现性（问题 38）

**决策**：
- `superagent_export` 打包 plan/reports/log 摘要（脱敏）；golden fixture 仓库 + 录制会话（不含密钥）。
- 单测不依赖 DSH；集成测试标 `@integration`；projection replay property test。

**验收**：CI 可跑单测；导出包可复现计划与判定。

#### D22 跨平台（问题 5）

**决策**：
- 路径统一 `path.resolve` + realpath + win32 小写比较；禁止 `~`/`/tmp`/盘符假设；工件 LF。
- shell 由 host 显式选择（`ComSpec` / `/bin/sh`）；CI 矩阵 windows/ubuntu/macos。

**验收**：Windows junction 越界被拒；三平台 CI 绿。

#### D23 命名与冲突（问题 6）

**决策**：
- npm 包 `dsh-plugin-superagent`；工具前缀 `superagent_`；投影 key `superagent*`；Config key `superagent`。
- 加载时检测冲突 key/工具名 → 报错不覆盖；README 兼容表。

**验收**：与常见插件同装不冲突。

#### D24 文档、license 与期望（问题 40/41/42/43）

**决策**：
- README（中英）：是什么/不是什么、5 分钟示例、模型要求、成本、安全警告、错误码排障表。
- CONTRIBUTING：无需 DSH 的单测；集成测试指南；issue 模板含 doctor 输出。
- LICENSE：MIT/Apache-2.0 + NOTICE（参考项目/DSH/论文引用）；不复制参考项目代码。
- 期望管理：明确"受监督编排，不是无人值守自主团队"。

**验收**：陌生人按 README 30 分钟跑通示例。

#### D25 非 code 任务（问题 17）

**决策**：
- kind ∈ code/doc/research/design/data，检查器分派：
  - code：test/build/lint；
  - doc：链接检查 + 文件存在 + 可选 markdownlint；
  - research：引用/来源字段必填；
  - design/data：产物存在 + schema 校验。
- 无检查器的 kind 标"仅人工验收"，不伪装客观绿。

**验收**：doc 任务不跑 npm test；research 缺引用 → 不通过。

### 21.3 新增配置与工件

`superagent.yml`（workspace root）：

```yaml
version: 1
workspace: { root: ., allowNonGit: false }
checks: { test: pnpm test, build: pnpm build, lint: pnpm lint, timeoutMs: 600000 }
models:
  worker: auto
  reviewer: auto            # auto | provider/model | none
  assumeCapabilities: {}    # 例：{ "ollama/qwen": ["tools","structured"] }
privacy: { crossProviderReview: ask }   # ask | always | never
budget: { maxWriteWorkers: 3, maxTotalTokens: 3000000 }
gate: { timeoutMs: 1800000 }            # 超时=拒绝
triage: { simpleTaskThreshold: 2 }
```

`.superagent/` 追加：`sessions/<sessionId>/{dispatch,reports,logs}/`、`locks/workspace.lock`、`checkpoints.json`、`blocked.json`、`doctor.json`、`exports/<ts>/`。

工具追加：`superagent_doctor`（只读）、`superagent_export`（脱敏打包）、`request_acceptance`（lead-only，请求终验）。

错误码（工具返回 `{code, message, fix, doc}`，README 有锚点）：`SA-E01` preset/能力、`SA-E02` 版本、`SA-E03` 闸门、`SA-E04` 权限、`SA-E05` 工作区、`SA-E06` 计划、`SA-E07` 检查、`SA-E08` 锁、`SA-E09` 插话、`SA-E10` 阻塞。

### 21.4 与既有章节的修订关系

- §6.2 / §6.4 / §19.5 / 附录 C.4：人闸门改为 host 调 `ctx.userQuestions.ask`（D7）；C.4 保留追溯。
- §5.1：Plan 增 `briefHash/scenarios/projectChecks`；Task 增 `title/brief/serves`；任务上限 24。
- §5.2：TaskReport 增 `attemptId/blockedKind/noChecksNote`；host 增 `contaminated`。
- §5.4：ReviewReport 去掉自报路由字段，host 盖戳。
- §11/§12/§13：增锁/阻塞队列/安全边界（D15/D16/D20）。
- §15/§17：MVP 与路线图增 M7（开源可用性）。

### 21.5 分期与上线门槛

- **P0（开源前，M7）**：D1–D5、D7、D10–D12、D15、D16、D22–D24、D26–D29（运行期安全网）。
- **P1（v0.3.x）**：D6、D8、D9、D13、D14、D17–D21、D25、D30–D31。
- **P2（远期/不做）**：富验收 UI、插件级暂停/停止控件、worktree 默认、自动回滚、独立 CLI、跨会话常驻、自动校准权重。

**Definition of Shippable（全满足才发 GitHub）**：
1. `superagent_doctor` 在 Win/mac/Linux 对示例仓库全绿；
2. 版本矩阵 CI（当前 + 上一 minor）绿，seam 契约测试覆盖 projection/guard/subagents/userQuestions；
3. 5 分钟 quickstart 让陌生人在干净 profile 跑通，README 含三条硬警告；
4. 43 条问题均有 D 映射，P0 项有实现或文档；issue 模板带 doctor 输出；
5. LICENSE/NOTICE 完成，导出包脱敏抽查通过。

### 21.6 43 条逐条对照

| # | 问题 | 对策 | 验收锚点 |
|---|---|---|---|
| 1 | 未选 preset | D1 | 错误 + 切换路径 |
| 2 | DSH 版本不匹配 | D2 | 加载检查 |
| 3 | 无 DSH | D1/D24 | README 首屏 |
| 4 | 装错 profile | D1 | doctor 打印 profile |
| 5 | 跨平台 | D22 | 三平台 CI |
| 6 | 重名冲突 | D23 | 加载冲突检测 |
| 7 | 模型能力不足 | D3 | 派发前预检 |
| 8 | 单供应商 | D3 | failOnly + 卡片标注 |
| 9 | 权限被拒 | D4 | blockedKind=permission + 解锁步骤 |
| 10 | 脏/非 git/monorepo | D5 | doctor + 开关 |
| 11 | 检查命令靠猜 | D6 | 发现表 + 只给命令 |
| 12 | timed 超时 | D7 | 超时=拒绝 |
| 13 | 小任务太重 | D10 | triage 建议 |
| 14 | 计划质量波动 | D8 | 批准卡 + 上限 |
| 15 | JSON 截断 | D8 | 48KB/24 + SA-E06 |
| 16 | 手改 hash | D9 | 重算 + 重新批准 |
| 17 | 非 code kind | D25 | kind 检查器 |
| 18 | 子会话插话 | D11 | contaminated flag |
| 19 | 刷屏/stop | D12 | stop/dispose |
| 20 | 文件冲突 | D13 | live 集合检查 |
| 21 | git 坑 | D14 | 串行 + checkpoint |
| 22 | 长命令/孤儿 | D12 | 超时 + 进程树 |
| 23 | 崩溃 | D15 | reconcile + resume 卡 |
| 24 | 多会话 | D15 | workspace.lock |
| 25 | 验收疲劳 | D16 | 波级卡 + 批量 |
| 26 | 全绿≠可用 | D16 | project smoke 阻断 |
| 27 | 证据是绝对路径 | D17 | 相对路径 + 导出重写 |
| 28 | 无回滚 | D17 | checkpoint 命令 |
| 29 | 校准误导 | D16 | 样本 <5 不展示 |
| 30 | 账单 | D18 | 估算 + 硬上限 |
| 31 | 跨供应商外发 | D19 | 首次确认 |
| 32 | 工件泄漏 | D19 | 默认脱敏 + gitignore 建议 |
| 33 | 密钥 | D19 | 不注入 + 文档 |
| 34 | 不可信仓库执行 | D20 | 警告 + 不自动跑 |
| 35 | prompt injection | D20 | 数据段 + reviewer 只读 |
| 36 | 路径绕过 | D20 | realpath 校验 |
| 37 | 供应链 | D20 | npm + lockfile + 无 postinstall |
| 38 | 不可复现 | D21 | golden + export |
| 39 | 上游漂移 | D2 | 矩阵 + 迁移 note |
| 40 | 贡献门槛 | D24 | CONTRIBUTING + 无 DSH 单测 |
| 41 | 文档/i18n | D24 | 中英 README + 5 分钟 |
| 42 | license | D24 | LICENSE/NOTICE |
| 43 | 期望管理 | D24 | 明确非自主团队 |

### 21.7 运行期安全网（D26–D31）

> 这些不是功能，是"跑起来以后不出事"的约束：D26–D29 为 P0（开源前），D30–D31 为 P1。它们不改变主流程，只补失控、挂起、授权、升级四个出口。

#### D26 硬停止与预算看门狗

**问题**：无插件级暂停/停止控件；DSH 的 stop 作用于当前 turn，子会话是独立 session，可能继续运行；预算只有估算。

**决策**：
- host 从 `assistant/message.usage` 累计项目 token；达到 `budget.maxTotalTokens` → abort 当前 lead turn → dispose 所有 running 子会话 → 标 interrupted → 台账记 `budget_exceeded`；**不自动恢复**，等人处理。
- 监听 `turn/end`（aborted/interrupted）→ 同样 dispose 子会话；`dispatch` 的 `meta` 记 `disposedChildIds`。
- 软暂停（v0.4）：**首选** `/superagent pause|resume` 命令折叠 `command/run`（durable、人 authored）；兼容兜底——person 的 `user/message` 内容匹配"暂停/pause"→ `paused=true`、"继续/resume"→ `paused=false`。`dispatch`/`request_acceptance` 的 execute 检查 `paused` → `SA-E11`；模型无法伪造 person source / command，无法自行解除。
- 每任务 deadline 到达 → 先 abort 子会话再标 interrupted，重试按 D12。
- **M0 实测**：host 能否枚举/终止 running 子会话；stop/turn-end 是否波及子会话；`user/message` 的 person source 字段与 content 形态。

**验收**：硬限触发后 ≤1 turn 内无 running 子会话；stop 后无残留；paused 下 dispatch 被拒；模型无法清除 paused。

#### D27 闸门环境与超时

**问题**：阻塞闸门在无 answerer 的 headless/CI 环境会挂起或报错；timed 自动通过会绕过人。

**决策**：
- `superagent_doctor` 检查 `ctx.userQuestions` 与 answerer；缺失 → `SA-E01` + 指引"使用交互式 GUI/TUI 会话"，在 PlanReady 前失败，不挂住。
- 闸门带 `AbortSignal` + `gate.timeoutMs`（默认 30 分钟）；超时=拒绝并留痕；选项含"取消"；**禁止 timed 语义的自动继续**。
- 同一 lead 会话同时最多一个 pending gate（状态机保证）；重复 ask 幂等返回同一 questionId。
- **M0 实测**：无 answerer 时 ask 的行为；abort 时 ask 的结算；超时后旧问题是否还能被回答。

**验收**：无 answerer 报错不挂起；超时后状态仍 PlanReady；旧 questionId 不能推进状态。

#### D28 执行授权与 workspace.trust

**问题**：在仓库里跑测试/构建=执行仓库代码；approval=never 下无人拦。

**决策**：
- 计划批准卡列出**将执行的确切命令 + cwd**；人批准计划=授权执行这些命令。
- `superagent.yml checks` 是唯一默认可执行来源；从 scripts/Makefile 发现到的命令只作建议，需人在计划批准时确认。
- `workspace.trust: trusted|untrusted`（默认：git 仓库且 tree clean 为 trusted，否则 untrusted）；untrusted → 不执行任何仓库脚本，只 `git diff --check`/静态检查，卡片标"测试未执行"。
- 子会话沙箱继承主会话；文档写清 `workspace-write` 下执行脚本仍等于本机执行仓库代码。

**验收**：untrusted 仓库不跑 `npm test`；卡上命令与实际执行一致；未列出的命令被拒。

#### D29 升级迁移

**问题**：插件升级后 `stateVersion` 不匹配，旧会话投影/恢复可能失败。

**决策**：
- 1.0 前 `stateVersion=1`，升级不改状态形状。
- 版本不符时：优先**忽略 checkpoint、从事件全量重放**；不支持则旧会话只读 + 提示新开会话，不崩溃。
- CI 加 golden session log 跨版本 replay。

**验收**：旧 checkpoint + 新插件 → 重放成功或明确只读；无异常栈。

#### D30 非 git 快照

**决策**：dispatch/integrate 前对 `allowedPaths` 打 tar 到 `.superagent/snapshots/<attemptId>.tar`（`snapshot.maxMB` 上限）；回滚=解包；卡片给可复制命令。git 仓库仍优先 checkpoint。

**验收**：非 git 回滚成功；超限拒绝并提示。

#### D31 能力 probe 与并发预检

**决策**：
- `superagent_doctor --probe`（可选）：发一次 trivial `structured_output` 子会话（低成本）验证 worker/reviewer 能力；失败不缓存；默认不开。
- doctor 读 provider 并发/`depthLimit`（**已核实：`SubagentService` 默认 `maxActiveSubagents=8`，超限抛 `subagent limit reached`**）；`dispatch` 超限排队；`startActivation` 失败按退避重排，不丢任务。

**验收**：probe 能区分支持/不支持；超并发任务排队而非失败。

---

## 附录 A：关键源码锚点（已实证）

- `dsh-tool-subagent/src/index.ts:286-298`：`requiresRoutePreflight = hasDelegationModelRequest || hasConfiguredLlmSelection`；configured 路由透传。
- `dsh-tool-subagent/src/model-selection.ts:107`：`if (!hasDelegationModelRequest(request)) return configured`。
- `dsh-tool-subagent/src/model-selection.ts:136-150`：`assertAllowedModelSelection`（policy undefined→仅 parent 路由）。
- `dsh-tool-subagent/src/model-selection.ts:188-192`：`preflightChildLlmRoute` → `llm.resolveCallConfig`（存在性）。
- `dsh-tool-subagent/src/model-selection-settings.ts:25-76`：`SubagentModelSelectionConfig`，`enabled` 默认 false，`allowedModels` 默认 []；agent/created 继承/记录 policy。
- `dsh-tool-subagent/src/list-models.ts:24,66,81`：`llm.listProviders()` / `llm.listModels(providerId)`。
- `dsh-agent-team/README.md`：任务板 / compare-and-set / 共享 checkout 不隔离。
- practices.md：sessionProjections / tools.guard / agent.ctx effect / 不 append 新事件 / Config 跨升级。
- compositions.md + composition-reference.md：preset 声明格式 / patch 方言 / Host vs preset 放置。
- `dsh-subagent/src/index.ts:259/267`：`startActivation(spec: SubagentActivationSpec): Promise<SubagentActivation>`；`SubagentActivationSpec` 含 `provider/label/name?/childId?/signal/delivery:'parent'|'caller'` + `SubagentStartRequest`（cwd/agentPreset/prompt/parent/agentOptions/outputSchema/maxDepth）。
- `dsh-subagent/src/types.ts:241-286`：`SubagentStopReasonMap`（completed/aborted/error/max-tokens/refusal）；`SubagentResult{output,structured?,diagnostic?,stopReason}`；`SubagentRun.result` 不因子级失败 reject，仅基础设施 fault reject。
- `dsh-subagent-spawn-in-process/src/index.ts:38-44`：`SpawnInProcessProvider.capabilities` 全 true（agentOptions/agentPreset/outputSchema/depthLimit）；spawn 子 fresh 不见父上下文。
- `dsh-subagent/src/projection.ts`：`subagentTimingProjectionDefinition`（key `subagentTiming`，stateVersion 3，fold turn/start+descriptor+turn/end → settledMs/active）；`subagentIdentityProjectionDefinition`（key `subagent`，last-wins，malformed→null 哨兵）；`ProjectionDefinition{key,stateSchema,init,apply,wire,stateVersion}` 范式。
- `dsh-subagent/src/structured.ts`：`STRUCTURED_OUTPUT_TOOL='structured_output'`；`attachStructuredRuntime(childCtx,schema,canComplete)` 两阶段提交；子 MUST 调 structured_output 提交，plain text 不算。
- `dsh-session/src/types.ts:287` `SessionEventMap`：`tool/call{callId,name,arguments}` + `tool/result{message,error?,meta?:JsonValue}`（meta 工具私有、isJsonValue 校验、replay 复现）；`assistant/message{usage?:TokenUsage,interrupted?}`（usage 随消息走无独立记录）；`turn/end{reason}`；`user/message`（source 区分人/inject/goal）。
- `dsh-agent/src/types.ts:104`：`agent/inbox/spliced{target,start,removedCount?,inserted:UserMessage[],outcome?}`（投影先于 Session.append 应用）；`agent.inject` 不唤醒 / `agent.followup` 唤醒（practices.md）。
- `dsh-subagent/src/index.ts:450` `prompt(request,signal)`：inbox 投递带 `{source,signal,delivery}`；queue→later turn / steer→nearest step；cold resume 满拒 `subagent/delivery-unavailable`。
- **`dsh-subagent/src/continuation-messages.ts:29-46`**：`SubagentSettledMessageSource{kind:'subagent-settled',form:'notice',summary,stopReason?,senderSessionId}`，注册于 `MessageSourceMap`（dsh-llm 增补）；刻意区别于 `AgentMessageSource{kind:'agent-message',form:'relay'}`（"manager stating what became of the child" 非子自选措辞）。
- **`dsh-subagent/src/continuation-messages.ts:83-96`** `withResultDeliveryGuidance(prompt)`：追加 "Your final answer is delivered automatically if your parent is still online... the parent does not receive your full transcript, tool output, or reasoning"（H10 原生 bounded）。
- **`dsh-subagent/src/continuation-messages.ts:141-169`** `createSettlementMessage(childId,childName,terminal:SubagentResult,...)`：durable user-message = settlementSummary 一行 + closingText（除非 omitClosingText）+ `Structured result: ${JSON.stringify(terminal.structured)}` + diagnostic；`source:{kind:'subagent-settled'}`。
- **`dsh-subagent/src/manager.ts:675-687`** `sendWaking(parent,message,delivery)`：deliver + wake；非 resident 父 → `delivery==='steer'?parent.steer:parent.followup`（**settlement 经 followup 自动唤醒 lead**）。`manager.ts:408-411`：`delivery!=='caller'?withResultDeliveryGuidance(prompt):prompt`。`manager.ts:439`：仅 parent-delivered 入 catalog 持 name。
- **`dsh-subagent/src/activation.ts:148-160`** `captureLocalResult(activation)`：`finalAssistantOutput(snapshotEvents(outputStart))`；stopReason=failureAt?'error':epochStopReason；structured=attachment.captured().value；**请求 outputSchema 无捕获且 completed→'error'**。`activation.ts:80-84` omitClosingText（子最后动作是给父的消息且无新 input）。
- **`dsh-tool-subagent/src/index.ts:326-334`**：模型面向 subagent 工具 `delivery:'parent'`，立即返回 `{kind:'activation',name}` 不 await result（"runtime owns result delivery and resource cleanup"）。
- **`dsh-subagent/src/lifecycle.ts:25-29`** `LifecycleEmitter`：`subagent/start|end|provider-removed` 经 `ctx.events.dispatch('emit',[carrier(parent),name,info])`——host 侧 ctx 事件，插件可 `ctx.on` 监听作触发（非状态派生）。
- **v0.4 增补（闸门/版本/守卫）**：`dsh-user-questions/src/index.ts` `assertLiveRoot`（`CALLER_NOT_LIVE`/`DELEGATED_CALLER`）、`ask()` intent 校验（`BAD_INTENT`/`EMPTY_QUESTIONS`/`NO_PROVIDER`）、`askTimed()`（`BAD_TIMEOUT`/`DUPLICATE_WAIT`/`{pending:true}`）、`answer()`（`REPLY_QUEUED`/`BAD_ANSWER`，只认 projection 中 `state==='continued'` 的题）。
- `dsh-user-questions/src/projection.ts`：`ASK_USER_QUESTION_TOOL='ask_user_question'`，折叠 `tool/call` 的 open 题；**插件自造 ask 不入该投影**。
- `dsh-client-ui-user-questions/src/client/index.ts:207`：`answerQuestion()` → `createWaterfallRequest` + `cards.ensure`，回答直接 resolve 不回写消息；`:286 publishContinuedQuestions()` 仅在 projection 可作答调用上走 `remote.userQuestions.answer()`（会写消息）。
- `dsh-subagent/src/child-agent.ts:97`：`resolveChildAgentOptions(parent, requested, childDepth)` 合并父路由 + 请求值 + `subagentDepth`，无白名单。
- `dsh-subagent/src/index.ts:194`：`SubagentService.Config = { maxDepth: 1, maxActiveSubagents: 8 }`；`activation.ts:23 reserve()` 超限抛 `subagent limit reached (active child limit: N)`。
- `dsh-app-boot/src/plugin-compatibility.ts:44/52`：`getDshRuntimeVersion()` 读 app-boot 版本；`semver.satisfies(runtimeVersion, range, {includePrerelease:true})`。

## 附录 B：讨论溯源

- 三步走编排 + 五项决策：用户 m00204 / m00216。
- 跨模型审核提议：用户 m00223。
- 免配置调已有模型：用户 m00272。
- 批准本大纲：用户 m00288。
- H1–H21 漏洞清单与逐条解法：见压缩块 b3。
- 开源用户 43 问与 D1–D25 对策：用户 m00133 / m00136；§21。
- 允许清单机制源码调研 + agent-team：见压缩块 b4。

---

## 附录 C：八个开放问题的集思广益方案（v0.1 决议）

> 来源三路：① 参考项目 `dsh-superagent-prototype` 源码取证；② 互联网可行方案（两个调研子代理，标注 [实证]/[工程]/[外推]）；③ DSH 安装内部 API 取证。每问给出：参考项目做法 → 外部方案 → DSH 机制 → **MVP 推荐** → 升级触发 → 取舍。证据 URL 见 C.9。

### C.1 Q1 — reviewer"能力档 ≥ worker"如何判定

**参考项目**：角色模型是**配置的**（`src/policy.ts:70` `RoleModelSchema{provider,model,reasoningEffort?}`，eval.model / executor.model 默认 null），经 `src/app/role-models.ts:8` `resolveRoleModel` → `ctx.llm.resolveCallConfig` 解析，注释明言"catalog membership is not a restriction"。**无自动能力判定**——operator 自己选。

**外部方案**：
- "judge ≥ worker"**不是定理**：Prometheus 13B 专用裁判在明确 rubric + 参考答案下可达 GPT-4 级人类一致率 [实证 arXiv:2310.08491]；PoLL 小模型陪审团胜过单 GPT-4 [实证 arXiv:2404.18796]。
- 但弱裁判的真实风险是**锚定（anchoring）**：《Review Rarely Beats the Stronger Model》12 模型 48 对组合，review 仅在 96 方向中 9 个胜过更强模型单独作答，能力差越大越差——评审者跟随生成者、丢弃自己本来正确的答案 [实证 arXiv:2610.15897]。→ 弱裁判倾向给 worker 盖橡皮图章，其 pass 证据价值低。
- 可程序化获取的能力元数据：LMArena Elo（HF `lmarena-ai/leaderboard-dataset`，CC-BY-4.0，datasets-server `/rows` 免 key，含 coding 分类榜）；Artificial Analysis Intelligence Index（Data API `GET /api/v2/language/models` 返回 `artificial_analysis_intelligence_index`，需 key）。坑：头部 Elo 差仅 ~20 分区分度有限；偏好分 ≠ 代码正确性，优先 coding 分类。

**DSH 机制**：`ctx.llm.listProviders()` / `listModels(id)` / `resolveModelInfo` 可运行时枚举用户真实路由（`dsh-tool-subagent/src/list-models.ts:24,66,81`）。

**MVP 推荐（两层元数据 + 内置静态快照，零配置不依赖实时网络）**：
1. **家族层**：provider 前缀 / canonical_slug（供去相关，见 C.6）。
2. **能力层**：内置一份 Arena coding 榜 + AA Index 的**静态快照**（随插件发布），允许联网刷新；按模型 ID 匹配打 tier。
3. **未知 ID**：命名启发式（flagship/mini/nano、opus/sonnet/haiku、版本号）兜底，识别不出记 `tier=unknown`（**不是弱档**）。
4. **非对称安全规则**：`tier ≥ worker` → 正常裁判；`tier < worker` 或 `unknown` → 自动降级 **fail-only**（其 pass 不作任何自动通过依据，人终验照常；其 fail 只触发返工/重审并标"弱裁判意见"）。最坏只增加工作量，不会误放行。

**升级触发**：用户配置 `reviewer.mode=fixed` 显式指定强裁判；或联网刷新快照。
**取舍**：不追求精确能力标尺（无权威标准）；用"保守降级 + 人终验兜底"换零配置可用。非对称权重属 [外推] 但有锚定/false-pass 实证支撑。

### C.2 Q2 — agent-team 任务板直接挂 vs 自建轻量 DAG

**参考项目**：**不用 agent-team**。自有 Engine + Tickets + Assignments + stage 机（`src/core/{engine,tickets,assignments,stage}.ts`）+ SQLite effect 队列驱动。

**外部方案**：shard-code（LLM 分解 DAG + 每子任务独占文件所有权 + worktree 并行派 Claude Code/Aider/Cursor）[工程]；aider 多任务队列经验：顺序派、每任务一 commit，真并行须各自 worktree [工程]。→ DAG + 独占所有权是共识，但是否复用现成任务板取决于宿主。

**DSH 机制**：`dsh-agent-team` + `dsh-tool-agent-team` 提供持久共享任务板：任务带依赖、依赖全完成才可 claim、claim/complete/release/reopen 全 compare-and-set、root 可 reassign、文件 hints 重叠只警告不阻塞、maxTasks 默认 256。**但**：成员共享一个 checkout、不建隔离目录、不跨进程、不自动释放 owner；Team 模式默认关（需根会话开启或 `defaultEnabled:true`）；任务变更不唤醒 `wait_agent` 需 `send_message` 驱动。

**MVP 推荐：先自建轻量 DAG，不挂 agent-team。** 理由：
- 我的 DAG 极小（`readyTasks(plan,ledger)` 纯函数 + 台账槽位），plan 已内嵌 deps，环检测在 plan_submit 做——自建 ~100 行，无额外依赖。
- agent-team 引入 Team 模式开关依赖 + 共享 checkout（与 H6 隔离冲突）+ 不唤醒语义（需额外 send_message 驱动），对薄插件是净负担。
- agent-team 的价值（跨会话持久任务板、多 root 协作）在"单主会话编排"场景用不上。

**升级触发**：需要跨会话/跨重启持久任务板、或多主会话协作时，再挂 agent-team 复用其 compare-and-set 任务板，H5 改由它承载。
**取舍**：自建轻量 DAG 更薄更可控；放弃 agent-team 的现成 CAS 与持久板，但 MVP 不需要。

### C.3 Q3 — MVP allowedPaths + guard 够不够（多 worker 写同仓 git 冲突）

**参考项目**：**每工单独立工作目录**隔离（`src/executor/dsh.ts:1,97`：`directory=join(executionRoot, ticketWorktreeName(name,id))`）。`worktree_name` 只是命名约定（`src/app/assessment.ts:19`：1–4 词 kebab ≤32 字符），**实际工作区由 operator 配置的 `prepare` 命令创建**（可为 `git worktree add`/clone）。`src/infra/environment.ts:4` 自认"Provides default-path guardrails rather than an OS-level security boundary"。即参考项目**默认就走独立目录 + 可选 worktree**，不靠纯路径守卫。

**外部方案（关键实证）**：
- **路径守卫挡不住 shell 间接写**：Claude Code 官方 worktree 文档原文 "None of them tracks which files a shell command writes"——`cp`、shell 重定向等非 git 写不被路径守卫拒绝；permissions deny 只覆盖点名文件的命令，不覆盖 `grep -r . ` 或任意子进程，官方结论需配 OS 沙箱才完备 [官方+实证]。
- **路径不重叠仍 git 冲突真实存在**：① 语义/接口冲突——STALE benchmark《Passes Alone, Fails Together》构造耦合任务干扰率 97%（真实 Django PR 对仅 1/834，频率高度依赖耦合度），一条"描述已完成并发改动"的通报可恢复 82% 运行 [实证 arXiv:2609.25396]；② 共享 `.git` 锁竞争——multica 真实 bug：进程内 mutex 无法跨进程串行化 git，脏 repo 上 2 并发 prepare 约 2/3 概率 `git stash create` 输掉 `index.lock`，git 报 exit 1 且 stderr 空 [实证]；`.git/index.lock` 是所有 staging 操作互斥锁，pre-commit 钩子可持锁 20+ 分钟阻塞所有并行 agent [工程]。
- 五类机制适用规模：路径守卫（2–3 写 worker 短任务低耦合）< worktree（2–6 写 worker 需独立测试，共享 `.git` 故 git 操作仍撞锁）< 容器/VM（不可信代码/多租户/弹性大规模，安全上限最高但 Windows 宿主支持弱）。文件锁只适合串行化共享资源不适合通用隔离；CoW 薄插件不值得自建。

**DSH 机制**：`agent.ctx.tools.guard()` 同步拒绝越界写；`tools/pre-execute` waterfall 可返回 `ask`；DSH 自有 sandbox（workspace-write / danger-full-access）是 OS 级边界。

**MVP 推荐：allowedPaths + guard 起步，但必须补四件事**（否则 guard 是纸糊的）：
1. **派单文件集不相交检查**：plan_submit / dispatch 时校验同波写任务的 allowedPaths 两两不相交（独占所有权，shard-code 模式）。
2. **guard 覆盖 shell 间接写**：规则覆盖 Bash 的 cwd / 重定向目标 / git 重定向（`git -C`、`--git-dir`、`GIT_DIR`、`GIT_WORK_TREE`）；**无法静态验证去向的命令直接拒绝**（承认 Claude Code 同款局限，不假装完备）。
3. **所有 git 写操作 host 单点串行**（add/commit/stash 经队列或**跨进程文件锁**，proper-lockfile；进程内 mutex 不够——multica 教训）。
4. **共享可变产物收归 integrator 独占**：lockfile / 生成代码 / schema 划为"仅 integrator 可写"或合并后统一再生成。
5. **integrator 合并后全量客观检查**作为语义冲突唯一可靠检测网（见 C.3 合并策略）；worker 完成时向后续 worker **通报接口变更**（STALE 82% 恢复率）。

**升级触发**：写并发 > 3；任务需独立跑测试；guard 被 shell 间接写绕过；共享 `.git` 锁竞争 → **每任务 git worktree**（学 Claude Code：baseRef fresh/head、`.worktreeinclude` 复制 .env 等 gitignored 文件、完成时 git 检查有改动保留分支待清扫/干净立删、`git worktree lock` 防并发清扫）。容器/VM 留给不可信代码场景，MVP 不做。
**取舍**：纯 guard 不够（挡不住语义冲突/共享产物/shell 间接写/git 锁），但"guard + 独占所有权 + git 串行 + 组合态全量检查"在写并发 2–3 规模有官方先例（Claude Code、GitHub merge queue）与实证（STALE、multica）支撑，是可行 MVP；worktree 是自然进阶非必需起点；容器解决安全威胁模型而非并发正确性，薄插件不必引入。

**合并策略（integrator 怎么合）**：业界成熟模式 = **串行化 + 组合态验证**（GitHub merge queue：逐个对"branch + 前面所有已入队 PR"组合跑 CI，绿才真合）[官方+工程]。推荐：integrator **按序合并**（一次一个 worker 分支），每合一个跑快速冒烟、全部合完跑全量客观检查；文本冲突自动 rebase **至多一次**，失败或全量检查挂 → 标 blocked 升级给人（附冲突文件与失败测试）；**不要一次性 octopus 合并，不要用"各 worker 单独绿"替代组合态绿**（H12 的实证依据）。

### C.4 Q4 — 人-only 操作 UI 放哪个 slot

> **v0.3 修订（§21 D7）**：本节"全走 ask_user_question"的结论被源码推翻——模型面向工具 schema 只保留 `id/question/header/options/multi_select`（`dsh-tool-ask-user/src/index.ts:100-110`），`detail`/`intent` 被丢弃；人闸门改由 host 在工具 `execute` 内直接调 `ctx.userQuestions.ask()`（plan-review intent）。下文保留作追溯，**以 §21 为准**。

**参考项目**：厚 Web 面板（`docs/005-panel.md`：sidebar "Superagent"，tabs Overview/Source/Trigger/Eval/Execution/Settings；`src/app/views/*.ts`）。三问"现在需要我吗/系统健康吗/一件工作的历史"。薄插件不需全面板。

**外部方案**：无直接先例（DSH 特有）。通用原则：人控操作用宿主原生交互面，不自建平行 UI。

**DSH 机制**：`dsh-client-ui-slots` = slot 注册纯核心（React-free，配 ui-renderer 渲染）。五种 SlotKind = single/list/keyed/chain/hoc；SlotScope = root/session-maybe/session。`SlotMap` 声明为空，消费者经 `declare module` 增补。API：`ctx.slots.inject`（ui-renderer）、`ctx.slots.registerFactory()`、`renderFactorySlot()`、`useFactorySlot(name,fallback)`、store seat `defineStore({init,actions})`。**声明纪律**：声明 slot 即认领（仅该 entry 可渲染该 key），注册未声明 slot / 重复声明 / chain 无 select 则加载时抛错。设置页包：`dsh-client-ui-settings-{subagent,plugins,models,general,...}`。

**MVP 推荐：零自定义 UI，人-only 操作全走 `ask_user_question`。**
- `plan_approve` / `accept`（逐项裁决）由 host 调 `ctx.userQuestions.ask`（plan-review / approval intent）呈现；`pause` / `stop_task` / `replan` **改用 `/superagent` 命令**（v0.4：命令面板零 UI 成本且自带审计，见 §6.2）。**不暴露给模型**（工具面 §6.2）。
- reviewer 配置（mode/provider/model）插 `dsh-client-ui-settings` 设置页（复用现成设置 slot，声明纪律由父级满足）。
- 验收卡片 MVP 用 ask_user_question 的 question + options 承载（清单 + 证据 + 预填判定 + 逐项裁决），不画自定义 React 组件。

**升级触发**：需要富验收卡片（diff 预览、证据内联、批量裁决）或常驻 pause 按钮 → v0.2 经 `ctx.slots.inject` 注册组件进父级声明的 session-scoped slot（确切 slot key 需父级 SlotMap，M0 时 inspection 确认）；用 host theme tokens（`--dsw-alias-*`），勿 require client-ui-primitives。
**取舍**：ask_user_question 零 UI 成本、跨宿主一致、天然人-only；放弃富卡片体验，但 MVP 验收频率低（每任务一次），文本卡片够用。自定义 slot 留 v0.2。

### C.5 Q5 — 插件数据放哪个 storage service

**参考项目**：**自有 SQLite**（`src/app/store.ts`：`node:sqlite DatabaseSync`，WAL/synchronous=FULL，SCHEMA_VERSION=11，表 trigger/disposition/thread/ticket/decision/outbox/effect；effect 表 = 持久副作用队列；`src/kv.ts` typed KV `record<V>(key)`/`family<V>(prefix)`；proper-lockfile 锁 stateDir）。这是**厚运行时**跨会话常驻态，薄插件不应复制。

**外部方案**：无直接先例（DSH 特有）。通用原则：派生缓存 vs 持久记录分离；不建第二事实源。

**DSH 机制（三层，已实证存在）**：
1. **`sessionProjections`**：编排态从 committed session events 派生（纯 apply + stateVersion），fork/resume/replay 重建。**不 append 新事件 type**（practices.md §21）。
2. **文件工件 `.superagent/*.json`**：plan / reports / acceptance / ledger 快照，结构化、人可读、git 友好。
3. **`ctx.storageDomain`**（`dsh-storage` hub + `dsh-storage-json` backend + `dsh-storage-domain`）：schema 校验 KV 域，**host-only、对模型/agent loop 不可见、不加 session 事件**。`defineDomain({name,version,tables:{t:domainTable(zodSchema)}})`；`await ctx.storageDomain.open(spec)`；`domain.table('t').put/get/update`；读同步内存、写 durable-before-resolve 并按序发 `domain/changed`。最小组合：`dsh-storage` + `dsh-storage-json`(config.root) + `dsh-storage-domain`(config.backend:json)。用途：workspace 记录、session sidecar、须跨重启存活但非会话事件的应用态。另有 `ctx.sessionPersistence`（会话日志 seam，JSONL .jsonl.zstd）与 `ctx.workspaceRegistry`（项目目录 + 会话归属）。

**MVP 推荐：三层分工，不自建 SQLite。**
- **编排态**（状态机/台账/槽位/reworkCount）→ `sessionProjections` 从日志派生（唯一事实源原则）。
- **工件**（plan-vN / task_report / integration / review / acceptance）→ `.superagent/` 文件（人可读、可审计、git 友好、厚迁移时原样搬）。
- **跨会话持久记录**（reviewer 校准统计：按裁判模型分桶的人推翻率；ledger 历史快照）→ `ctx.storageDomain`（schema 校验、durable、不发 session 事件）。MVP 若校准统计仅会话内，可暂用文件，v0.2 跨会话校准时挂 storage-domain。

**升级触发**：转厚运行时（跨会话常驻 + 外部事件驱动）→ 才考虑自有 SQLite + effect 队列（参考项目形态）。
**取舍**：薄插件用 DSH 现成三层（投影/文件/storageDomain）省掉 SQLite + 迁移 + 锁的复杂度；放弃参考项目的跨会话常驻能力，但 MVP 不需要。storageDomain 是 DSH 官方"非会话持久态"正路，优于自建文件 KV。

### C.6 Q6 — provider/model ID 如何映射"家族"（网关别名掩盖）

**参考项目**：无家族判定（角色模型 operator 配置，跨家族由人选）。

**外部方案**：
- **OpenRouter Models API 对"网关别名掩盖家族"最直接** [官方]：`GET /api/v1/models`（公开）、`GET /api/v1/models/user`（**只返回该 key 有权访问的模型——与插件"运行时从已授权模型发现"完全同构**）；每条含 `canonical_slug`（别名 → 真实 checkpoint，如 `anthropic/claude-3.5-sonnet` → `anthropic/claude-3-5-sonnet-20241022`）、context_length、pricing、supported_parameters；`~` 前缀滚动别名、`:free`/`:batch` 变体；`/endpoints` 见各后端 quantization（fp8 可能削弱裁判质量）。
- Provider 官方家族表作静态兜底：OpenAI / Anthropic / Gemini models 文档。
- 按 ID 命名规律打家族标签无权威标准 [工程启发式]；网关自定义别名可任意掩盖 → 启发式只兜底，识别不出记 unknown。
- 跨家族去相关有实证：PoLL 不相交家族陪审团家族内偏差更小 [arXiv:2404.18796]；同家族自我偏好有因果机制 [arXiv:2404.13076]。

**DSH 机制**：`ctx.llm.listModels(providerId)` 只返回 `{provider,id,name,description?,inputModalities?,badge?}`（v0.4 核实：**无厂商/家族字段、无价格**），canonical 信息并不存在，必须外部映射或人工配置。用户网关（如 new-api）的别名（qwen4-max / qwen4-max-preview / deepseek-v4.1-flash-1017）可能掩盖真实家族。

**MVP 推荐：三层家族判定，unknown 保守。**
1. **优先 provider 前缀 / canonical_slug**：DSH llm 元数据若返回 canonical 直接用；OpenRouter 网关可查 `/models/user` 解析别名。
2. **内置静态家族映射表**（随插件发布）：常见模型 ID → 家族（qwen/gpt/claude/gemini/deepseek/llama...），覆盖用户网关别名。
3. **命名启发式兜底**：识别不出记 `family=unknown`。
4. **unknown 保守处理**：family=unknown 的裁判**不算跨家族**（去相关收益不确定），按"需人终验 + 裁判 fail-only"处理；宁可标"同家族/未知家族预审"也不假装跨家族。

**升级触发**：联网刷新家族表；或用户 `reviewer.mode=fixed` 显式指定已知跨家族裁判。
**取舍**：不追求精确家族解析（网关别名无统一标准）；用"静态表 + 启发式 + unknown 保守"换零配置。同家族换版本去相关收益小（自我偏好因果证据），故家族判定宁可保守。

### C.7 Q7 — host 计时与子会话 turn 同步误差 + tokenCap 从 usage 累计

**参考项目**：**预算从原生会话事件观测，非 host 侧 token 计数**。`src/app/retry-health.ts` RetryHealth 投影 observe turn/start、turn/end、step/start、llm/retry、llm/retry-started、assistant/message；budgetFailure 从结构化 failure 元数据识别 `budget_exceeded`（排除 401/403/429 及 AUTH|RATE_LIMIT|CONTEXT|TOKEN_LIMIT code）。**无硬 tokenCap**——靠 provider budget_exceeded + evalTimeout（30–600s）+ maxWorkers（1–16）+ BACKGROUND_LIMIT_MS（30min）。瞬时分类器 `src/executor/dsh.ts:44` PASSING 正则 = ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR|socket hang up|fetch failed|network error|overloaded|rate limit|\b(408|429|50[0-4])\b；TRANSIENT_TRIES=3、TRANSIENT_BACKOFF_MS=15s。WorkerSlots（:171）同步 reserve 再 await launch 防抢槽，by==='person' 允许超 max 一个额外槽。

**外部方案（关键实证 + 官方机制）**：
- **turn 数**：OpenAI Agents SDK `max_turns`（超限抛 MaxTurnsExceeded，`error_handlers["max_turns"]` 可返回受控最终输出 = 优雅收尾）；Claude Agent SDK `maxTurns`；CrewAI `max_iter` 默认 20（达到强制给最佳答案）；**LangGraph `recursion_limit` 计的是 superstep 不是 LLM turn**（Send 扇出 N 并行 = +1），不能直接当 maxTurns [官方+工程]。→ turn 按 **host 观测的 LLM 请求数**计，不学 superstep 语义。
- **wall-clock 与取消语义**：AutoGen 官方明确区分——`cancellation_token` "kill immediately… potentially put team in inconsistent state"，**优雅停止用 ExternalTermination**；OpenAI `cancel(mode="after_turn")` 在 turn 边界停（turn 边界 = 天然同步点）；CrewAI `max_execution_time` 仅 crew task 内生效，host 不能依赖框架计时 [官方]。→ host 用**单调时钟独立计时**，不信任子代理自报；turn 边界软检查，超硬限发优雅停止 + 宽限期（10–30s），宽限期过仍存活才硬杀。
- **token 累计两个官方陷阱**：① **Anthropic 流式 usage 是累计值非增量**（message_delta 的 usage cumulative；microsoft/agent-framework 曾把 message_start 种子 output_tokens:1 与累计 delta 相加虚增 26 vs 25，修复 = 每请求取最终累计值、跨请求求和）[实证 issue#7143/PR#7162]；② **OpenAI 流式需 `stream_options.include_usage`**，[DONE] 前额外 chunk 带整请求 usage，**流中断可能收不到最终 usage chunk** [官方]。AutoGen TokenUsageTermination 要求 agent 上报 usage（框架不自计量）[官方]。→ tokenCap 按"每请求最终累计 input+output、跨请求求和"计；缓存命中 token 单独记；流中断缺 usage 按字符估算并标 uncertain，宁可保守触发软限。
- **超限两阶段**：软限（如 90%）注入收尾指令/优雅终止，硬限才杀（CrewAI/OpenAI 优雅 vs AutoGen 硬杀）[官方]。
- **重试分类**：Microsoft Dev Proxy（Anthropic 错误语义最清晰公开来源）——529 overloaded → 指数退避 + 抖动重试；429 rate_limit → 按 retry-after 等；**429 且 error_code=enforced_spend_limit_reached（月消费上限）→ 不要重试**（错误类型同限流，"每隔 rate_limit_error 就重试的代码会一直失败"）[官方]。AWS Builders' Library：超时 + 重试 + 指数退避 + 抖动 + 限最大次数 [权威]。**双重重试风险**：SDK 自动重试 × host 重试 ≤3 放大到 9+ 次加剧限流 → host 分类重试时把 SDK `max_retries=0` 或计入总预算 [外推]。**重试幂等性**：只重试尚未产生副作用的请求级失败（429/5xx/连接重置）；已写文件的 turn 失败不能盲目重放，走 blocked/检查点恢复 [外推]。

**DSH 机制**：会话事件 turn/start、turn/end、step/start、assistant/message、llm/retry 可投影观测（参考项目 retry-health 同款）；`agent.followup()` 唤醒、`agent.inject()` 不唤醒；timer 清在 owning effect；等 durable 事件勿 poll agent/status。

**MVP 推荐：host 三计时器独立强制 + 两阶段收尾 + 分类重试。**
1. **turn 数**：按 host 观测的 LLM 请求数计（投影 assistant/message 或 llm 请求事件），不信任子代理自报，不用 superstep 语义。
2. **wall-clock**：单调时钟独立计时；turn 边界软检查；超硬限发优雅停止信号 + 宽限期（参考 SHUTDOWN_STOP_MS=10s），宽限期过才硬中断（避免 AutoGen 警告的不一致状态）。
3. **tokenCap**：从 usage 事件按"每请求最终累计、跨请求求和"计（警惕 Anthropic 累计语义、OpenAI 流中断缺 usage）；缓存 token 单独记；缺 usage 标 uncertain 保守触软限。
4. **两阶段收尾**：软限（90%）注入"收尾"指令要求 worker 提交已完成部分 + 报 blocked 原因；硬限宽限期后才杀。
5. **分类重试**：瞬时（429 带 retry-after / 529 / 5xx / 连接重置）→ 指数退避 + 抖动 ≤3（SDK 重试关闭或计入）；永久（401/403/400 / spend-cap 429 / launch 失败）→ 立即 blocked 给人；**只重试无副作用的请求级失败**，已写文件的 turn 失败走 blocked/检查点恢复。
6. **槽位**：同步 reserve 再 await launch（防抢槽）；人跟进允许 +1 额外槽（参考 WorkerSlots by==='person'）。

**升级触发**：需要精确 token 预算 → 从 DSH usage 事件累计（确认事件 schema）；需要检查点恢复 → 接 OpenAI RunState 式恢复或 DSH session resume。
**取舍**：参考项目无硬 tokenCap（靠 provider budget_exceeded），我加 host 三计时器更主动但有同步误差——用"host 观测为准 + 保守软限 + 优雅收尾"化解；不追求精确到 token 的硬杀，宁可保守触发软限让人/worker 收尾。

### C.8 Q8 — DSH 版本耦合验证

**参考项目**：`package.json` engines.dsh `^0.2.1-alpha.2`、node `^22.19.0||>=24.0.0`；peerDependencies 全部 DSH 包 `^0.2.1-alpha.2`；cordis `4.0.5-alpha.1`、schemastery `3.18.5-alpha.1`、zod `4.4.3`、proper-lockfile `4.1.2`；`dsh.bundle.patch` → cordis.patch.yml；`dsh.client.platform=web` + inject [client-locale,ui-settings,ui-renderer,ui-layout,ui-sidebar,ui-workspace]；manifestVersion=1；scripts build=tsdown / test=vitest / typecheck=tsc。**耦合 alpha DSH**——这是参考项目的风险，本插件须避免重蹈。

**外部方案**：无直接先例（DSH 特有）。通用原则：peerDependencies 标版本范围 + CI 矩阵验证 + 依赖最弱够用 seam。

**DSH 机制**：本插件依赖的 seam 须在目标版本验证：`sessionProjections`（纯 apply/stateVersion）、`tools.guard`/`tools.restrict`/`tools/pre-execute`、`ctx.subagents`（host 侧派发）、`ctx.llm.listProviders/listModels/resolveCallConfig`、`ctx.storageDomain`（若用）、`ask_user_question`、`agent.ctx` effect 双 owner、`ctx.slots.inject`（若 v0.2 UI）。plugin_manager 安装时 engines.dsh / peerDependencies 不满足会阻塞激活。

**MVP 推荐：锁定当前安装版本 + 最弱 seam + 安装前验证。**
1. **peerDependencies 标当前 DSH 版本范围**（本会话安装 `D:\DSH NEXT`，M0 时 inspection 确认确切版本），engines.dsh 同范围；不盲目跟 alpha。
2. **依赖最弱够用 seam**：能用 sessionProjections 派生就不自建存储；能用 ask_user_question 就不自建 UI；能用 tools.guard 就不改 waterfall。减少耦合面。
3. **M0 安装前验证清单**：list_plugins 见行；sessionProjections 注册成功；tools.guard 同步拒绝生效；ctx.subagents host 派发不被允许清单拦（已实证）；ctx.llm.listModels 返回用户路由；ask_user_question 可用。
4. **CI 矩阵**（v0.2）：对目标 DSH 版本跑 typecheck + vitest（参考项目 65 spec 测试即规格的模式）。
5. **版本漂移防护**：seam API 变更时 bump 插件 version + 迁移 note；用户 patch 层跨升级存活（Config 放 cordis.patch.yml）。
6. **已核实版本（v0.4）**：桌面壳 `dsh-desktop-next 2.0.24-next`；**DSH 运行时 = `@deepseek-ai/dsh-app-boot@0.2.2-rc.5`**（`plugin-compatibility.ts:44 getDshRuntimeVersion()` 读它判定 `engines.dsh`）。参考 `dsh-ops@0.5.7` 的写法：`dsh: ">=0.2.2-rc.1 <0.2.3-0"`。

**升级触发**：DSH 升正式版 → 更新 peerDependencies 范围 + 重跑验证清单。
**取舍**：参考项目耦合 alpha 是风险；本插件用"锁当前版本 + 最弱 seam + 安装前验证"降耦合，但无法完全免版本 drift——seam 是 DSH 内部 API，正式版可能变。MVP 接受"针对当前安装版本验证"，不承诺跨所有 DSH 版本。

### C.9 证据来源（外部调研子代理实际命中/抓取）

**judge 选型/校准（Q1/Q6）**：
- LLM-as-judge 偏差：[arXiv:2306.05685](https://arxiv.org/abs/2306.05685)（MT-Bench）、[arXiv:2404.13076](https://arxiv.org/abs/2404.13076)（自我偏好因果）、[arXiv:2303.16634](https://arxiv.org/abs/2303.16634)（G-Eval）、[arXiv:2410.07137](https://arxiv.org/abs/2410.07137)（null-model 作弊）、[arXiv:2512.10449](https://arxiv.org/abs/2512.10449)（审稿注入）。
- 代码裁判盲区：[GEM 2026](https://aclanthology.org/2026.gem-main.55/)、[arXiv:2610.25954](https://arxiv.org/abs/2610.25954)（CXBench 混合 grader）。
- 能力档/锚定：[arXiv:2610.15897](https://arxiv.org/abs/2610.15897)（Review Rarely Beats）、[arXiv:2310.08491](https://arxiv.org/abs/2310.08491)（Prometheus）、[arXiv:2404.18796](https://arxiv.org/abs/2404.18796)（PoLL）、[arXiv:2606.03043](https://browse-export.arxiv.org/pdf/2606.03043)（Geometry of LLM-as-Judge）。
- 元数据：[LMArena HF](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset)、[AA Data API](https://artificialanalysis.ai/data-api)、[OpenRouter Models API](https://openrouter.ai/docs/api_reference/models)。
- 校准：[arXiv:2404.12272](https://arxiv.org/abs/2404.12272)（EvalGen）、[Hamel judge 指南](https://hamel.dev/blog/posts/llm-judge/)、[MLflow align-judges](https://learn.microsoft.com/en-us/azure/databricks/mlflow3/genai/eval-monitor/align-judges)、[LangSmith Align Evals](https://www.langchain.com/blog/introducing-align-evals)。

**隔离/预算（Q3/Q7）**：
- 隔离机制：[Claude Code worktrees](https://code.claude.com/docs/en/worktrees)、[sub-agents](https://code.claude.com/docs/en/sub-agents)、[OpenHands Docker](https://docs.openhands.dev/openhands/usage/agent-canvas/backend-setup/docker-execution)、[SWE-ReX](https://github.com/swe-agent/swe-rex)、[aider FAQ](https://aider.chat/docs/faq.html)、[Cursor background agents](https://prod.cursor.com/help/ai-features/background-agents)、[Devin environment](https://docs.devinenterprise.com/zh/onboard-devin/environment)、[Anthropic sandboxing](https://www.anthropic.com/research/claude-code-sandboxing)、[sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime)。
- git 冲突：[arXiv:2609.25396](https://arxiv.org/abs/2609.25396)（STALE）、[multica index.lock bug](https://github.com/multica-ai/multica/commit/0a54725fe61a5bdc12c24f02db9926d31d3fd2d3)、[GitHub merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)、[LF merge queues](https://github.com/linuxfoundation/lfx-engineering/blob/main/onboarding/github-merge-queues.md)、[proper-lockfile](https://github.com/moxystudio/node-proper-lockfile)。
- 预算：[OpenAI Agents SDK running](https://openai.github.io/openai-agents-python/zh/running_agents/)、[Claude Agent SDK config](https://code.claude.com/docs/en/agent-sdk/configuration)、[CrewAI agents](https://docs.crewai.com/v1.15.27/en/concepts/agents)、[LangGraph GraphRecursionError](https://reference.langchain.com/python/langgraph/errors/GraphRecursionError)、[AutoGen termination](https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/tutorial/termination.html)、[AutoGen teams API](https://microsoft.github.io/autogen/stable/reference/python/autogen_agentchat.teams.html)。
- token 累计：[agent-framework issue#7143](https://github.com/microsoft/agent-framework/issues/7143)、[PR#7162](https://github.com/microsoft/agent-framework/pull/7162)。
- 重试：[Dev Proxy Anthropic 529](https://learn.microsoft.com/en-us/microsoft-cloud/dev/dev-proxy/concepts/anthropic-529-overloaded-error)、[OpenAI 429](https://help.openai.com/en/articles/5955604-how-can-i-solve-429-too-many-requests-errors)、[AWS backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)。

> 抓取局限：raw.githubusercontent 与部分 GitHub 渲染页在本环境不稳定；Anthropic SDK 默认重试次数、GitHub merge queue 官方正文未直接复核（机制由 LF/cubic 工程文档佐证）；AA Data API 页面抓取失败（端点/字段来自官方检索快照）。标 [外推]/[推测] 处为无直接先例的合理设计推断。

## 附录 D：审查结论与修订记录（v0.4 复核 + v0.5 实测）

> 审查方式：对 `D:\DSH NEXT\resources\app.asar` 内 `@deepseek-ai/dsh-*` 的 `src/*.ts` 与 `lib/*.js` 只读核对 + 本机 profile/bundle 清单；v0.5 另用一次性探针 `m0-probe` 实机跑 5 项（D.3），跑完即卸。基线：DSH 运行时 `0.2.2-rc.5`。

### D.1 结论

方向与架构成立（薄插件 / 不 fork core / 编排态从日志投影折出 / 工具面在 lead 侧），但 v0.3 稿有 **3 项硬伤**（会导致装不上、记录缺失、运行时抛错）与 **6 项需改实现**，本版已全部修正。

| # | 原稿断言 | 核实结果 | 处理 |
|---|---|---|---|
| 1 | `engines.dsh: ">=2.0.24 <3"` | 运行时版本由 `dsh-app-boot/package.json` 提供 = `0.2.2-rc.5`；`2.0.24` 是桌面壳版本 | 改 `>=0.2.2-rc.1 <0.2.3-0`（D2 / C.8） |
| 2 | 闸门回答写成 durable `user/message`（`user-question-reply`） | live 请求走客户端 waterfall 直接 resolve；`answer()` 只服务 projection 中 `ask_user_question` 的可作答调用 | 记录改 `tool/result.meta.gate`；重启语义改 blocked 重问（§19.5 / D7） |
| 3 | `askTimed` + approval 超时即拒绝 | `approval` 强制 `wait === undefined`，带 timed 抛 `BAD_INTENT` | approval 一律 blocking + `AbortSignal.timeout`；`askTimed` 只给 plan-review |
| 4 | reviewer 家族可从 llm 元数据判定 | `LlmModelInfo` 只有 provider/id/name/description/inputModalities/badge | 显式 `reviewer.providers` 优先 + 静态表 + 启发式 + unknown fail-only |
| 5 | worker 工具用 `tools.restrict()` 裁 | `restrict` 要求 agent 作用域 ctx，插件无子会话 ctx | preset plugins 决定可见性 + guard 同步兜底 + 工具内校验 |
| 6 | "平台不允许 append 新事件" | `appendPluginRecord()` 存在，限 `packages/experimental/` 生产代码、恢复 best-effort | 仅措辞修正（§3.4 / §11） |
| 7 | 未提并发上限 | `SubagentService.maxActiveSubagents` 默认 8，超限抛 `subagent limit reached` | `hardCap ≤ 6` + 错误映射排队（§8 / D31） |
| 8 | 结算靠 content 前缀解析 | 前缀由运行时拼接，`source.kind` 才是稳定契约 | 类型守卫优先、前缀兜底（§5.7 / §19.4） |
| 9 | pause/stop 依赖"UI/原生控件"，且 §15 与 D12 矛盾 | `ctx.commands` 可注册斜杠命令并写 `command/run`/`command/done` | 统一 `/superagent ...` 命令（§6.2 / D12 / §15） |

### D.2 复核通过、可放心实现

- `sessionProjections`：`register()` 返回 `ProjectionHandle`（`stateOf/readerFor/dispose`）；`ProjectionDefinition{key,stateSchema,init,apply,wire?,stateVersion}`；checkpoint 行 `(sessionId,key,ver,seq,val)` 要求状态可结构化克隆；客户端可见须 `wire`，否则声明 `summary:false`。
- `ctx.subagents.startActivation` 契约（`delivery/agentPreset/outputSchema/maxDepth/agentOptions`）、`SubagentResult{output,structured,diagnostic,stopReason}`、`stopReason` 五值、`spawn` 提供者 `inheritsParentContext=false`。
- `tool/result.meta` durable 且 live/replay 同源（`dsh-tools/src/contracts.ts` + `pipeline.ts` + `presentation.ts`）。
- 子会话调 `ask()` 抛 `DELEGATED_CALLER`——"只有 root 能问人"与设计一致，且由平台强制。
- preset 声明形态（`insert: [{id,name: '@deepseek-ai/dsh-agent-preset', config}]}`）与 `dsh-web-app/presets/standard.patch.yml` 同构。
- 平台已有可复用能力：`ctx.commands`、`ctx.actionCards`、`ctx.worktrees`、`ctx.agentTeams` + `team_task_*`、`exit_plan_mode` + plan mode。

### D.3 必须实机验证的 5 项

探针 `m0-probe/` 已随插件树装配并跑完（2026-12-03，DSH `0.2.2-rc.5`）：

| 项 | 验什么 | 实测结果 | 结论 |
|---|---|---|---|
| ① | 非 `ask_user_question` 发起的提问能否渲染卡片 | 卡片正常渲染、可选中并回传 `{selected:["Approve"]}`；**无** `user-question-reply` 用户消息；`meta.gate` 落盘 | 通过；v0.4"答案不落 `user/message`、记录靠 meta"成立 |
| ② | plan-review 长正文排版 | 24,000 字 `detail` 完整可滚动、无卡顿/截断，可选 | 通过；`detail` 可承载整份计划 |
| ③ | 无 answerer 时 `ask()` 行为 | 省略 `agent`：**0 ms** 抛 `NO_PROVIDER`；`askTimed(2000)`：2,063 ms 后**resolve** 为 `{pending:true,callId}`（不抛错）；`approval + timed`：1 ms 抛 `BAD_INTENT`（approval 禁 wait） | 通过；超时是"返回值"不是"异常"，插件须显式把 pending 当未批准 |
| ④ | `tool/result.meta` 体积上限 | 1 KB / 16 KB / 256 KB / 1 MB 全部完整落盘（1035/16395/262155/1048587 字节）；会话文件随 meta 线性增长 | 通过；gate meta 1 KB 内安全，大对象走文件引用 |
| ⑤ | 进程被杀后 pending gate 重建 | 强杀 DSH 后日志止于 `tool/call`；重启装配时平台补写 `interrupted-tool-result-<callId>`（`isError:true`、**无 meta**、正文 outcome unknown） | 通过；插件用"`isError` 或 meta 缺 gate"判 `blocked`，无需自扫日志 |

附带实证：`output.presentationMeta` 返回含 `undefined` 的对象会被平台拒绝（`non-lossless JSON`），gate 字段须显式补齐。

### D.4 实现前需注意的小项

- `ask()` 的 `agent` 必须是 registry 中精确 live 实例（否则 `CALLER_NOT_LIVE`）：工具 `execute` 内传 `exec.agent`，不要缓存 Agent 引用。
- `approval` intent 的 `display` 需带 `en` 键，其余语言按 locale 键。
- `askTimed` 的 `timeoutMs` 必须是 `1..2147483647` 的整数（否则 `BAD_TIMEOUT`）；复用 `callId` 会撞 `DUPLICATE_WAIT`。
- `output.presentationMeta` 必须返回 lossless JSON：不要出现 `undefined` 属性（先用 `??` 补默认值），否则整次工具调用被平台判错（实测 `non-lossless JSON`）。
- meta 落盘在 `tool/result` 事件的 `data.meta`；投影与校验都按事件读，别去 `message.meta` 找。
- 崩溃恢复时平台补的 `interrupted-tool-result-<callId>` **不带 meta**：gate 判定一律"无 meta = 未决"，不要把它当成功结果。

### D.5 v0.6 增量：子代理在场视图

- 用户想法"多个不同颜色鼠标演示每个子代理在干什么"落成 §19.8 presence rail：**不动真鼠标**（插件无 OS 输入注入/屏幕捕获），只做界面内只读展示。
- 数据源复用现有 durable 事实（`subagent/start|end` + 子会话 `session/event` + `session/title`），传输用 host 内存快照 + `@Remote` 轮询，**不新增投影**（跨会话状态进不了 `sessionProjections`）。
- 待 M1 实测一条新 seam：app 根作用域监听 `session/event` 能否收到子会话事件；失败则降级为"子会话页内自显"。渲染壳后续可换（工位/多光标动画），host 契约不变。
- 诚实性约束：只由 durable 事件驱动，不做"假装在动"的拟人表演；`waiting` 态必须高亮（人需出手处）。
- **v0.7 实机结论**：seam 被简化绕过——rail 数据取自 `ctx.sessions.list()`（live 会话）+ 认证 fetch 路由，不监听 `session/event`；用户已目视确认"彩色光标 + 行"出现。
- 踩坑一：裸 `webServer.register` 的路由被 connection 认证层拦成 401（`requestRejection` 返回 `{rejection}` 对象，不是数字状态码），必须改走 `connection.fetch.register`，且 `path` 必须在 `/api/` 之下（`endpointFromPath(API_PATH, path)` 校验）。
- 踩坑二：`ctx.get('sessions')` 需插件 `inject` 里显式声明 `sessions` 才稳定可用；未声明时 presence 返回 `NO_SESSIONS`、rail 静默隐藏。
- 已知差异：子会话 settle 被回收后 rail 自动清空（不做 10 分钟留存）；展开/收起、点击跳转仍是 P2 待做。

### D.6 v0.7：M1–M7 落地与实机验收（Win x64 · DSH 0.2.2-rc.5）

| 里程碑 | 实际交付 | 实机证据 |
|---|---|---|
| M1 | bundle + `superagent` 投影 + plan_submit + plan-review 闸门 + ledger_view | 闸门批准 → `阶段=Executing`；`tool/result.meta.superagent` 落盘（seq 2297） |
| M2 | 账本模型 + 6 工具 + 投影 v2 + `.superagent` 原子快照 | 重启后 `阶段=Executing 计划=v1`；claim/complete/release 通过 |
| M3 | 投影 v2 接线 + 重启一致性 + 中断标记 + 升级守卫 | 快照重载、旧 v1 状态诚实降级、`smoke-m6` 4 项 PASS |
| M4 | `superagent_dispatch_task`（`startActivation`，`delivery:'caller'`，`outputSchema` 结构化） | 正向 w-a/w-b 真写文件；负向 `DEPENDENCIES_PENDING` / `SCOPE_CONFLICT` 实测 |
| M5 | presence rail（host 快照 + 认证 fetch 路由 + client 1.5 s 轮询） | `superagent_selfcheck` 见子代理 1 个；用户目视彩色光标行 ✓ |
| M6 | `STATE_VERSION=2` 迁移 + planVersion 单调递增 + 投影/快照优先级 | v1→v2 升版重放不崩；planVersion 1→2 |
| M7 | `superagent_doctor` + `superagent_selfcheck` + README quickstart + `docs/M7-ACCEPTANCE.md` 43 条矩阵 | doctor 11 项全绿（runtime=0.2.2-rc.5）；重启后账本重放 `Completed/v2`；三平台 CI 未跑 |

**M7 边界（诚实声明）**：Definition of Shippable 要求"三平台 doctor 全绿 + 版本矩阵 CI + 脱敏抽查"，本次只完成 Win x64 实机；mac/Linux、CI、workspace lock、reviewer 跨模型路由、集成/审查角色的自动调度仍未实现（属 P0/P1 后续）。当前"可运行"= §17 的 M1–M7 主链在本机跑通，不等于 43 条 P0 全部闭环。


### D.7 v0.8：M8 并行派发与在场可视化（用户驱动，实机验收）

用户在使用 M7 版本后指出三个真问题：「看不到彩色光标」「多子任务时只能看到一行」「文件写入不可见」「用户不知道该怎么用」。M8 据此补 A–E 五项，已全部实机跑通：

| 项 | 实现 | 实机证据 |
|---|---|---|
| A 真并行派发 | `dispatch.js`：`dispatchTask` 非阻塞（claim→startActivation→立即返回），`autoDispatchTick` 每 3 s 扫 root 会话派发就绪任务，`startAutoDispatch` 注册定时器 | 计划 v5 的 m8-a/b/c 未经手工 dispatch 自动完成（`docs/m8-*.md` 22:57:01/03/22）；计划 v6 的 e2e-p1/p2 由 `superagent_run` 自动派发并行完成（`docs/e2e-p1.md` 23:05:55、`e2e-p2.md` 23:05:47） |
| B 页面彩色光标 | `lib/client.js`：`shell.overlay` 注册全屏 `pointer-events:none` 层，每个 live 子代理一个彩色光标 + 名字/动作胶囊，**光标跟随活动位置移动**（对话区/文件行），`prefers-reduced-motion` 关闭滑行动画 | 用户 23:05 目视确认「都有」（多个彩色光标 + 右下角面板）；23:10 后按用户反馈改为跟随活动、面板可拖动（D.8） |
| C 可见产物 | 面板列「N 个在跑」+ 各行动作/耗时 + 「最近产出」文件行；工具动作显示 `tool · 文件路径` | 面板在光标验收时同屏可见；完成任务的 `files` 落账（账本 `Completed v5/v6`） |
| D 使用入口 | 插件注入系统提示（可拆 2+ 独立子任务时优先 `superagent_run`）；注册 `/superagent <需求>` 命令 | 命令注册已在插件加载时生效（GUI 命令面板可见性待用户实测）；系统提示在会话中生效 |
| E 全自动入口 | `superagent_run(requirement)`：`ctx.llm.stream` 草拟计划 → `validatePlan` → plan-review 闸门 → `importApprovedPlan` → 立即并行派发 | 23:05 `superagent_run` 返回「计划已提交：v6 8004da384900，2 个任务；人工闸门=approved」，两条子代理并行完成并写文件 |

**认知修正**：DSH 的批次内多个工具调用是**顺序执行**的（实测两次 dispatch 相隔约 12.8 s），因此"并行"不能靠一次批量调用工具实现，必须由宿主侧自动派发（M8-A）承担；M8 之前 `dispatch_task` 内部 `await activation.result`，表现就是"一次只有一个子代理"。

**M8 边界（诚实声明）**：光标是页面 DOM 光标，不是系统鼠标指针；位置按活动目标（对话区/文件行）计算，不伪造真实操作路径；子会话结束后光标约 8 秒淡出；点击跳转子会话、最近产出点击预览未做；reviewer 跨模型路由仍未接。客户端改动需刷新页面（host 改动需重启），`hmr watching []` 为正常现象。

### D.8 v0.9 增量：光标"参与任务"与面板可拖动（2026-12-03 晚）

- 用户反馈：光标原地漂浮"很怪异"，应"操作什么光标移动到哪"；右侧面板会挡界面，需可移动。
- 落地：光标目标由活动决定——思考/调工具→对话区锚点（以输入框 `textarea` 位置推算工具卡片区域）；写出文件→面板文件行（`data-sa-file` 锚点，面板未出现时回退对话区）；子代理结束→淡出前滑向产出文件。同一目标稳定时不位移，目标变化才滑行（900 ms）。
- 面板：标题栏拖动（pointer events，clamp 到视口，localStorage 记忆位置）、`–` 收起为胶囊、点胶囊展开；光标层保持 `pointer-events:none` 不拦截交互。
- 诚实边界：锚点是"区域级"而非逐卡片定位（客户端无法稳定选中聊天流里的具体工具卡）；不是系统鼠标指针。


### D.9 v0.9.1：光标按任务类型显隐（2026-12-03 晚）

- 用户要求：处理代码问题时不要出现光标，用户说“处理电脑操作”时再出现。
- 落地（客户端判定，无需重启）：两路信号——①任务标题/计划文本匹配 `COMPUTER_TASK_RE`（电脑操作/桌面/屏幕/截图/鼠标/键盘/点击/双击/拖拽/浏览器/网页/窗口/Office/Excel/Word/PPT/PDF/渲染/导出/打印），整个任务期间显示光标；②动作文本里的工具名匹配 `COMPUTER_RE`（computer / screen / screenshot / capture / desktop / gui / window / mouse / click / keyboard / type_text / browser / playwright / puppeteer / selenium / office_render / office_convert）且状态为 tool 时显示光标。纯读写/命令/派发类任务不渲染。面板始终显示全部子代理状态。
- 诚实边界：这是名称启发式，不是“用户意图”识别；若将来接入真正的桌面控制工具，应把类别写在工具定义里，而不是靠正则匹配。
