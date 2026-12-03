# dsh-yunling1-superagent

SuperAgent 是 DeepSeek Harness（DSH）的一个插件 bundle：把一句话需求拆成有依赖关系的任务图，经人工审批后由多个子代理**并行**执行，过程与结果可审计、可恢复，页面上还能看到每个子代理的彩色光标。

> 当前版本 `0.1.0-dev.0`，在本机 Windows x64 · DSH `0.2.2-rc.5` 上完成 M0–M8 全链路实机验收。

## 能力

- **计划审批**：`superagent_plan_submit` / `superagent_run` 生成计划 → 弹出 plan-review 审批卡 → 批准后才执行。
- **并行派发**：非阻塞派发，多个子代理同时跑；宿主每 3 秒自动把依赖已满足的任务交给空闲轮次。
- **账本与恢复**：权威态在 `tool/result.meta`（durable），`sessionProjections` 重放重建，`.superagent/ledger-<rootId>.json` 兜底；父进程被杀后自动补 interrupted 结果。
- **可见性**：`shell.overlay` 全屏层，每个**电脑操作类**子代理一个彩色光标，跟随对话区/文件位置；右下角面板可拖动、可收起，列出在跑子代理与最近产出文件。
- **使用入口**：插件向系统提示注入使用指引；`/superagent <需求>` 命令与 `superagent_run` 走同一条链路。
- **自检**：`superagent_doctor` 11 项检查（插件/运行时/服务/写权限/presence 路由等）。

## 工具

| 工具 | 作用 |
| --- | --- |
| `superagent_run` | 一句话需求：草稿计划 → 审批 → 自动派发（E2E 入口） |
| `superagent_plan_submit` | 提交明确任务清单 `{summary,tasks[]}`（DAG 校验 → 审批 → 账本） |
| `superagent_dispatch_task` | 立即派发一个就绪任务（非阻塞，后台落账） |
| `superagent_task_create` | 执行期追加任务 |
| `superagent_task_list` / `superagent_task_get` | 列表 / 详情 |
| `superagent_task_update` | `claim / complete / block / unblock / release / fail` |
| `superagent_ledger_view` | 账本：阶段 / 计划版本 / 任务 / 闸门 / 中断标记 |
| `superagent_selfcheck` | 诊断：presence 数据源、会话数、子代理数 |
| `superagent_doctor` | 环境与能力体检 |

## 安装

1. 确保 DSH Desktop 已安装且可用（本插件只测过 Windows x64）。
2. 在 profile 的 `node_modules` 下建立 junction 指向本仓库的 `superagent-bundle`：
   ```powershell
   New-Item -ItemType Junction `
     -Path "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-yunling1-superagent" `
     -Target "<repo>\superagent-bundle"
   ```
3. 在 profile `package.json` 的 `dsh.profile.bundles` 末尾加入 `"dsh-yunling1-superagent"`。
4. 重启 DSH Desktop。
5. 重启后让 agent 调 `superagent_doctor`，应显示“全绿”。

> 也可以走图形界面：插件 → 已安装 → 添加插件 → 输入本仓库 `superagent-bundle` 的本地路径。注意 pnpm 的 injected 依赖会把源目录“搬进”`node_modules/dsh-yunling1-superagent`（真实拷贝），安装后若源目录变空，用 `cp -a "<profile>/node_modules/dsh-yunling1-superagent/." superagent-bundle/` 恢复；开发期改完源码需同步进 `node_modules/dsh-yunling1-superagent` 再重启。

## 使用

- 直接说需求，模型会判断是否适合拆分；适合时自动走 `superagent_run`。
- 也可以显式输入 `/superagent 把这件事拆成两个独立子任务并行做`。
- 已有明确清单时直接提交 `superagent_plan_submit`。
- 批准后自动派发；随时 `superagent_ledger_view` 看进度。
- 页面右侧（或右下角可拖动面板）看彩色光标与最近产出；光标只在电脑操作类任务出现，代码类任务不显示。

## 验证

```powershell
node test/smoke-m2.mjs      # 账本/投影/校验
node test/smoke-m4.mjs      # 写域/依赖守卫
node test/smoke-m5.mjs      # presence 快照
node test/smoke-m6.mjs      # 升级重放
node test/smoke-m8.mjs      # 自动派发/并行/落账
node test/smoke-m8b.mjs     # 计划草稿解析
node test/smoke-presence-filter.mjs  # 光标显隐规则
```

## 已知边界

- 只在 Windows x64 + DSH `0.2.2-rc.5` 实测；未跑三平台 CI。
- 未实现 workspace 级写锁、reviewer 跨模型路由、npm 发布（包名与 npm 上同名库冲突，仅 GitHub 分发）。
- 光标基于子代理状态/动作的启发式定位，不是屏幕级真实鼠标。
- `.probe/`、`.superagent/`、`docs/` 下演示产物是本地验证痕迹，已加入 `.gitignore`。

## 许可

MIT，见 [LICENSE](LICENSE)。