# SuperAgent for DeepSeek Harness

在 DSH 里把**一个需求**变成**一份可审批的任务 DAG**，批准后由多个子代理**并行执行、互不撞文件**，过程在页面上**看得见**（彩色光标 + 产物面板），结果**可重放、可恢复**。

> 状态：M1–M8 已在本机实机验收（Windows x64 · DSH Desktop 0.2.2-rc.5）；mac/Linux 与 CI 未验证。设计稿见 [DESIGN.md](DESIGN.md)，验收记录见 [docs/M8-ACCEPTANCE.md](docs/M8-ACCEPTANCE.md)。

## 它解决什么

直接让模型"同时开几个子代理干活"有三个实际坑：

1. **并行是假的**——DSH 批次内工具调用顺序执行，一个 `dispatch` 内部 `await` 结果就会串行；
2. **写域会撞**——多个子代理同时改同一批文件，冲突只能靠人收场；
3. **过程不可见**——子代理在后台写文件，用户不知道谁在做什么、产出了什么。

SuperAgent 的答案：编排态**从日志投影折出**（不 fork DSH core），派发**非阻塞**、由宿主定时器**自动推进依赖**，写入范围在计划阶段就锁定，页面用 DOM 光标与文件面板展示"谁在哪"。

## 快速开始（3 分钟）

```bash
# 1. 把插件目录挂进 DSH profile（或 GUI：插件 → 已安装 → 添加插件，选本地路径）
#    Windows:
mklink /J "%USERPROFILE%\.dsh\profiles\desktop\node_modules\superagent" "<repo>\superagent-bundle"
#    macOS / Linux:
ln -s "<repo>/superagent-bundle" "$HOME/.dsh/profiles/desktop/node_modules/superagent"

# 2. 在 profile 的 package.json 里把 "superagent" 加入 dsh.profile.bundles（或在 GUI 插件页启用）

# 3. 重启 DSH Desktop
```

然后直接对 lead 说一句需求即可：

> 把 README 补一段安装说明、再给 test/ 加一个冒烟脚本，两件事并行做。

插件会注入使用指引，lead 调 `superagent_run` 自动草拟计划 → 弹出**计划审批卡** → 批准后自动并行派发。也可以显式使用：

| 工具 | 作用 |
|---|---|
| `superagent_run` | 一句话需求 → 草拟计划 → 审批闸门 → 并行派发（推荐入口） |
| `superagent_plan_submit` | 已有明确任务清单时直接提交计划（DAG 校验 + 审批） |
| `superagent_dispatch_task` | 手工派发单个任务（立即返回，后台执行） |
| `superagent_task_list` / `_get` / `_create` / `_update` | 任务台账（claim/complete/block/unblock/release/fail） |
| `superagent_ledger_view` | 只读查看编排态（阶段、计划版本、任务、闸门） |
| `superagent_doctor` | 环境体检（11 项，含运行时版本、服务、路由、账本目录） |
| `superagent_selfcheck` | presence 通道自检（当前会话/子代理数） |

## 页面上的三个可见物

- **彩色光标**：每个运行中的子代理一个颜色，光标跟随工作位置——思考/调工具时停在对话区，写出文件后滑到面板里的文件行，结束后淡出。
- **状态面板**：右下角，可拖动（标题栏）、可收起成 `SA · N` 胶囊；列出在跑子代理的状态/动作/耗时与「最近产出」文件。
- **产物卡片**：写入的文件由子代理的 `structured_output.files` 落账，面板逐行显示。

## 仓库结构

```
superagent-bundle/        插件本体（host + web 两半，零构建）
  src/                    index / projection / ledger / schema / gate / store / tools / dispatch / planner / presence / doctor
  lib/client.js           手写 ModuleLoader bundle（光标层 + 面板）
  cordis.patch.yml        插件 bundle 补丁
DESIGN.md                 设计与审查稿（含 M1–M8 实测记录）
M0-VERIFY.md              M0 五项实机验证清单（可复跑）
docs/                     M7 / M8 验收记录
test/                     账本、投影、presence、派发、规划器的离线冒烟
m0-probe/                 M0 探针源码（历史）
.probe/                   开发期脚本（不进 git）
```

## 重放与恢复语义

- **权威记录**：每次工具调用把计划/闸门/任务变更写进 `tool/result.meta.superagent`（durable，随会话日志回放）。
- **投影**：`sessionProjections` 以 `STATE_VERSION=2` 折出账本，重启自动重放。
- **快照兜底**：`.superagent/ledger-<rootSessionId>.json`（原子写），投影不可用时回退。
- **闸门**：plan-review 卡批准→Executing；拒绝→Planning；超时/未答→PlanReady（并在 meta 里显式记录 `pending`）。
- **崩溃**：DSH 会给中断的调用补 `interrupted-tool-result-*`（`isError`、无 meta），本插件据此把"未知结果"标为 blocked，不重试猜测。

## 已知边界

- 页面光标是 DOM 光标，不是系统鼠标；位置按活动目标区域计算，不伪造真实操作路径。
- 子会话结束后光标约 8 秒淡出；点击跳转子会话、产出文件点击预览未做。
- reviewer 跨模型路由、三平台 CI、workspace lock 未实现；`engines.dsh` 针对 0.2.2-rc 线。
- 客户端改动刷新页面生效，host 改动重启生效（`hmr watching []` 为正常）。
- 开发期不要反复用 `plugin_manager install_bundle` 指向本仓库：pnpm 的 injected 模式会把目录"移"进 `node_modules`（见 docs/M8-ACCEPTANCE.md）。

## 许可

MIT，见 [LICENSE](LICENSE)。