# 上下文协议、通道路由与 Gateway 架构

> 本文件定义单大脑 `HEAD` 换窗模型、三元执行模型（`Background Routines`）、`dsh` 标准上下文注入、`ChannelAdapter` 与 `Gateway` 解耦边界、单出口路由真值表与静默协议。
> 术语口径见 [术语表](../GLOSSARY.md)；全局工具总览见 [工具底座与能力边界规格](tools-spec.md)。

---

## 1. 单一主大脑与三元执行模型

- **用户层零 Session 概念**：前台不暴露“多会话列表”“新建对话”或“旁聊”概念；用户在桌面主窗口（`desktop`）、桌宠（`pet`）或飞书私聊（`feishu`）开口，面对的始终是同一个 `HyperAgent`。
- **通道命名统一（无类型前缀）**：通道 ID 直接采用清晰的语义名 `desktop`、`pet`、`feishu`；通道类型（`kind: 'local' | 'im'`）与能力作为结构化元数据挂在 `ChannelAdapter` 上，不塞进 ID 字符串。
- **外部多人 / 群聊边界**：仅当未来接入多人或群聊场景时，按群隔离独立会话，避免公共对话污染主人私有主大脑；跨会话对 `Worker` 保持只读可见，不跨归属（`owner`）执行操作。

### 1.1 连续性来源与 `HEAD` 懒换窗模型（与原生 Compaction 分工）

常驻个人 Agent 的连续性来自 **`Persona（身份）+ Memory（记忆）+ Goal（进行中的事）`**，而不是一条无限膨胀的巨型 Session：

- **对外 Sessionless，对内 `ctx.head` 服务（`HEAD -> current_session_id`）**：宿主通过极薄的 Cordis 服务 `ctx.head` 维护 `<DSH_HOME>/head.json`（记录 `currentSessionId`、`lastActiveAt` 与 `chain` 历史链）。换窗切换时锁内 `await ctx.parallel('head/rotated', { prevSessionId, nextSessionId })`，各独立插件无需硬编码依赖 `HEAD`：
  - `plugins/worker` 完成后仅发射 `ctx.emit('worker/completed', ...)`，由编排层订阅并经 `dsh` 标准 context 注入此刻最新的 `HEAD`；
  - `plugins/goal` 监听 `head/rotated`，自动将名下活跃定时的 `dsh-schedule` `target.sessionId` 批量重绑到新 `HEAD`。
- **同工作时段 vs 跨时段分工（零自建 Handoff 插件）**：
  - **同一工作时段内（连续对话撞容量）**：直接复用 **`dsh` 原生 compaction**（不换 Session，`dsh-tool-jobs` 后台 bash 零中断，零自建跨 Session Handoff 插件）；在 compaction 触发前同步通知 `plugins/memory` 异步快整理当前可见上下文。
  - **长闲置 / 隔夜（懒触发换窗，Lazy Rotation）**：不设后台空转定时器；当下一条消息/事件准备进入 `HEAD` 时，若 `now - lastActiveAt > 闲置阈值`（如 6 小时）且当前 session 在 `ctx.jobs` 中无存活后台进程，瞬间执行**懒换窗**：
    1. 创建干净的新底层 `dsh` session，注入 **`Persona` + `MEMORY.md`（L1 Hot Cache 全量）+ 活跃 `Goal` 摘要 + `prev_session_id` 引用**（无需携带旧对话过程）；
    2. 原子切换 `HEAD -> new_session_id`，锁内完成 `head/rotated` 重绑；
    3. 异步触发 `plugins/memory` 快整理旧 session 的可见上下文（不阻塞新消息进入）。
  - **跨 Session 追溯与历史投影（单一数据源，无 `timeline.jsonl`）**：
    - 用户在新 `HEAD` 中追问旧 session 细节时，模型直接调用原生 `dsh-tool-session-query`（内置 SQLite 全文索引，支持跨 session 或按 `prev_session_id` 精准检索原话）；
    - 桌面主窗口拉取连续历史时，沿 `head.json` 的 `chain` 倒序读取最近 `dsh` session 并投影纯粹 `user` 消息与最终回复。

### 1.2 三元执行模型与后台单心流底座（`Background Routines`）

为避免模型在同一上下文内频繁切换思维模式（对话/执行 vs 记忆整理 vs 元反思）导致注意力互相污染，运行时将所有 Session 明确分为三类单心流执行体：

| 类别 | 触发方 | 运行形态 | 前台可见性 | 典型职责 |
|---|---|---|---|---|
| **主大脑（`HyperAgent`）** | 用户发言 / 通道互动 / 归属 `Goal` 的 `schedule` | 当前唯一活跃 `HEAD` 工作窗（有 Persona） | 可见（对话流） | 交互沟通、目标推进、委派决策 |
| **委派执行（`Worker`）** | `HyperAgent` 调 `worker_spawn` | 独立子会话（`dsh-subagent` / `codex` / `claude`） | 可见（标题栏“后台在做”+ 完成回传 `HEAD`） | 编码、深度调研等具体任务 |
| **后台单心流作业（`Background Routine`）** | 内部事件（Cordis `ctx.on`）或定时（`dsh-schedule`） | 独立、一次性、无 Persona、极窄工具白名单的无头 `dsh` Session | **完全静默**（不进聊天流、不亮“后台在做”、对模型零工具暴露） | 记忆整理（`memory:consolidate`）、未来元思维复盘（`meta:reflect`）等 |

宿主提供极薄的内部服务 `ctx.routines` 统一承载所有 `Background Routine`：
- **声明式注册**：插件仅声明 `key`（唯一标识）、`triggers`（事件或定时）、`preset`（无 Persona + 窄工具白名单）与 `deliver`（默认 `silent`，必要时才以内部事件通知 `HEAD`）。
- **四项公共底座能力**：① 按 `key` 自动单飞互斥锁；② 低优先级并发上限与失败退避；③ 静默隔离标记与优雅退出清理；④ 统一运行台账（触发源、耗时、token、状态）。
- **演进原则**：v1 仅挂载 `memory:consolidate` 跑通闭环；后续元思维/自我迭代等认知任务作为独立插件即插即用，不改动底座与主大脑。

---

## 2. 纯粹 `user` 消息与 `dsh` 标准上下文注入

- **`user` 消息保持 100% 纯粹**：进入 `HEAD` 的 `user` role 消息只包含用户原话文本与附件，**不拼接 `[from: ...]` 等机器前缀**，使 `dsh` session 原文天然就是干净的用户聊天记录。
- **元信息与事件统一走 `dsh` 标准 context 注入机制**：本轮来源通道、时间、引用上下文（如飞书引用回复 `replyTo`）、通道轻互动事件与宿主内部唤醒事件，全部通过 `dsh` 标准上下文注入点传入模型，绝不污染用户发言记录。

### 2.1 两类唤醒源的清晰边界

| 来源归属 | 路径 | 形态与示例 | 预期行为 |
|---|---|---|---|
| **通道入站（经 `Gateway`）** | `ChannelAdapter → Gateway → AgentBridge → HEAD` | 1. **用户消息（`user`）**：纯粹用户原话 + 标准 context 注入（`channel: feishu`、时间、可选 `replyTo` 引用原文与附件）<br>2. **通道轻互动（`channel_event`）**：如 `pet` 摸头/戳（`body_interaction`）、`feishu` 点赞/表情回应（`reaction`），仅走标准 context 注入 | 正常回复，或调用 `no_reply()` 静默收口 |
| **宿主内部事件（不经 `Gateway`）** | `plugins/goal` 或 `plugins/worker` → 直接投递 `HEAD` | 1. **定时触发（`schedule`）**：归属 `Goal` 的定时到点<br>2. **`Worker` 完成回调（`worker_done`）**：带时间戳的结果摘要 | 经标准 context 注入唤醒 `HEAD`；仅当产出需告知用户的回复时，再经 `Gateway` 择一出口投递；无需打扰则调 `no_reply()` |

---

## 3. `Gateway` 解耦架构与 `ChannelAdapter` 接口

### 3.1 运行形态与代码解耦（为未来独立 Relay Server 留口）

- **单机默认部署（2 进程）**：Tauri 桌面壳进程（`desktop` + `pet`）+ `dsh` 宿主进程（内置挂载 `plugins/gateway`、飞书 Adapter 及各领域插件，零额外 IPC 进程）。
- **代码层严格解耦**：`Gateway` 模块只通过极薄的 **`AgentBridge`** 接口与 `HyperAgent` 交互（`sendInbound`、`onOutbound`、`resolveApproval`、`listHistory`），**不直接 import `plugins/goal`、`plugins/memory`、`plugins/worker` 或 `dsh` 内部状态**。未来如需将 `Gateway` 独立部署为远端 Relay Server，仅需将 `AgentBridge` 从进程内直连替换为 WebSocket/HTTP 传输实现即可。

### 3.2 `ChannelAdapter` 标准接口

内置表面（`desktop`、`pet`）与外部通道插件（`feishu` 及未来的 Telegram 等）统一实现同一接口向 `Gateway` 注册：

```ts
interface ChannelAdapter {
  readonly id: string                    // "desktop" | "pet" | "feishu"
  readonly kind: 'local' | 'im'
  readonly capabilities?: string[]       // 如 ['react', 'reply_to', 'attachments'] | ['cue']

  // 1. 状态与聚焦态（供主动路由择一 & channel_list）
  getState(): {
    status: 'online' | 'idle' | 'offline'
    focused?: boolean
    lastActiveAt?: string
  }

  // 2. 生命周期：收到通道消息/轻互动时上报 Gateway
  start(ctx: {
    emitInbound: (msg: ChannelInbound) => Promise<void>
    resolveApproval: (approvalId: string, decision: ApprovalDecision) => void
  }): Promise<void>
  stop(): Promise<void>

  // 3. 投递出站消息（仅当 targetChannel === this.id 时由 Gateway 调用；支持可选 replyTo / attachments）
  deliver(msg: OutboundMessage): Promise<{ messageId?: string }>

  // 4. 可选：执行通道轻交互动作（如飞书点赞 react、桌宠表情动作 cue）
  performAction?(action: string, params: Record<string, unknown>): Promise<{ ok: boolean; reason?: string }>

  // 5. 可选：透传 dsh ctx.approval 审批卡片（桌面弹确认 / 飞书发交互卡片）
  presentApproval?(req: ApprovalRequest): Promise<void>
}
```

### 3.3 审批边界（透传 `dsh` `ctx.approval`）

- 审批机制复用 `dsh` 原生 `dsh-user-approval`（`ctx.approval`），用于拦截高危本机操作（如 `bash` 破坏性命令）或未来对外不可逆动作（如给第三方/群聊发消息）。
- **主人私聊免审批**：发往主人自己绑定的通道（`desktop` / `pet` / 本人 `feishu` 私聊）默认直接放行。
- **审批出口跟随活跃通道**：`Gateway` 注册为 `ctx.approval` answerer，将审批卡片透传到当前活跃且实现了 `presentApproval` 的通道，任一端确认即生效。

---

## 4. 单出口路由真值表与 SSE 过滤（零复读铁律）

Gateway 对每一条出站回复计算**唯一**的 `targetChannel`：

| 触发场景 | `sourceChannel` | 计算出的唯一 `targetChannel` | 其余表面的处理 |
|---|---|---|---|
| 用户在主窗口发言 | `desktop` | `desktop` | `pet` **不弹气泡**；`feishu` 不推送 |
| 用户在桌宠快捷输入 / 摸头回应 | `pet` | `pet` | `desktop` 静默同步历史（不抢焦点）；`feishu` 不推送 |
| 用户在飞书私聊发言 / 点赞回应 | `feishu` | `feishu` | `desktop` 静默同步历史；`pet` **不弹气泡** |
| 定时 / `Worker` 主动提醒（无来源） | `null` | 按当前活跃态择一：<br>1. `desktop` 在线且聚焦 → `desktop`<br>2. 否则 `pet` 在线 → `pet`<br>3. 否则 `feishu` 在线 → `feishu` | 仅选中的唯一出口提醒；`desktop` 静默同步历史 |
| 主助手显式调用 `channel_send` | 任意 | 工具指定的 `channel_id` | 仅发往指定通道 |

### 本地 HTTP / SSE 协议（面向 `desktop` 与 `pet`）

- `GET /gateway/stream?channel=desktop|pet`：SSE 实时流，服务端按 `channel` 过滤——`pet` 仅接收 `targetChannel === 'pet'` 的出站气泡与 `body_cue`，彻底根治复读；`desktop` 接收全部对话记录保持时间线完整，但仅在 `targetChannel === 'desktop'` 时触发前台提醒。
- `POST /gateway/inbound`：提交用户消息（含可选引用/附件）或 `channel_event`。
- `GET /gateway/history?limit=50&before=<id>`：沿 `HEAD -> prev_session_id` 从 `dsh` session 投影连续聊天历史。
- `POST /gateway/presence`：上报 `desktop` / `pet` 在线与聚焦态（`focused`）。
- `POST /gateway/approval/:id`：提交审批决定。
- `GET /gateway/status`：返回通道在线态与运行中 `Worker` 列表（标题栏“后台在做”唯一真相源）。

---

## 5. `channel_*` 与 `no_reply` 工具精确规格

### 5.1 `channel`（显式跨通道发送与轻交互动作，3 动作）

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `channel_list` | 无参数 | `{ channels: Array<{ id: string, kind: 'local'\|'im', status: 'online'\|'idle'\|'offline', focused?: boolean, capabilities?: string[] }> }` | 列出已接入通道（如 `desktop`、`pet`、`feishu`）、当前在线/活跃态与支持的轻动作能力。 |
| `channel_send` | `channel_id`: `string`（必填，如 `'feishu'`）<br>`text`: `string`（必填）<br>`reply_to`: `string`（可选，引用回复的消息 ID）<br>`attachments`: `string[]`（可选，本地文件路径列表） | `{ delivered: boolean, channel_id: string, message_id?: string }` | **仅用于显式跨通道发送**（如在桌面被要求发一份到飞书）；普通回复直接输出文字，绝不调用此工具。发往主人私聊默认放行，发往第三方/群聊走 `ctx.approval`。 |
| `channel_action` | `channel_id`: `string`（必填）<br>`action`: `string`（必填，如 `'react'` / `'cue'`）<br>`params`: `object`（可选，如 `{ message_id, emoji }` 或 `{ mood }`） | `{ ok: boolean, reason?: string }` | 执行目标通道声明支持的轻交互动作（如飞书贴表情点赞、桌宠表情动作）；仅点赞不说话时可紧接调用 `no_reply()`；不支持的通道优雅降级返回 `unsupported`。 |

### 5.2 `silence`（静默收口原语，1 动作）

| 工具名 | 参数 | 返回结构 | 行为边界 |
|---|---|---|---|
| `no_reply` | **无参数** | `{ ok: true, ended: true }` | 本轮不向用户发送文字回复，静默结束回合（适用于无需打扰的定时/事件唤醒、用户礼貌收尾，或已通过 `channel_action` 完成点赞/动作回应时）；Gateway 不生成出站文本，前台零动静。用户提问、接受提议或交代任务时禁止调用。 |

---

## 6. 端到端交互时序

```mermaid
sequenceDiagram
    participant U as 用户
    participant GW as Gateway (via AgentBridge)
    participant HA as HyperAgent (HEAD)
    participant PET as 桌宠 (pet)
    participant DESK as 主窗口 (desktop)
    participant IM as 飞书 (feishu)

    Note over U,IM: 场景 A：主窗口被动回复（零复读）
    U->>DESK: 发送消息
    DESK->>GW: POST /gateway/inbound (channel=desktop)
    GW->>HA: 纯粹 user 消息 + dsh context(channel=desktop)
    HA-->>GW: 返回普通文字回复
    GW-->>DESK: SSE outbound (target=desktop)
    Note right of PET: target != pet，桌宠静默不弹气泡

    Note over U,IM: 场景 B：宿主内部定时触发（不经 Gateway 入站）-> 无新变化 -> 静默
    Note over HA: plugins/goal 直接经 dsh context 注入 schedule 事件到 HEAD
    HA->>HA: 检查目标，无实质变化
    HA-->>HA: 调用 no_reply()
    Note over DESK,IM: Gateway 与前台零动静

    Note over U,IM: 场景 C：宿主内部定时触发 -> 有重要提醒 -> 经 Gateway 选唯一出口
    HA-->>GW: 产出提醒文字 (sourceChannel=null)
    alt 主窗口未聚焦且桌宠在线
        GW-->>PET: SSE outbound (target=pet) 弹气泡
        GW-->>DESK: 静默同步历史
    else 用户不在电脑前
        GW-->>IM: 推送飞书私聊消息
        GW-->>DESK: 静默同步历史
    end
```
