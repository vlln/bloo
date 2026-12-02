# HyperAgent 内部运行时架构

> 本文件定义 `HyperAgent` 主大脑的内部运行机制：`ctx.head` 懒换窗模型、三元执行模型（`Background Routines`）、纯粹 `user` 消息与 `dsh` 标准上下文注入、以及 `no_reply()` 静默原语。
> 外部通道与路由见 [Gateway 与通道架构](gateway-and-channels.md)；全局工具索引见 [tools-spec.md](tools-spec.md)。

---

## 0. 第一性原理：最小 Bot、内禀倾向与 Session-as-Actor

> **Bot = 对外唯一身份的 Sessionless 前台大脑（`HEAD`） + 异步执行层（`Worker`） + 一组由事件/定时驱动的后台单目标 Agent（以可组合的后台心流模拟类人“内禀倾向”）。**

### 0.1 最小 Bot 与可组合的内禀倾向

- **最小 Bot 五特性**：对外表现为 **Sessionless**（用户不感知底层上下文窗口与换窗），以 **Session Agent 为原子单位**堆叠实现 **长期记忆**、**主动性**、**可学习** 与 **异步执行（Worker / Tools）**。
- **用后台单目标 Agent 模拟“内禀倾向”**：人类的好奇、矛盾厌恶、损失厌恶与复盘倾向是非任务驱动的；与其在单一对话里塞满互相干扰的内禀指令，不如保持前台唯一身份专注用户当下诉求，把各类内禀动力拆成事件或定时触发的独立后台 Agent：
  - **慢潜意识（事后 / 定时异步）**：挂载于 `ctx.routines`——记忆整理（`memory:capture / semantic`），以及后续演进的做梦联想、Skill 提炼、损失厌恶驱动的自我优化与主动心跳；
  - **快潜意识（同轮旁路 · 远期预留）**：与前台并行响应同一条用户消息、但持有独立审视目标（如矛盾探测、隐性风险与意图对齐）的伴随 Advisor，向 `HEAD` 递纸条而不直接面向用户。
- **反熵增标尺**：凡能做成一个“独立单目标后台 Agent + 纯文本文件”的能力，就不往运行时底座硬编码重型状态机。

### 0.2 统一调度原语（Session-as-Actor）

系统内不区分“Routine 引擎 / Heartbeat 引擎 / Schedule 投递引擎 / Advisor 通道”，底层统一收敛为单一原语 **`Trigger → Run in Session (ephemeral | pointer) → Deliver to (self/null | target)`**；前台 `HEAD` 只是其中唯一绑定了外部通道（桌面 / 桌宠 / 飞书）与四份静态人设文件的特殊 Session 指针：

| 场景 | 触发源（`trigger`） | 运行载体（`session`） | 产出投递（`deliver`） |
|---|---|---|---|
| **记忆整理**（`memory:capture / semantic`） | 事件 / 每日定时 | `ephemeral`（新建一次性） | `null`（只写文件） |
| **做梦 / 学 Skill / 元优化** | 夜间定时 / 失败事件 | `ephemeral`（新建一次性） | `head`（有实质提议才递前台） |
| **`HEAD` 主动心跳**（`heartbeat`） | 周期定时 | **`head`**（复用当前前台指针） | `self`（留在自己，开口或 `no_reply()`） |
| **`Goal` 归属定时**（`schedule_*`） | RRULE / 单次定时 | **`head`**（复用当前前台指针） | `self`（自己处理 / 委派 / 开口） |
| **常驻伴随 Advisor**（远期） | `event:user/inbound` | `ephemeral` 或持久指针 | `head`（同轮递纸条） |
| **Agent 流水线**（远期） | 上游产出事件 | `ephemeral` | `routine:<next>`（接力下一个后台 Agent） |

### 0.3 当前 M2 现状 vs M3 底座演进落点

- **M2 已有实现（刻意克制）**：`ctx.routines` 目前仅提供单飞并发队列与进程内存台账；`memory:capture / semantic` 自行封装 `runMemorySession`、绑定静态 YAML Preset `whale-memory` 与 `setInterval`；`deliver` 仅作占位字段。
- **M3 升级落点（接入第 3 个后台 Agent 前执行）**：
  1. **Session Runner 下沉**：`ctx.routines` 统一包办建 Session、等 `turn/end`、超时清理与落盘台账，插件不再复制 `runMemorySession` 样板；
  2. **通用动态 Preset + 声明式加载**：提供通用后台工作 Preset（运行时注入目标 Prompt 与工具白名单），支持代码注册或 `<DSH_HOME>/routines/<key>.md` 动态新增；
  3. **统一触发器与地址化 `deliver` 路由**：统一绑定 Cordis 事件与持久化定时，按目标地址（`null` / `self` / `head` / `routine:<key>` / `session:<id>`）投递产出；
  4. **动态管理与可观测面**：提供 `list / toggle / trigger / ledger / readOutput`，前端按元数据动态渲染与启停，不再硬编码 `memory:*` 名称。

---

## 1. 单一主大脑与 `HEAD` 懒换窗模型

常驻个人 Agent 的连续性来自 **`Persona（身份）+ Memory（记忆）+ Goal（进行中的事）`**，而不是一条无限膨胀的巨型 Session：

- **对外 Sessionless，对内 `ctx.head` 服务（`HEAD -> current_session_id`）**：宿主通过极薄的 Cordis 服务 `ctx.head` 维护 `<DSH_HOME>/head.json`（记录 `currentSessionId`、`lastActiveAt` 与 `chain` 历史链）。换窗切换时锁内 `await ctx.parallel('head/rotated', { prevSessionId, nextSessionId })`，各独立插件无需硬编码依赖 `HEAD`：
  - `plugins/worker` 完成后仅发射 `ctx.emit('worker/completed', ...)`，由编排层订阅并经 `dsh` 标准 context 注入此刻最新的 `HEAD`；
  - `plugins/goal` 监听 `head/rotated`，自动将名下活跃定时的 `dsh-schedule` `target.sessionId` 批量重绑到新 `HEAD`。
- **同工作时段 vs 跨时段分工**：
  - **同一工作时段内（连续对话撞容量）**：直接复用 **`dsh` 原生 compaction**（不换 Session，`dsh-tool-jobs` 后台 bash 零中断）；在 compaction 触发前同步通知 `plugins/memory` 异步快整理当前可见上下文。
  - **长闲置 / 隔夜或手动换窗（Lazy Rotation + 轻量 Handoff）**：不设后台空转定时器；当下一条消息/事件准备进入 `HEAD` 且 `now - lastActiveAt > 闲置阈值`（如 6 小时）且当前 session 在 `ctx.jobs` 中无存活后台进程（或手动触发 `head.rotate`）时，执行换窗：
    1. 从旧工作窗只读提取最近约 5 轮精炼对话（纯用户原话、精简工具调用摘要、助手回复，严格过滤 `<system-reminder>` 与底层 `step/*` 噪声，并附带 `lastSeq`）作为轻量 `handoff` 持久化到 `head.json`；
    2. 创建干净的新底层 `dsh` session，通过 `dsh` 标准上下文注入 **`Persona`（静态 System Prompt）+ `MEMORY.md`（L1 Hot Cache 全量）+ `[Continuity]`（含最近对话交接与 `history_read` 入口）+ 活跃 `Goal` 摘要**；
    3. 原子切换 `HEAD -> new_session_id`，锁内完成 `head/rotated` 重绑；
    4. 异步触发 `plugins/memory` 快整理旧工作窗的对话（不阻塞新消息进入）。
  - **跨工作窗追溯与历史投影（单一数据源，无 `timeline.jsonl`）**：
    - 用户在新 `HEAD` 中追问更早细节，或由 `MEMORY.md` → `notes/` 中的 `[src: <id>#seq:<n>]` 回溯原文时，模型统一调用精炼只读工具 **`history_read`**（支持默认沿 `head.json` 历史链倒序 `tail`、按 `ref="<id>#seq:<n>"` 一跳直达、按 `afterSeq/beforeSeq` 翻页及 `query` 关键词过滤，自动剔除 `<system-reminder>` 与底层事件噪声）；
    - 前端拉取连续历史时，沿 `head.json` 的 `chain` 倒序读取最近 `dsh` session 并投影纯粹 `user` 消息与最终回复。
  - **后台可观测性（全量入列 + `HEAD` 标记）**：所有由 `ctx.head` 创建的会话（初始窗与每次换窗产生的新窗）均通过 `workspaceId` 挂载到 `dsh` 工作区会话列表方便调试；当前 `HEAD` 自动调用 `ctx.workspaceRegistry.pinSession` 置顶并带 `🐋` 图标标记，换窗（`head/rotated`）时自动取消旧会话置顶并迁移标记至新 `HEAD`。
- **外部多人 / 群聊边界**：仅当未来接入多人或群聊场景时，按群隔离独立会话，避免公共对话污染主人私有 `HEAD`；跨会话对 `Worker` 保持只读可见，不跨归属（`owner`）执行操作。

---

## 2. 三元执行模型与后台单心流底座（`Background Routines`）

为避免模型在同一上下文内频繁切换思维模式（对话/执行 vs 记忆整理 vs 元反思）导致注意力互相污染，运行时将所有 Session 明确分为三类单心流执行体：

| 类别 | 触发方 | 运行形态 | 前台可见性 | 典型职责 |
|---|---|---|---|---|
| **主大脑（`HyperAgent`）** | 用户发言 / 通道互动 / 归属 `Goal` 的 `schedule` | 当前唯一活跃 `HEAD` 工作窗（有 Persona） | 可见（对话流） | 交互沟通、目标推进、委派决策 |
| **委派执行（`Worker`）** | `HyperAgent` 调 `worker_spawn` | 独立子会话（`dsh-subagent` / `codex` / `claude`） | 可见（标题栏“后台在做”+ 完成回传 `HEAD`） | 编码、深度调研等具体任务 |
| **后台单心流作业（`Background Routine`）** | 内部事件（Cordis `ctx.on`）或定时（`dsh-schedule`） | 独立、一次性、无 Persona、极窄工具白名单的无头 `dsh` Session | **完全静默**（不进聊天流、不亮“后台在做”、对模型零工具暴露） | 记忆整理（`memory:capture` / `memory:semantic`）、未来元思维复盘等 |

宿主提供极薄的内部服务 `ctx.routines` 统一承载所有 `Background Routine`：
- **声明式注册**：插件仅声明 `key`（唯一标识）、`triggers`（事件或定时）、`preset`（无 Persona + 窄工具白名单）与 `deliver`（默认 `silent`，必要时才以内部事件通知 `HEAD`）。
- **四项公共底座能力**：① 按 `key` 自动单飞互斥锁；② 低优先级并发上限与失败退避；③ 静默隔离标记与优雅退出清理；④ 统一运行台账（触发源、耗时、token、状态）。
- **演进原则**：v1 仅挂载 `plugins/memory` 作业跑通闭环；后续持续学习、做梦反思、元思维复盘与主动心跳作为独立插件即插即用，不改动底座与主大脑。

---

## 3. KV Cache 友好的上下文分层与独立 `<system-reminder>` 注入协议

为最大化前缀 KV Cache 命中率、降低延迟与成本，并确保 Trajectory 中各类上下文来源正交清晰，进入 `HEAD` 的内容严格按“静态前缀 / 独立上下文事件 / 纯粹用户消息”三层分离：

- **静态前缀（`system/message`，跨轮 100% 稳定）**：
  - 仅包含四份正交人设文件（`IDENTITY.md` → `WORLD.md` → `VALUES.md` → `SOUL.md`，见 [persona.md](persona.md)）及已启用工具各自的简短护栏；
  - 关闭 DSH 无关噪声：禁用 `includeHarnessIdentity`、`harness-dev-context`（DSH 源码/Web GUI HMR 开发提示）与 `deliverable-file-references`（未装配的 `present` 工具提示）。
  - **严禁将动态变化的 `MEMORY.md`、活跃 `Goal` 列表或通道状态拼接到 System Prompt 头部**。
- **独立上下文注入事件（`agent/pre-step` 持久化 `user/message`，禁用 `ctx.systemPrompt.context()` 混装）**：
  - 宿主不把业务上下文塞进 `ctx.systemPrompt.context()`（避免与 `working-directory` / `sandbox:policy` / `approval:policy` 混进同一条 `runtime-context` 快照并互相牵连重发）；
  - 各插件在 `agent/pre-step` 各自注入带独立 `source.kind` 的持久化 `user/message`，并统一采用 `<system-reminder>` 封套（正文内字面 `</system-reminder>` 必须转义）：
    ```xml
    <system-reminder kind="whale:memory" mode="baseline|diff|snapshot|once">
    ...
    </system-reminder>
    ```
  - **更新策略按类型正交**：
    - `whale:memory`（`plugins/memory/context`）：会话首次全量注入 `MEMORY.md`（`mode="baseline"`）；后续内容变更时计算 unified diff 并以 `mode="diff"` 增量注入（若 diff 体积超过全文 70% 或经 compaction 丢失基线则自动回退为新 `baseline`）；内容未变零注入。
    - `whale:goals`（`plugins/goal/agent`）：活跃顶层 `Goal` 摘要（严格 1 行/条，最多 15 条），仅在摘要变化时注入轻量 `mode="snapshot"`。
    - `whale:continuity`（`plugins/head/agent`）：HEAD 换窗交接摘录，仅在新会话首轮注入一次（`mode="once"`）。
    - `whale:turn`（`plugins/head/agent`）：本轮来源通道等极简语义元信息，独立更新（`mode="snapshot"`），不牵连 `whale:memory` 重发。
  - **Skill 与工作区指令边界**：`skill-filesystem` 设置 `includeDefaultRoots: false`，仅扫描随包 `bundledSkillDir` 与 `$DSH_HOME/skills`（不扫描本机全局 `~/.agents/skills`），且 `/whale/system-summary` 与模型侧共享同一真实技能清单；`agent-instructions` 保留默认全局 `~/.agents/AGENTS.md` 与工作区 `AGENTS.md`。
- **`user` 消息与 `assistant` 正文保持 100% 纯粹**：
  - `user` role 消息（`source.kind === 'user'`）只包含用户原话（含可选 Markdown `>` 引用块）与附件，**不拼接 `[from: ...]` / `[msg: ...]` 等机器前缀**；
  - 通道非文本轻互动（如 `desktop:pet` 摸头/戳）经统一 Channel 抽象进入 `HEAD`，以 `source.kind = 'channel:event'` + `<system-reminder kind="channel:event" ...>` 注入，不再伪造用户发言或保留裸 `[Event:body_interaction ...]` 文本；
  - `assistant` 输出的自然语言正文原样投递，宿主**不对正文做任何正则规则匹配或标记剥离**，引用回复与轻动作一律走标准结构化工具（`channel_send` / `channel_action`）。

| 唤醒源归属 | 路径 | 注入内容 | 预期行为 |
|---|---|---|---|
| **通道入站（经 `Gateway`）** | `ChannelAdapter → Gateway → AgentBridge → HEAD` | 1. **用户消息（`source.kind = 'user'`）**：纯粹用户原话 + 独立 `whale:turn` `<system-reminder>`<br>2. **通道轻互动（`source.kind = 'channel:event'`）**：如 `desktop:pet` 摸头/戳，统一 `<system-reminder kind="channel:event">` | 正常回复，或调用 `no_reply()` 静默收口 |
| **宿主内部事件（不经 `Gateway`）** | `plugins/goal` 或 `plugins/worker` → 直接投递 `HEAD` | 1. **定时触发（`schedule`）**：归属 `Goal` 的定时到点（`rebindSession` 仅重绑 active 且目标变更的任务并传入 `actorSessionId`，不产生无意义 `[SCHEDULE CHANGE]`）<br>2. **`Worker` 完成回调（`worker_done`）**：带时间戳的结果摘要 | 唤醒 `HEAD`；仅当产出需告知用户的回复时，再经 `Gateway` 择一出口投递；无需打扰则调 `no_reply()` |

---

## 4. 静默收口原语（`no_reply`）

| 工具名 | 参数 | 返回结构 | 行为边界 |
|---|---|---|---|
| `no_reply` | **无参数** | `{ ok: true, ended: true }` | 本轮不向用户发送文字回复，静默结束回合（适用于无需打扰的定时/事件唤醒、用户礼貌收尾，或已通过 `channel_action` 完成点赞/动作回应时）；不生成出站文本，前台零动静。用户提问、接受提议或交代任务时禁止调用。 |
