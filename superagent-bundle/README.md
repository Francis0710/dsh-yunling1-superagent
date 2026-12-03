# dsh-yunling1-superagent（SuperAgent 插件）

给 DeepSeek Harness（DSH）补上一段"计划 → 人工审批 → 可派发子代理 → 可审计"的编排工作流：
模型用工具提交**结构化计划**，host 端弹出 **plan-review 人工闸门**；批准后按 DAG 派发
`spawn` 子代理执行任务，每一步结论都落到 `superagent` 投影与 durable 的 `tool/result.meta`。

> 这不是独立 CLI/CI 产品，也不是替代 DSH。它要求 **DSH ≥ 0.2.2-rc.1**（本机实测
> `0.2.2-rc.5`）且所用模型支持 tool calling。它只补编排与审批，不改变 DSH 的权限/沙箱。

---

## 5 分钟 quickstart

**推荐：用插件管理器安装**（这样才会出现在 GUI 的「插件 → 已安装」列表里）：

```text
插件 → 已安装 → 添加插件 → 输入本地路径：<repo>\superagent-bundle
# 或让 agent 调：plugin_manager install_bundle target=file:superagent-bundle
```

它会：把 `dsh-yunling1-superagent` 写进 profile `package.json` 的 `dependencies`（`file:…` 规格）与
`dsh.profile.bundles`、跑一次 `pnpm install`、立即生效。

> **注意（实测踩坑）**：该 profile 的 pnpm 用 `injectedDeps` 方式安装本地依赖，会把
> 源目录"注入"进 `node_modules/dsh-superagent`（真实拷贝，不是链接），**安装后源目录可能
> 变空**。安装完成后若发现 `superagent-bundle/` 为空，用
> `cp -a "$USERPROFILE/.dsh/profiles/desktop/node_modules/superagent/." superagent-bundle/`
> 恢复；开发期改完源码，把改动同步进 `node_modules/dsh-superagent` 再重启，不要重复
> install_bundle。

只往 `dsh.profile.bundles` 里加名字、不加依赖时：插件**能跑**，但 GUI「已安装」列表
**不显示**（inventory 以 `installed` 标记过滤）。

首次使用（M8 起是全自动路径）：

1. 直接说需求（如"帮我给这个仓库补一份 README 并检查链接"），模型会调
   `superagent_run` 自动拆成计划 → 弹出**计划审批卡** → 点"批准"；
   也可以输入命令 `/superagent <需求>` 触发同一条链路。
2. 批准后**后台自动并行派发**就绪任务（不再需要逐个手工派发）；依赖完成后自动
   派发下游任务。`superagent_ledger_view` 随时看账本。
3. 看界面：**页面会出现每个子代理的彩色光标 + 名字/动作标签**；右下角面板列出
   在跑的子代理（状态/耗时）和最近产出的文件（M8-B/C）。
4. 想让模型自己盯进度时说"看一下现在的子代理"，它会读 `superagent_ledger_view`
   或 `superagent_selfcheck`。

重启 DSH 后插件才加载（插件文件改动不会热重载；`hmr watching []` 是正常现象），
重启后调 `superagent_doctor` 应显示"全绿"。

---

## 工具（11 个，注册在会话工具集）

| 工具 | 用途 |
|---|---|
| `superagent_plan_submit` | 提交计划（`{summary, tasks[]}`，DAG 校验）→ 人工闸门 → 写账本；返回 `{ok, plan:{version,hash,taskIds}, gate:{outcome}}` |
| `superagent_ledger_view` | 读账本：阶段/计划版本/任务/闸门；中断的 owner 显示 `blocked`+`interrupted` |
| `superagent_task_create` | 执行期追加任务（id 唯一、依赖必须已存在、DAG 无环） |
| `superagent_task_list` / `superagent_task_get` | 列表 / 单任务详情 |
| `superagent_task_update` | `claim / complete / block / unblock / release / fail`（含依赖与角色校验） |
| `superagent_run` | **一句话需求**：自动草拟计划 → 人工审批卡 → 并行派发就绪任务（M8-E） |
| `superagent_dispatch_task` | **非阻塞**派发一个 pending 任务（立刻返回；子代理后台执行，完成后自动落账）（M8-A） |
| `superagent_doctor` | 只读体检：运行时版本、平台、cwd 可写、sessions/userQuestions/subagents/worktrees、账本、presence 路由 |
| `superagent_selfcheck` | presence 通道自检（会话服务是否可用、当前有几个子代理） |

> 写工具的参数 schema 是 JSON Schema（不是 zod）。所有工具都用 `output.presentationMeta`
> 把摘要写进 `tool/result.meta`（durable，可重放）。

---

## 持久化语义（三个要点，权威在日志）

1. **`tool/result.meta` 是权威**：`meta.superagent` 记录 `plan` / `gate` / `task` /
   `ledger` 摘要，跨重启由日志折叠重放。重启恢复时平台会补
   `interrupted-tool-result-*`（**不带 meta**），一律按"未决"处理。
2. **`superagent` 投影做内存态**：`sessionProjections.register`，`STATE_VERSION=2`；
   从同一批 `tool/result` meta 折出账本；旧版本（v1）状态视为不完整、降级为空账本。
3. **`.superagent/ledger-<rootSessionId>.json` 做兜底**：原子写（tmp+rename），只在
   投影不可用/首次装配时读取；与日志重放冲突时以日志为准。

关键语义：

- plan-review 闸门走 `askTimed`（默认 180 s）；**超时/无应答 = 未批准**，pending/failed
  一律映射为拒绝（永不自动通过、永不跳过）。
- 计划版本单调递增（v1 → v2 …），同一会话重复提交会覆盖旧版本号。
- 子代理结论必须匹配 `outputSchema`（`structured_output`）；没有结构化返回时子代理
  失败/被中断，父侧把该任务标为 `blocked`，不把子代理的文本当成结论。

---

## presence rail（子代理在场视图）

- 数据：`ctx.sessions.list()` 的 live 会话 → 按 `header.origin==='subagent'` 归到 root →
  读事件尾部推断"当前动作"（思考中 / 推理中 / 调 `tool/名称` / 处理结果 / 已结束）
  与账本任务关联（`owner === childSessionId`），显示任务 id/title。
- 通道：**认证 fetch 路由** `POST /api/superagent/presence`（`connection.fetch.register`，
  走 connection 的 cookie 鉴权）。*注意：裸 `webServer.register` 的路由会被认证层拦成
  401 不可用。*
- 前端（M8-B/C）：`lib/client.js`（手写 ModuleLoader bundle），在 `shell.overlay` 槽渲染：
  ①**页面彩色光标层**（`pointer-events:none`，每个子代理一个光标 + 名字/动作标签，
  按确定性位置缓慢漂移，`prefers-reduced-motion` 下静止——**不碰系统真实鼠标**）；
  ②右下角面板：在跑列表（状态点/动作/耗时）+「最近产出」文件卡片（来自账本
  `task.files`）。1.2 s 轮询，无数据自动隐藏。
- 数据里额外带 `files`：子代理完成时 `structured_output.files` 落账，面板即"看得见
  改了什么"；更细的改动仍以 `superagent_ledger_view`/git diff 为准。
- **光标只在“电脑操作”时出现**：任务标题包含电脑操作类关键词（电脑操作/桌面/屏幕/
  截图/鼠标/键盘/点击/浏览器/Office/Excel/PDF/渲染…），或子代理正在调用桌面/GUI 类
  工具（computer/screenshot/click/browser/office_render 等）时才绘制彩色光标；纯代码
  任务（read/write/edit/bash/dispatch）不显示光标，避免干扰。光标跟随实际工作位置：
  调 GUI 工具时停在对话区（输入框上方），写出文件后滑到面板里的该文件行；子代理
  结束后光标淡出（约 8 秒）。点击跳转子会话未做。
- 右下角面板**可拖动**（按住标题栏），位置记在 localStorage；标题栏 `–` 收起成
  `SA · N` 胶囊，点胶囊展开，不挡输入框。

---

## 验证

```bash
# 纯逻辑层（不依赖 DSH）
node test/smoke-m2.mjs   # 账本/DAG/claim/complete
node test/smoke-m5.mjs   # presence 逻辑
node test/smoke-m6.mjs   # 投影版本迁移/快照降级
node test/smoke-m8.mjs   # 非阻塞并行派发/DAG 推进/files 落账
node test/smoke-m8b.mjs  # 自动草拟计划（JSON 解析/校验）
# 会话日志侧
node .probe/scan-superagent.mjs      # 扫 superagent 相关记录（name/meta/outcome）
node .probe/inspect-session.mjs      # 检查会话记录、中断调用、meta 大小
```

---

## 排障

| 现象 | 处理 |
|---|---|
| 工具不存在 / `unknown tool` | 没加载：检查 profile `dsh.profile.bundles` 里有 `superagent`；`superagent_doctor` 的 plugin 项 |
| 计划闸门不弹 | 当前会话没有 user-questions answerer（headless/CI）；`ask` 返回 `NO_PROVIDER` |
| presence 空白 | 跑 `superagent_selfcheck`：`sessions 服务=可用` 才说明注入正常；有子代理时应 `会话 2 / 子代理 1` |
| 重启后账本空 | 看日志里 `tool/result.meta.superagent` 是否存在；快照 `.superagent/ledger-<root>.json` 是否被删除 |
| 子代理失败 | 看 `superagent_ledger_view` 该任务 `note`；`task_update unblock` 后可重派 |

---

## 卸载

1. GUI「插件 → 已安装」里关掉 superagent，或从 profile `package.json` 删
   `dependencies.superagent` 与 `dsh.profile.bundles` 里的 `superagent`；
2. 删除 `node_modules/dsh-superagent`；
3. 重启 DSH。

---

## 已知缺口（诚实清单）

preset 四角色与 reviewer 预审、workspace lock（多窗口账本）、预算/暂停/停止、
git checkpoint 回滚、权限解锁卡片、mac/Linux + CI 矩阵、LICENSE/i18n 未实现。
上述均不在当前"可运行"范围内。