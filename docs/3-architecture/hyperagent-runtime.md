# HyperAgent 内部运行时架构

> 本文件定义 `HyperAgent` 主大脑的内部运行机制：`ctx.head` 懒换窗模型、后台活动统一模型（`Activity`）与心跳、纯粹 `user` 消息与 `dsh` 标准上下文注入、以及 `no_reply()` 静默原语。
> 外部通道与路由见 [Gateway 与通道架构](gateway-and-channels.md)；全局工具索引见 [tools-spec.md](tools-spec.md)。

---

## 0. 第一性原理：最小 Bot、内禀倾向与 Session-as-Actor

> **Bot = 对外唯一身份的 Sessionless 前台大脑（`HEAD`） + 异步执行层（`Worker`） + 一组由事件/定时驱动的后台单目标 Agent（以可组合的后台心流模拟类人“内禀倾向”）。**

### 0.1 最小 Bot 与可组合的内禀倾向

- **最小 Bot 五特性**：对外表现为 **Sessionless**（用户不感知底层上下文窗口与换窗），以 **Session Agent 为原子单位**堆叠实现 **长期记忆**、**主动性**、**可学习** 与 **异步执行（Worker / Tools）**。
- **用后台单目标 Agent 模拟“内禀倾向”**：人类的好奇、矛盾厌恶、损失厌恶与复盘倾向是非任务驱动的；与其在单一对话里塞满互相干扰的内禀指令，不如保持前台唯一身份专注用户当下诉求，把各类内禀动力拆成事件或定时触发的独立后台 Agent：
  - **慢潜意识（事后 / 定时异步）**：作为例行活动登记于 `ctx.routines`——记忆整理（`memory:capture / semantic`）、主动心跳，以及后续演进的做梦联想、Skill 提炼与损失厌恶驱动的自我优化；
  - **快潜意识（同轮旁路 · 远期预留）**：与前台并行响应同一条用户消息、但持有独立审视目标（如矛盾探测、隐性风险与意图对齐）的伴随 Advisor，向 `HEAD` 递纸条而不直接面向用户。
- **反熵增标尺**：凡能做成一个“独立单目标后台 Agent + 纯文本文件”的能力，就不往运行时底座硬编码重型状态机。

### 0.2 后台活动统一模型（`Activity`）

系统内所有不在用户当下对话回合中发生的工作，统一用**四个参数**描述（术语见 [术语表](../GLOSSARY.md)）；前台 `HEAD` 只是其中唯一绑定了外部通道（桌面 / 桌宠 / 飞书）与四份静态人设文件的特殊会话指针：

| 参数 | 取值 |
|---|---|
| **触发**（`trigger`） | 时间（周期 / 单次）、空闲（`HEAD` 自上一回合结束起的时长）、宿主事件（`head/rotated`、压缩前、`worker/completed` 等）、主助手派发 |
| **执行体**（`runner`） | `ephemeral`（新建会话）、`head`（当前前台指针）、`pinned:<key>`（复用已有上下文的有名会话）、外部驱动（执行器的非 `dsh` 驱动） |
| **输出去向**（`deliver`） | `self`（留在执行体自身；执行体为新会话时即只写文件 / 不输出）、`head`（递给主助手）、`session:<id>` / `activity:<key>`（递给另一个会话或后台活动） |
| **执行次数**（`times`） | 有限次（含 1 次）或持续；每个实例另有一个由其归属方（`Goal` / 系统 / 用户）控制的开关 |

| 后台活动 | 触发 | 执行体 | 输出去向 | 次数 | 归属 |
|---|---|---|---|---|---|
| **执行器**（`worker_*`） | 主助手派发 | `ephemeral` / 外部驱动 | `head`（`worker/completed` 自动回传） | 1 | 主助手 |
| **定时任务**（`schedule_*`） | RRULE / 单次定时 | `head` | `self`（自己处理 / 委派 / 开口） | 持续 / 1 | `Goal` |
| **心跳**（`heartbeat`） | 空闲 30 分钟 | `head` | `self`（开口、推进或 `no_reply()`） | 持续 | 系统（可关） |
| **记忆整理**（`memory:capture / semantic`） | `head/rotated` · 压缩前 / 每日 `02:00` | `ephemeral` | `self`（只写记忆文件） | 持续 | 系统 |
| **做梦反思**（`dream:reflect`） | 每日 `03:00` | `ephemeral` | `self`（仅写推断层，不直接发动态） | 持续 | 系统 |
| **持续学习**（`learning:review`） | 每日 `04:00` | `ephemeral` | `head`（有技能草稿时发审批卡） | 持续 | 系统 |
| **常驻伴随 Advisor**（远期） | `event:user/inbound` | `ephemeral` 或 `pinned:<key>` | `head`（同轮递纸条） | 持续 | 系统 |

- **定义约束（唯一一条防循环规则）**：后台活动的触发事件不得包含它自身运行产生的事件。该约束在定义时满足，运行时不设拦截与接力深度上限；输出递给 `HEAD` 后 `HEAD` 再作何决定，属于模型判断。
- **概念统一，不强求实现统一**：各类后台活动沿用各自已有实现，只在确有真实需要时合并代码，见 [§2](#2-后台活动的实现对照)。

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

## 2. 后台活动的实现对照

为避免模型在同一上下文内频繁切换思维模式（对话 / 执行 vs 记忆整理 vs 元反思）导致注意力互相污染，需要独立思考的后台工作放在独立执行体中；只需给主助手一次响应机会的后台活动（定时任务、心跳）直接投递 `HEAD`。

| 后台活动 | 实现位置 | 计时 / 触发 | 写入 `HEAD` 的方式 |
|---|---|---|---|
| 执行器 | `plugins/worker`（`worker_*`，按类型选 preset，见 [§2.2.1](#221-执行器类型)） | 主助手调用 `worker_spawn` | `worker/completed` → 编排层 `injectInternalEvent` |
| 定时任务 | `plugins/matter` 包装 `dsh-schedule`（见 [事项系统架构规格](matters.md)） | `dsh-schedule` 原生持久化定时；`head/rotated` 时重绑到新 `HEAD` | `dsh-schedule` 原生投递 |
| 例行活动 | `ctx.routines`（`plugins/routines`）：按 `key` 登记、单飞合并重复触发、持久化每日定时、运行台账、持久化开关 | 声明式 `schedule`（持久化 `lastRunDates`）或事件订阅 / 空闲计时 | 执行体为 `head` 时经 `injectInternalEvent` |

### 2.1 写入 `HEAD` 的统一约束

- 所有投给 `HEAD` 的宿主内部事件一律经 `injectInternalEvent` → `dsh` 原生 `agent.followup()`：消息进入下一回合收件箱并唤醒 agent；`HEAD` 空闲时立即开启回合，回合进行中则排在当前回合之后。不另建写入队列。
- 中断 `HEAD` 回合不丢失排队事件：`dsh` 的 `agent.cancel()` 默认清空收件箱，但宿主唯一的取消点（唤醒回合 180 秒超时兜底）经 `sessionController.cancel({ sessionId })`，其实现固定传 `keepInbox: true`，已排队的心跳与执行器回传会在下一回合照常处理。新增取消点须同样保留收件箱。
- 同一会话只允许当前宿主进程内的唯一 agent 写入；禁止另起客户端或进程续写 `HEAD` 会话。

### 2.2 例行活动底座（`ctx.routines`）

- **登记**：插件声明 `key` 与 `run()`；`run()` 自行决定执行体（新建会话，或调用 `injectInternalEvent` 投递 `HEAD`）。
- **公共能力**：按 `key` 单飞并合并重复触发、运行台账（触发源、起止时间、耗时、状态）、`list()` 供后台活动汇总清单读取，以及按 `key` 持久化的启用开关与每日定时记录（`setEnabled / isEnabled / onToggle`，状态存于 `<DSH_HOME>/routines.json`；关闭后触发直接跳过并以 `disabled` 记入台账，不计为一次运行）。
- **声明式定时调度**：`register()` 支持声明 `schedule: { kind: 'daily', hour, minute? }`（本地时间）或 `schedule: { kind: 'interval', intervalMs }`（固定周期，如 `every 2h` / `every 30m`）以及独立 `timeoutMs`（多步后台会话为 5 分钟，不再受默认 120 秒误杀）。底座每分钟巡检：`daily` 当天未成功运行且到达目标时刻时触发（`trigger = 'schedule:daily'`），成功后将当日日期写入 `routines.json` 的 `lastRunDates`；`interval` 距上次成功已满 `intervalMs` 时触发（`trigger = 'schedule:interval'`），成功后将时间戳写入 `routines.json` 的 `lastRunAtMs`。跨重启不重跑、不漏跑；失败后进程内按周期/当日防刷屏，下次重启可补跑。
- **开关入口**：`POST /whale/routines/toggle`（Gateway 侧 `/gateway/routines/toggle`），请求体 `{ key, enabled }`；未登记的 `key` 返回 404。
- **登记元数据**：`register()` 同时声明 `title` 与 `description`，界面只显示登记方给出的名称；未提供时回退为 `key`，不会因前端缺少映射而消失。另可声明所属 Agent `agent: { id, title? }`：同一 `id` 的例行活动归入同一个 Agent（如 `memory:capture` 与 `memory:semantic` 同属 `memory`「记忆整理」），`id === 'head'` 表示由主助手执行（心跳）；未声明时该例行活动自成一个 Agent，`id` 即其 `key`。
- **声明式自定义例行（`<WHALE_HOME>/routines/<id>.md`）**：
  - 支持将后台例行像 Skill / Worker 一样以纯文本文件扩展：`<WHALE_HOME>/routines/<id>.md`（frontmatter 声明 `title`、`description`、`schedule: daily HH:MM | every <N>h | every <N>m`、`deliver: silent|head`、`timeoutMs`，正文为独立无头会话指令）。
  - 宿主启动时自动扫描加载并注册为 `custom:<id>`（与系统内置命名空间隔离），以 `worker-general` 无头会话在 `<WHALE_HOME>/workspace` 执行；`deliver: head` 且产出非空摘要（不含 `NO_REPORT`）时向 `HEAD` 递纸条。
  - 对主助手暴露 `routine_save`（创建/更新并热注册）与 `routine_delete`（删除并注销，禁止删系统内置例行）；新增或修改后须告知用户，用户可随时在「后台」一键开关或撤回。
- **Agent 清单（「后台」的数据源）**：`GET /whale/agents`（Gateway 侧 `/gateway/agents`）是投影，不另设登记服务：主助手（`id: 'head'`）在前，其次是按 `agent` 字段分组的系统 Agent，最后是执行器（`id: 'worker:<workerId>'`，最近 20 个）。每项形如 `{ id, kind: head|system|worker, key?, title, type?, status, enabled?, createdAt?, lastActiveAt, summary? }`；`title` 对系统 Agent 取登记名、对执行器取任务摘要、对主助手为空（由界面命名）。
- **Agent 详情**：`GET /whale/agents/detail?id=`（Gateway 侧 `/gateway/agents/detail`），未知 `id` 返回 404。`wakeups` 列出全部唤醒原因：主助手为 `messages`、其名下例行活动、`schedules`（活跃目标下启用的定时条数与最近下次时间）与 `worker-reports`；系统 Agent 为其例行活动（含开关、状态、上次运行与失败原因 `error`）并附 `runs`（运行台账最近 10 条，不含 `disabled`）；执行器为 `dispatch`，并附 `worker: { prompt, result, sessionId, completedAt, transcript }`，`transcript` 从其会话日志读出（任务、回复、工具名、结束原因）。
- **执行器记录以会话为准**：本地执行器的进程内记录只是其 `dsh` 会话（`whale-worker-<时间>-<后缀>`，`workerId = wrk_<后缀>`）的缓存。宿主启动时按会话列表重建最近 50 个执行器的记录：任务取第一条 `source.kind === 'user'` 的用户消息，结果取最后一条回复，状态取最后一次 `turn/end`（`completed` → 完成，`interrupted` / `aborted` / `cancelled` → 中断，其余 → 失败）；回合已开始而未结束、且无存活 agent 的视为被重启中断。

#### 2.2.1 执行器类型

- **类型即 preset**：id 以 `worker-` 开头、且装载成功的 agent preset 就是一种执行器类型；其他插件声明一行这样的 preset 即新增一种类型，不改 worker 插件。类型清单读自 `ctx.agentPresets.list()`，按 preset 的 `order` 排列，名称与说明取自 preset 自己的 `name` / `description`。
- **随包类型**：唯一内置类型 `worker-general`「通用」，由 `dsh` 的 `standard` 裁剪而来，沿用其原生人设与 `AGENTS.md` 读取，同时开启 `apply_patch` 与网页搜索；去掉需要有人在场或越出任务的能力（向用户提问、计划模式、`present`、`dsh` 自带定时与目标、子 Agent、插件管理）。未来接入外部引擎（如 Codex / Claude Code）时再作为额外 `worker-*` 类型挂入。
- **选择**：`worker_spawn` 的 `type` 参数接受完整 id、去掉 `worker-` 前缀的名字或唯一前缀；省略即 `worker-general`；未知或不唯一时报错并列出可用类型，不开会话。工具说明中的类型列表在投影工具定义时读取宿主缓存（宿主启动后读一次、每次派发时刷新），只在安装或卸载类型时变化；不在 preset 装载过程中等待清单，以免等到自身。
- **记录**：类型即会话的 `agentPreset`，宿主重建执行器记录时从会话头读回（见上「执行器记录以会话为准」）；此前以 `standard` 运行的执行器照原样显示。

### 2.3 心跳（`heartbeat`）

- **触发**：订阅 `HEAD` 的 `agent/status`：`running` 时停止计时，`idle`（任一回合结束，无论由用户消息、定时任务、执行器回传还是心跳本身引起）时重新计 30 分钟，到点即触发；宿主启动时 `HEAD` 视为空闲并开始计时。正在进行的回合不会到点，故无需“忙则跳过”规则；心跳回合本身也会重置计时，不会连续触发。空闲时长可经环境变量 `WHALE_HEARTBEAT_IDLE_MS` 覆盖，仅用于隔离验证。
- **注入**：仅投递一条结构化心跳事实事件 `{"event":"heartbeat"}`（`source.kind = 'heartbeat'`，按主动唤醒处理，回复走默认出口），时间由 `dsh` 原生时间上下文提供，不附加自然语言指令；冷会话尚未激活内存 `agent` 时经 `sessionController.prompt()` 兜底唤醒。投递失败时该次运行以 `failed` 记入台账，并自动重装下一轮空闲计时，避免单次失败导致心跳永久停摆。
- **实现位置**：`host/lib/heartbeat.mjs`（计时与登记）由 `life.mjs` 在获得 `ctx.routines` 后创建，并接入 `HEAD` 的状态事件。
- **行为**：收到心跳时可以做什么、何时选择 `no_reply()`，写在静态人设 `VALUES.md` 中；代码不设上限、安静时段或冷却。勿扰开启时按 [提醒与打扰节律](../1-requirements/interface-and-experience.md#5-时间维度准则ui-时序与连续性) 静默写入，不冒桌宠气泡、不弹通知。
- **历史投影**：对话界面只投影用户原话与她发出的回复，以 `no_reply()` 结束的心跳回合天然不呈现；`history_read` 跳过非用户来源的消息与 `no_reply` 的调用和结果。
- **开关**：「后台 → 主助手 → 什么会唤醒它」中可关闭；关闭后计时器停止。

### 2.4 `HEAD` 上下文读数（`/usage`、`/context`）

- `GET /whale/head/context`（Gateway 侧 `/gateway/head/context`）读取当前 `HEAD` 会话经 `sessionController.projections({ sessionId })` 得到的 `dsh-token-meter` 投影：`tokenUsage`（本窗口累计的未命中缓存输入、缓存读写与输出）、`contextPressure`（提供方锚定的提示大小、下一次请求预计大小与模型窗口）、`contextBreakdown`（系统提示 / 工具定义 / 对话内容的启发式构成，仅作近似），另附 `HEAD` 指针的会话 id、本窗口开始时间与窗口数。
- 只读、不进入模型上下文；读取失败返回 502 并带原因。

### 2.5 演进原则

复用已有上下文的有名会话（`pinned:<key>`）、后台活动之间的接力与通用后台 Preset，在第一个真实使用方出现时再实现；届时 `pinned:<key>` 复用 `ctx.head` 的换窗与交接逻辑，不另起一套。

---

## 3. KV Cache 友好的上下文分层与独立 `<system-reminder>` 注入协议

为最大化前缀 KV Cache 命中率、降低延迟与成本，并确保 Trajectory 中各类上下文来源正交清晰，进入 `HEAD` 的内容严格按“静态前缀 / 独立上下文事件 / 纯粹用户消息”三层分离：

- **静态前缀（`system/message`，跨轮 100% 稳定）**：
  - 仅包含两层五份正交静态提示文件（系统只读层 `SAFETY.md` → `RUNTIME.md` + 用户人格层 `IDENTITY.md` → `VALUES.md` → `SOUL.md`，见 [persona.md](persona.md)）及已启用工具各自的简短护栏；
  - 关闭 DSH 无关噪声：禁用 `includeHarnessIdentity`、`harness-dev-context`（DSH 源码/Web GUI HMR 开发提示）与 `deliverable-file-references`（未装配的 `present` 工具提示）。
  - **严禁将动态变化的 `MEMORY.md`、活跃 `Goal` 列表或通道状态拼接到 System Prompt 头部**。
- **独立上下文注入事件（`agent/pre-step` 持久化 `user/message`，禁用 `ctx.systemPrompt.context()` 混装）**：
  - 宿主不把业务上下文塞进 `ctx.systemPrompt.context()`（避免与 `working-directory` / `sandbox:policy` / `approval:policy` 混进同一条 `runtime-context` 快照并互相牵连重发）；
  - 所有系统注入统一采用**三轴正交 `<system-reminder>` 协议**（正文内字面 `</system-reminder>` 必须转义；标量结构化真相全放 `attrs` 并空 `body` 自闭合，仅多行正文 / diff 放 `body`，且 `body` 绝不重复 `attrs` 已表达的字段）：
    1. **`from`（来源归属，`<域>/<实体>`）**：严格分为三个互斥顶层域——`channel/<id>`（`channel/desktop`、`channel/pet`、`channel/feishu`、`channel/feed`）、`runtime/<id>`（`runtime/heartbeat`、`runtime/worker`、`runtime/head`、`runtime/schedule`）、`store/<id>`（`store/memory`、`store/matters`、`store/profile`、`store/vault`）；
    2. **语义二分（Event vs State，互斥）**：瞬时事件用 `type="..."`（来源已唯一确定时省略，如 `runtime/heartbeat`）；状态投影用 `mode="baseline|diff|snapshot|once|cleared"`；
    3. **载体分工**：标量字段在 `attrs`、多行正文/diff 在 `body`。
    ```xml
    <!-- channel/* -->
    <system-reminder from="channel/desktop" type="inbound" />
    <system-reminder from="channel/desktop" type="reaction" target="uref-12" emoji="😮" action="added" actor="user" />
    <system-reminder from="channel/pet" type="touch" action="pet" zone="crown" duration_ms="1500" />
    <system-reminder from="channel/feed" mode="diff">...</system-reminder>

    <!-- runtime/* -->
    <system-reminder from="runtime/heartbeat" />
    <system-reminder from="runtime/worker" type="completed" id="wrk_a1b2" status="done">...</system-reminder>
    <system-reminder from="runtime/head" type="handoff" mode="once">...</system-reminder>

    <!-- store/* -->
    <system-reminder from="store/memory" mode="baseline|diff">...</system-reminder>
    <system-reminder from="store/matters" mode="snapshot">...</system-reminder>
    <system-reminder from="store/profile" name="vlln" />
    ```
  - **更新策略按类型正交**（内部 `source.kind` 保持稳定供回放与投影使用）：
    - `store/memory`（`plugins/memory/context`）：会话首次全量注入 `MEMORY.md`（`mode="baseline"`）；后续内容变更时以 `mode="diff"` 增量注入（diff 超过全文 70% 或经 compaction 丢失基线则回退为新 `baseline`）；内容未变零注入。
    - `store/matters`（`plugins/matter/agent`）：活跃顶层事项摘要，仅在变化时注入轻量 `mode="snapshot"`。
    - `store/profile`（`plugins/user-profile/agent`）：纯标量属性（`name="..."`）自闭合注入，变化时更新。
    - `channel/feed`（`plugins/feed/agent`）：异步动态增量，仅在变化时以 `mode="diff"` 注入。
    - `runtime/head`（`plugins/head/agent`）：HEAD 换窗交接摘录，仅在新会话首轮以 `type="handoff" mode="once"` 注入一次。
    - `channel/<id>` `type="inbound"`（`plugins/head/agent`）：每条用户消息的来源通道标记，插在用户原话之前，不改写用户原话；规则见 [Gateway 与通道架构 §3](gateway-and-channels.md#3-入站带标记出站由她决定)。
  - **Skill 与工作区指令边界**：`skill-filesystem` 设置 `includeDefaultRoots: false`，仅扫描随包 `bundledSkillDir` 与 `$WHALE_HOME/skills`（`WHALE_HOME` 默认 `~/.whale`，不扫描本机全局 `~/.agents/skills`），且 `/whale/system-summary` 与模型侧共享同一真实技能清单；`agent-instructions` 保留默认全局 `~/.agents/AGENTS.md` 与工作区 `AGENTS.md`。
- **`user` 消息与 `assistant` 正文保持 100% 纯粹**：
  - `user` role 消息（`source.kind === 'user'`）只包含用户原话（含可选 Markdown `>` 引用块）与附件，**不拼接 `[from: ...]` / `[msg: ...]` 等机器前缀**；
  - 通道非文本轻互动（如 `channel/pet` 摸头/戳）经统一 Channel 抽象进入 `HEAD`，以 `<system-reminder from="channel/pet" type="touch" ... />` 注入，不再伪造用户发言或保留重复 JSON body；
  - `assistant` 输出的自然语言正文原样投递，宿主**不对正文做任何正则规则匹配或标记剥离**，引用回复与轻动作一律走标准结构化工具（`channel_send` / `channel_action`）。

| 唤醒源归属 | 路径 | 注入内容 | 预期行为 |
|---|---|---|---|
| **通道入站（经 `Gateway`）** | `ChannelAdapter → Gateway → AgentBridge → HEAD` | 1. **用户消息（`source.kind = 'user'`）**：纯粹用户原话，前面一条 `<system-reminder from="channel/<id>" type="inbound" />`<br>2. **通道轻互动（`source.kind = 'channel:event'`）**：如 `<system-reminder from="channel/pet" type="touch" ... />` 或 `<system-reminder from="channel/<id>" type="reaction" ... />` | 正常回复，或调用 `no_reply()` 静默收口 |
| **宿主内部事件（不经 `Gateway`）** | `plugins/matter`、`plugins/worker` 或例行活动 → 直接投递 `HEAD` | 1. **定时触发（`from="runtime/schedule"`）**<br>2. **`Worker` 完成回调（`from="runtime/worker" type="completed"`）**<br>3. **心跳（`<system-reminder from="runtime/heartbeat" />`）** | 唤醒 `HEAD`；要告诉用户时，普通文字留在主窗口对话，送到桌宠或飞书由她调用 `channel_send`；无需打扰则调 `no_reply()` |

---

## 4. 静默收口原语（`no_reply`）

| 工具名 | 参数 | 返回结构 | 行为边界 |
|---|---|---|---|
| `no_reply` | **无参数** | `{ ok: true, ended: true }` | 本轮不向用户发送文字回复，静默结束回合（适用于无需打扰的定时/事件唤醒、用户礼貌收尾，或已通过 `channel_action` 完成点赞/动作回应时）；不生成出站文本，前台零动静。用户提问、接受提议或交代任务时禁止调用。 |
