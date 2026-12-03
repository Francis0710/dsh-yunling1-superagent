# SuperAgent · M7 验收矩阵与已知缺口

> 环境：Windows x64 · DSH Desktop（app.asar · `@deepseek-ai/dsh-app-boot` **0.2.2-rc.5**）·
> Edgeless/Electron 渲染器 · 单机 profile `desktop`。
> 状态图例：✅ 已实现且本机实测通过；◐ 部分实现/有替代路径但未闭环；○ 未实现（按 §21 分期）；
> — 明确不适用。

## 1. 里程碑证据（本机实机）

| 里程碑 | 交付 | 证据 |
|---|---|---|
| M1 | bundle + 投影 + `plan_submit` + plan-review 闸门 + `ledger_view` | 批准后 `阶段=Executing`；`tool/result` 事件级 `meta.superagent` 落盘（seq 2297） |
| M2 | 账本模型、6 工具、投影 v2、`.superagent` 原子快照 | 重启后 `阶段=Executing 计划=v1`；claim/complete/release 通过 |
| M3 | 投影 v2 接线、重启一致性、中断标记、升级守卫 | `smoke-m6` 4 项 PASS；v1 状态降级为空账本不崩 |
| M4 | `dispatch_task`（`startActivation` · `delivery:'caller'` · `outputSchema`） | 正向 w-a/w-b 真写文件；负向 `DEPENDENCIES_PENDING` / `SCOPE_CONFLICT` 实测 |
| M5 | presence rail（认证 fetch 路由 + 1.5 s 轮询） | `superagent_selfcheck` 见子代理 1 个；用户目视"彩色光标 + 行" ✓ |
| M6 | `STATE_VERSION=2` 迁移、planVersion 单调、投影/快照优先级 | planVersion 1→2；旧 v1 半套状态守卫降级 |
| M7 | `superagent_doctor` + `superagent_selfcheck` + README quickstart + 本文矩阵 | doctor **11 项全绿**（runtime=0.2.2-rc.5）；重启后账本重放 `Completed / 计划=v2 / p-1=completed` |

## 2. 43 条开源问题矩阵（§21.6）

| # | 问题 | 对策 | 状态 | 说明 |
|---|---|---|---|---|
| 1 | 未选 preset | D1 | ◐ | 插件与会话作用域注册，不强制 preset；doctor 有 plugin 检查，**preset 检测未做** |
| 2 | DSH 版本不匹配 | D2 | ✅ | `engines.dsh >=0.2.2-rc.1 <0.2.3-0`；doctor runtime 检查；版本解析用 `satisfies(...,{includePrerelease:true})` 口径 |
| 3 | 无 DSH | D1/D24 | ✅ | README 首屏写明"不是独立 CLI/CI" |
| 4 | 装错 profile | D1 | ◐ | 安装步骤写死 `profiles/desktop`；doctor 未打印 profile 名 |
| 5 | 跨平台 | D22 | ○ | 只在 Win x64 实测；mac/Linux 未跑 |
| 6 | 重名冲突 | D23 | ○ | 无加载冲突检测 |
| 7 | 模型能力不足 | D3 | ○ | 无派发前能力预检；能力不足在 spawn 期报错 |
| 8 | 单供应商 | D3 | ○ | reviewer 角色未实现（无预审） |
| 9 | 权限被拒 | D4 | ◐ | spawn 失败 → 任务 `blocked` 并带错误原文；**无三步解锁卡片** |
| 10 | 脏/非 git/monorepo | D5 | ○ | doctor 未查 git |
| 11 | 检查命令靠猜 | D6 | ○ | 未实现项目检查命令发现 |
| 12 | timed 超时 | D7 | ✅ | M0 实测 `askTimed` 超时 → `{pending,callId}` → 插件显式判未批准；approval+wait 实测 `BAD_INTENT` |
| 13 | 小任务太重 | D10 | ○ | 无 triage |
| 14 | 计划质量波动 | D8 | ◐ | 有人工闸门 + 24 任务/400 字上限；无更强约束 |
| 15 | JSON 截断 | D8 | ◐ | 计划参数走 JSON Schema，超限报错；未做 48KB/24 条形状检查 |
| 16 | 手改 hash | D9 | ◐ | 提交时算 hash；无"编辑后重算+重批准"工具 |
| 17 | 非 code kind | D25 | ○ | 只支持 code 任务 |
| 18 | 子会话插话 | D11 | ○ | 无 contaminated 判定 |
| 19 | 刷屏/stop | D12 | ○ | 无插件级 stop/pause |
| 20 | 文件冲突 | D13 | ✅ | 派发前 `SCOPE_CONFLICT`（写域前缀重叠）实测拦截；同批 tool call 顺序执行已实测 |
| 21 | git 坑 | D14 | ○ | 无 checkpoint/串行 git |
| 22 | 长命令/孤儿 | D12 | ○ | 无超时/进程树管理 |
| 23 | 崩溃 | D15 | ✅ | 平台补 `interrupted-tool-result-*`（无 meta）→ 账本 `blocked+interrupted`；重启重放实测 |
| 24 | 多会话 | D15 | ○ | 无 `workspace.lock`（多窗口同时跑会双写） |
| 25 | 验收疲劳 | D16 | ○ | 无波级验收卡 |
| 26 | 全绿≠可用 | D16 | ○ | 无项目级冒烟阻断 |
| 27 | 证据绝对路径 | D17 | ○ | 子代理结论为自由 `{summary,files}`，未重写相对路径 |
| 28 | 无回滚 | D17 | ○ | 无 checkpoint 命令 |
| 29 | 校准误导 | D16 | ○ | 无校准样本机制 |
| 30 | 账单 | D18 | ○ | 无预算累计/硬上限 |
| 31 | 跨供应商外发 | D19 | ○ | 无外发确认 |
| 32 | 工件泄漏 | D19 | ○ | 无默认脱敏 |
| 33 | 密钥 | D19 | ○ | 不注入密钥（天然满足一半），文档未写 |
| 34 | 不可信仓库执行 | D20 | ○ | 未做信任分级 |
| 35 | prompt injection | D20 | ◐ | 子代理只拿计划文本 + 任务规格；无数据段框架/只读约束 |
| 36 | 路径绕过 | D20 | ◐ | `writePaths` 前缀校验；无 realpath/符号链接校验 |
| 37 | 供应链 | D20 | ○ | bundle 无依赖（天然轻），无 lockfile 流程 |
| 38 | 不可复现 | D21 | ◐ | `tool/result.meta` + 快照可重放；无 golden/export |
| 39 | 上游漂移 | D2 | ✅ | doctor 版本检查 + engines 锁定；CI 矩阵未建 |
| 40 | 贡献门槛 | D24 | ○ | 无 CONTRIBUTING/贡献者单测入口 |
| 41 | 文档/i18n | D24 | ◐ | README/quickstart 有（中文）；无英文 |
| 42 | license | D24 | ○ | 未加 LICENSE |
| 43 | 期望管理 | D24 | ✅ | README 明确"不是独立 CLI/CI，不替代 DSH 权限" |

**统计**：✅ 6 条 · ◐ 10 条 · ○ 27 条 · — 0 条（43 条中）；**P0 全绿不等于已达成**——
本表如实反映：M1–M7 主链可运行，但 §21 的大部分工程化对策仍在后续里程碑。

## 3. 本轮"可运行"的边界

已闭环（本机可复现）：

- plan → 人工闸门 → 派发 spawn 子代理 → 结构化结论 → 账本收敛 → 重启重放；
- 账本三层持久化（日志 meta 权威 / 投影 / 快照兜底）；
- 负向控制：DAG 环、依赖未完成、写域冲突、计划阶段锁、非法状态迁移；
- presence 只读展示（彩色光标行）。

未闭环（明确留给后续）：

- preset 四角色（lead/worker/integrator/reviewer）与 reviewer 跨模型路由；
- workspace lock（多窗口）、预算/暂停/停止、git checkpoint 与回滚；
- 权限解锁卡片、非 git/脏树预检、项目检查命令发现；
- mac/Linux 与 CI 矩阵、i18n、LICENSE；
- 并行派发：同批 tool call 顺序执行（实测），要真并行需模型多次独立调用或改成
  `delivery:'parent'` 非阻塞模式。

## 4. doctor 实测输出（本机 · 2026-12-03 22:17）

```
superagent_doctor 全绿（win32/x64 · node v24.21.0）
✓ 插件版本：0.1.0-dev.0
✓ DSH 运行时版本：runtime=0.2.2-rc.5；声明 >=0.2.2-rc.1 <0.2.3-0 || 0.2.3-alpha.2
✓ 平台：win32/x64 · node v24.21.0
✓ 工作目录可写 / ✓ sessions 服务 / ✓ userQuestions 服务
✓ subagents 服务：maxDepth=1 / ✓ worktrees 服务
✓ 账本快照目录 / ✓ presence 数据源 / ✓ 认证 fetch 路由
```

附：同次重启后 `superagent_ledger_view` → `阶段=Completed 计划=v2 任务=[p-1=completed] 阻塞=0 闸门=4 条`（M6 重启重放验收）。

## 5. 如何复现本表

```bash
# doctor（需插件已加载）
#   会话里调 superagent_doctor：11 项检查，期望"全绿"
# 纯函数层
node .probe/smoke-m2.mjs && node .probe/smoke-m5.mjs && node .probe/smoke-m6.mjs
# 日志层
node .probe/scan-superagent.mjs          # 看 meta.superagent 的 plan/gate/task 记录
node .probe/inspect-session.mjs          # 看中断调用与 meta 体积
# presence 通道
#   1) superagent_selfcheck → sessions 可用、子代理数
#   2) 派发一个子代理后重新 selfcheck → 子代理 +1，rail 出现彩色光标行
```