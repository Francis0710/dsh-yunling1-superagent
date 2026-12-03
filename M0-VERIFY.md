# M0 最小实机验证清单（v0.4 配套）

目标：用 5 个最小实验，验证 v0.4 里**没有源码兜底、只能实机确认**的假设。每项都给出：要验的设计假设 → 怎么操作 → 通过判定 → 不通过怎么改稿 → 留证命令。

预计总用时 15–20 分钟，重启 DSH 两次（装探针一次、卸载一次）。**M0 只验"平台能否这样用"，不代表 M1 开工。**

---

## 0. 准备：装探针插件（一次性）

探针源码在仓库内：`m0-probe/`（`index.js` / `package.json` / `cordis.patch.yml` / `inspect-session.mjs`）。

**Step 1 建目录联接**（cmd，无需管理员；把仓库目录挂进 profile 的 node_modules）：

```cmd
mklink /J "%USERPROFILE%\.dsh\profiles\desktop\node_modules\m0-probe" "<repo>/m0-probe"
```

**Step 2 在 profile 补丁末尾追加插入条目** —— 编辑 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`，在文件**最末尾**追加（顶层是 YAML 数组，追加一个数组元素即可）：

```yaml
- insert:
    - id: m0-probe
      name: m0-probe
```

**Step 3 完全退出 DSH 再启动**（托盘菜单退出，不是关窗口），新开会话。

**Step 4 冒烟**：对模型说

> 调用 m0_meta，bytes=16。

看到返回 `{"bytes":16}`、且没有报"未知工具"，即安装成功。失败时看 `%USERPROFILE%\.dsh` 下的日志，或把 insert 条目删掉重启确认恢复。

> 备选：也可以走插件管理面板 `install_bundle` 本地安装，本清单不展开。

**留证工具**（本机已验证可跑）：

```bash
cd /f/DSH/SuperAgent
node m0-probe/inspect-session.mjs                       # 最近一个会话的悬空 tool/call + meta 字节数
node m0-probe/inspect-session.mjs --grep=user-question-reply
```

---

## 1. 插件自造提问能否渲染卡片（对应 §6.2、D7、M0-①）

**要验的假设**：闸门写在命令/工具里、用 `ctx.userQuestions.ask()` 自造提问，Web 客户端**会**渲染题卡（客户端不要求提问必须来自 `ask_user_question` 工具调用）。

**操作**（新会话，直接对模型说）：

> 调用 m0_ask，kind=plain，detailChars=0，optionCount=3。然后停下等我点。

**通过判定**：
1. 界面出现题卡，标题含 `M0 probe (plain)`，有 3 个选项；
2. 选任意一个后，工具返回 `{"ok":true,"mode":"blocking",...}`；
3. 留证输出里 `userMessageSources` **不含** `user-question-reply`（即"回答只走 Promise、不落 user/message"成立）。

**不通过（无卡片/无作答入口）**：说明闸门只能挂在真工具调用上（例如 `plan_submit` 里 ask 也拿不到卡片）→ 需要改用 `ctx.commands` + 自持动作卡，或退化为"终端里打字确认"，并把 §6.2/§19.5 的闸门形态改成命令驱动。**这是最高风险项，先跑它。**

## 2. plan-review 长 detail 的渲染上限（对应 §6.2 上限表、M0-②）

**要验的假设**：`intent.kind='plan-review'` 的卡片能承载长正文（计划里目标 ~16–32KB），且不卡死、可展开/滚动。

**操作**：

> 调用 m0_ask，kind=plan-review，detailChars=24000，optionCount=2。出卡后先别点，我截图。

**通过判定**：
1. 卡片正常出现，正文可见（可展开/滚动），Approve/Reject 可点；
2. 点通过后返回 `{"ok":true,...}`。

**不通过/部分通过**：按 24000 → 12000 → 6000 二分重试，把"可稳定渲染的最大 detail 字节数"记进 §6.2 上限表（并据此决定计划正文是否要拆成"卡片摘要 + 文件引用"）。

## 3. 无人应答与超时语义（对应 D7、§19.5、M0-③）

### 3a. 没有 answerer 时 ask 的行为

> 调用 m0_ask，kind=plain，bare=true。

**通过判定**：1 秒内返回 `{"ok":false,...,"error":{"code":"NO_PROVIDER",...}}`（源码预测 `noAnswerer()` → `NO_PROVIDER`），会话不挂起、不卡住。

实际 code 与文案**原样抄进附录 D.3**——它就是"闸门必须在有人值守的界面里跑"的直接证据；headless/无人值守场景必须预检并降级到 blocked/只读。

### 3b. 定时等待超时后返回什么

> 调用 m0_ask，kind=plain，timedMs=2000，detailChars=0。然后**不要作答**，等它自己结束。

**判定点不是对错，而是记下实际形态**（两种都可能，取决于平台是否安装超时任务）：
- A：返回 `{"ok":true,"mode":"timed",...,"answers":{"pending":true,"callId":"..."}}`（= 超时 resolve 为 pending，不抛错）；
- B：返回 `{"ok":false,...,"error":{"code":"ASK_TIMED_OUT"}}`。

把实际 code/形态写进 D7 与 §19.5：**若为 A，插件的闸门要自己实现"pending → 稍后重问"的状态机；若为 B，闸门捕获后直接转 blocked。**

## 4. tool/result.meta 的体积上限（对应 §19.5 记录字段、M0-④）

**要验的假设**：`output.presentationMeta` 写出的 meta 会持久化进 `tool/result`，且能承载至少 1KB（gate 记录）；大 payload 有上限/成本问题。

**操作**：**每个尺寸新开一个会话**（避免模型把 meta 原文再贴进对话，把上下文撑爆）：

> 调用 m0_meta，bytes=1024。

然后依次 `bytes=16384`、`bytes=262144`（1M 单独再试一次，试完立刻新开会话，不要在同一会话继续）。

**通过判定**：`metaSizes` 里出现对应 `metaBytes`（≈ bytes 参数 + JSON 包装开销）；回放该会话不报错；日志增量 ≈ 2×N（一次写、一次回放）。

**不通过/部分通过**：把"能稳定承载的最大字节"记进 §19.5 的 meta 预算；若 1MB 就会拖慢回放，则在 D.3 明确写"gate meta ≤ 1KB，超出的证据走文件引用"。

## 5. 闸门中途崩溃/重启后的状态（对应 D7、§19.5 重启恢复、M0-⑤）

**要验的假设**：重启后"有 tool/call 无 tool/result"= 闸门未完成，插件投影能识别并标 `blocked`；客户端回放不会给出可直接作答的入口。

**操作**：

> 调用 m0_ask，kind=plan-review，detailChars=0，timedMs=600000。

卡片出现后**不要点**，确认卡在（倒计时应在走）。然后用任务管理器**强制结束 DSH NEXT.exe 的全部进程** → 重启 DSH → 回到同一会话。

**判定**：
1. 留证输出 `danglingToolCalls` 出现 `m0_ask`（这就是插件启动时 reconcile 的输入信号）；
2. 客户端回放该卡：观察它是"历史/不可作答"还是"仍可直接作答"。

**两种结果都写进 D7**：
- 若仍可直接作答 → 平台其实能续答，D7 的"重启后一律重问"过保守，可放宽为"先 reconcile、续答成功则复用，失败才重问"；
- 若不可作答 → 维持 D7 现稿：插件投影标 blocked，由人重问。

---

## 留证命令速查

```bash
# 悬空调用 + meta 大小 + 用户消息来源（关键：无 user-question-reply）
cd /f/DSH/SuperAgent
node m0-probe/inspect-session.mjs
node m0-probe/inspect-session.mjs --grep=user-question-reply   # 注意：工具输出里出现该词也算命中，判定请看 userMessageSources

# 指定会话目录
node m0-probe/inspect-session.mjs "<home>\\.dsh\\sessions\\--F-DSH-SuperAgent--\\<会话id>"
```

留证（实测采用，非截图）：① 项看 `m0_ask` 的 `tool/result` `data.meta.gate` + `userMessageSources`；② 项看 `meta.gate.detailChars=24000` 与人工观感；③/④ 看工具返回 JSON 与 `metaSizes`；⑤ 看 `interrupted-tool-result-<callId>` 事件（`isError:true`、无 `meta`）。原始日志：`%USERPROFILE%\.dsh\sessions\<workspace>\<sessionId>\session.v4.jsonl.zstd`。

---

## 结果记录表（已实测，2026-12-03，DSH `0.2.2-rc.5`）

| 项 | 假设 | 结论 | 实测值/证据 | 稿子改哪里 |
|---|---|---|---|---|
| ① 卡渲染 | 插件 ask 也能出卡 | **通过** | 卡片渲染、回传 `{"selected":["Approve"]}`（阻塞 62.6 s）；`userMessageSources` 无 `user-question-reply`；`meta.gate` 落盘 | §6.2、D7（已在 v0.5 写入） |
| ② 长 detail | 24KB plan-review 可读 | **通过** | 24,000 字完整可滚动、无卡顿/截断，可选；`meta.gate.detailChars=24000` | §6.2（detail 可承载整份计划） |
| ③a 无 answerer | 快速 `NO_PROVIDER` | **通过** | 省略 `agent` → **0 ms** 抛 `UserQuestionError/NO_PROVIDER` | 附录 D.3、§19.5 |
| ③b 超时 | resolve pending 或抛错 | **形态 A** | `askTimed(2000)` → 2,063 ms 后 **resolve** `{pending:true,callId}`，不抛错；`approval+timed` → 1 ms 抛 `BAD_INTENT`（approval 禁 wait） | D7、§19.5（pending 要显式映射为未批准） |
| ④ meta 上限 | ≥1KB 可持久化 | **通过（无上限证据）** | 1 KB/16 KB/256 KB/1 MB 全部落盘：1035 / 16395 / 262155 / **1,048,587** 字节；会话文件随之 +1 MB | §19.5（gate meta ≤1 KB；大对象走文件） |
| ⑤ 崩溃重启 | 可检出悬空、不可续答 | **平台自动补结果** | 强杀 DSH 后日志止于 `tool/call`；重启装配时补写 `interrupted-tool-result-<callId>`：`isError:true`、**无 meta**、正文 "outcome is unknown" | §19.5、D.4（判 `blocked` 用 isError/无 meta，不必扫日志） |

### 实测附带发现（两次被平台/探针"打脸"，都写进稿）

1. **meta 不在 `message.meta`**，在 `tool/result` 事件级 `data.meta`（238 条结果中 215 条带 meta；`inspect-session.mjs` 已按此修正）。
2. **`output.presentationMeta` 必须 lossless JSON**：探针首版留了 `detailChars: undefined`，平台直接报 `tool "m0_ask" returned invalid output: output.presentationMeta returned non-lossless JSON`——gate 字段必须逐项显式补齐。
3. **投卡片会"坐实"测试污染**：⑤ 的两张倒计时卡都被当场点掉（8.8 s / 11.9 s），最后改用"进程内自杀"（PowerShell 延迟 `Stop-Process`）才制造出崩溃；正式实现里 gate 卡不要做成"可随手点掉"的样式（D7 的 `display` 要让动作代价可见）。
4. **崩溃后会话日志可读**：914 帧、1630 事件、0 坏行（`tornAt:null`），最后一帧完整；说明 zstd 帧级追加对强杀是安全的。

---

## 卸载（验证完立刻做）

```cmd
rmdir "%USERPROFILE%\.dsh\profiles\desktop\node_modules\m0-probe"
```

删掉 `cordis.patch.yml` 里那 3 行 insert，完全退出并重启 DSH；确认 `m0_ask`/`m0_meta` 已不可见。