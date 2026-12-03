# M8 验收记录（并行派发 · 页面光标 · 可见产物 · 使用入口 · 全自动入口）

日期：2026-12-03 ｜ 环境：Win x64 · DSH Desktop 0.2.2-rc.5 · 模型 deepseek-v4.1-flash-1017

## 验收方式

以**用户屏幕上实际看到的内容**为准，不以账本或文件落盘代替目视验收。每项记录"做了什么 / 证据 / 结论"。

## A 真并行派发（非阻塞 + 宿主侧自动派发）

**实现**：`src/dispatch.js` 的 `dispatchTask` 非阻塞（claim → `startActivation` → 立即返回 `{ok:true,childId}`），子代理在后台运行、完成时落账；`autoDispatchTick` 每 3 s 扫 root 会话，按依赖与写域自动派发所有就绪任务；`startAutoDispatch` 在插件加载时注册定时器。

**证据 1（计划驱动，未经手工派发）**：计划 v5（m8-a / m8-b / m8-c 各写 `docs/m8-*.md`，验收要求先 sleep 20 s）批准后，三个任务在 ~1 分钟内自动变为 completed：
- `docs/m8-a.md` 178 B（22:57:03）
- `docs/m8-b.md` 203 B（agent-15，22:57:01）
- `docs/m8-c.md` 252 B（22:57:22）
- 账本：`阶段=Completed 计划=v5 任务=[m8-a/b/c=completed] 阻塞=0 闸门=7 条`，三任务 `files` 均正确落账。

**证据 2（一句话入口）**：`superagent_run` 提交计划 v6（e2e-p1 / e2e-p2），返回「已派发 e2e-p1（子代理 e593b46c）、已派发 e2e-p2（子代理 8e85333e）」——**同一次调用内两条子代理同时启动**；`docs/e2e-p1.md` 23:05:55、`docs/e2e-p2.md` 23:05:47，两个文件时间差 8 秒，均在实际派发后 1 分钟内完成。

**结论**：A 通过。DSH 批次内工具调用是顺序执行的（实测两次 dispatch 相隔 12.8 s），并行必须由宿主定时器承担——这是 M8 之前"一次只有一个子代理"的根因。

## B 页面彩色光标视图

**实现**：`lib/client.js` 通过 `shell.overlay` 注册全屏 `pointer-events:none` 层（`__sa_layer`，z-index 34）；每个 live 子代理一个彩色光标（8 色盘、按 sessionId 哈希）+ 名字/动作胶囊标签；位置由 sessionId 确定性生成，带轻微漂移；`prefers-reduced-motion` 下静止；完全不动系统鼠标。数据来自认证 fetch 路由 `POST /api/superagent/presence`，1.2 s 轮询。

**证据**：用户 23:05 在页面上确认「**都有**」——多个彩色光标 + 名字/动作标签同时出现；`cordis_inspect_query`（client `Slots.listSubTree shell.overlay`）显示 `superagent-presence`（order 60，active=true）已挂载。

**结论**：B 通过（用户目视验收）。

## C 可见产物

**实现**：右下角面板 `__sa_panel` 列出"SuperAgent 子代理 · N 个在跑"、每行状态点 + 名字 + 当前动作 + 耗时；下方"最近产出"列出已完成任务的 `files`；工具动作带文件路径（`tool · path`）。

**证据**：光标验收同屏可见面板；账本中 v5/v6 任务的 `files` 均有值；完成后面板显示 `docs/m8-a.md` 等文件行。

**结论**：C 通过。

## D 使用入口

**实现**：①插件加载时通过 `ctx.systemPrompt.section()` 注入使用指引（可拆成 2+ 独立子任务时优先 `superagent_run`；已有清单用 `superagent_plan_submit`；批准后自动派发；不强行拆；不留需交互任务）；②注册 `/superagent <需求>` 命令，走与 `superagent_run` 相同的草拟→审批→派发链路。

**证据**：系统提示与命令注册在插件加载时执行（同一插件进程内 `commands.register` 成功，见启动日志无报错）。

**结论**：D 基本通过；命令的 GUI 交互（在输入框敲 `/superagent`）尚未由用户实测，列为待确认项。

## E 全自动规划入口

**实现**：`src/planner.js` 的 `draftPlan` 用 `ctx.llm.stream`（调用方 agent 的 provider/model/effort）生成 JSON 计划 → `validatePlan` 校验 → `askPlanGate` 弹 plan-review 卡 → `importApprovedPlan` 写账本 → `autoDispatchTick` 立即并行派发。

**证据**：22:57 首次 `superagent_run` 返回「计划已提交：v6 8004da384900，2 个任务；人工闸门=approved」，两条子代理并行完成并写文件；账本 `Completed 计划=v6 任务=[e2e-p1=completed, e2e-p2=completed] 闸门=8 条`。

**结论**：E 通过。

## 已知边界（诚实声明）

- 光标是页面 DOM 光标，不是系统鼠标指针；位置由哈希决定、只做轻微漂移，不伪造真实操作路径。
- 子会话 settle 后光标立即消失（不做 10 分钟留存）；点击跳转子会话、展开/收起、最近产出点击预览未做。
- 批次内工具调用顺序执行，因此派发必须由宿主定时器完成——不要用"一次批量调用多个 dispatch"来追求并行。
- 客户端改动需刷新页面生效，host 改动需重启生效（`hmr watching []` 为正常现象）；重复 `install_bundle` 会把源目录注入进 `node_modules`，开发期请手工同步。
- reviewer 跨模型路由、三平台 CI 未实现（见 DESIGN 附录 D.6/D.7）。
## v0.9 增量（用户反馈驱动，2026-12-03 晚）

| 反馈 | 落地 | 验证 |
|---|---|---|
| 光标原地漂浮"很怪异"，应"操作什么光标移动到哪" | 光标目标由活动决定：思考/调工具→对话区锚点（以输入框位置推算工具卡片区域）；写出文件→面板文件行；结束→淡出前滑向产出。目标变化才滑行（900 ms），稳定时不位移 | 用户目视；页面无漂浮动画 |
| 右侧面板挡界面 | 标题栏拖动（clamp 视口、localStorage 记忆）、`–` 收起为 `SA · N` 胶囊、点胶囊展开；光标层保持 `pointer-events:none` | 拖动/收起/刷新后位置保持 |
| 处理代码问题时不要显示光标，处理电脑操作时再出现 | 双信号：①任务标题/计划文本命中电脑操作关键词（电脑操作/桌面/屏幕/截图/鼠标/键盘/点击/浏览器/窗口/Office/Excel/Word/PPT/PDF/渲染/导出/打印）；②GUI 工具名（computer/screenshot/click/browser/office_render 等）且状态为 tool。纯读写/命令/派发类不渲染光标，面板不受影响 | `test/smoke-presence-filter.mjs` 7 分支全过；m9/m10 代码类任务无光标、m11 电脑操作类任务出现光标 |

**诚实边界**：显隐是名称启发式，不读用户意图；真正的桌面控制工具应由工具声明类别。光标仍是 DOM 层模拟，不是系统鼠标。

## 仓库就绪状态（本地，未推送）

- `git init` + 两次提交；工作区干净；**未添加 remote、未 push**（用户 22:25 明确"暂时先不上传"，后续以实机验收为前提确认）。
- 已具备：`LICENSE`（MIT）、`.gitignore`（node_modules/.superagent/.probe/*.log/e2e/）、根 `README.md`（安装/一键用法/工具表/结构/边界）、`test/` 六个冒烟 + 光标过滤器测试、`docs/M7-ACCEPTANCE.md`、`docs/M8-ACCEPTANCE.md`。
- 已脱敏：DESIGN.md / M0-VERIFY.md / bundle README 中本机绝对路径已替换为 `<repo>` / `%USERPROFILE%` / `<workspace>`。
- 未做：三平台 CI、npm 发布（包名 `superagent` 与 npm 同名库冲突，发布需改名或加 scope）、`/superagent` 命令的 GUI 人工实测。
