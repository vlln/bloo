# Gateway 与通道架构（`Gateway` & `Channel`）

> 本文件定义外部通道抽象（`ChannelAdapter`）、`Gateway` 解耦边界（`AgentBridge`）、单出口路由真值表、本地 HTTP/SSE 协议、`ctx.approval` 审批透传与 `channel_*`（3 动作）工具规格。
> 主大脑内部运行时见 [HyperAgent 内部运行时架构](hyperagent-runtime.md)；全局工具索引见 [tools-spec.md](tools-spec.md)。

---

## 1. 通道定位与命名原则

- **`Channel` 只是传输面（I/O Transport Surface）**：桌面主窗口（`desktop`）、桌宠（`pet`）与飞书私聊（`feishu`）不是多个机器人，而是同一个 `HyperAgent` 的输入/输出表面。
- **统一语义命名（无类型前缀）**：通道 ID 直接使用 `desktop`、`pet`、`feishu`（以及未来的 `mobile` 等）；通道类型（`kind: 'local' | 'im'`）与能力作为结构化元数据挂在 `ChannelAdapter` 上，不塞进 ID 字符串。

---

## 2. `Gateway` 解耦架构与 `ChannelAdapter` 接口

### 2.1 运行形态与代码解耦（支持未来独立 Relay Server）

- **单机默认部署（2 进程）**：Tauri 桌面壳进程（`desktop` + `pet`）+ `dsh` 宿主进程（内置挂载 `plugins/gateway`、飞书 Adapter 及各领域插件，零额外 IPC 进程）。
- **代码层严格解耦**：`Gateway` 模块只通过极薄的 **`AgentBridge`** 接口与 `HyperAgent` 交互（`sendInbound`、`onOutbound`、`resolveApproval`、`listHistory`），**不直接 import `plugins/goal`、`plugins/memory`、`plugins/worker` 或 `dsh` 内部状态**。未来如需将 `Gateway` 独立部署为远端 Relay Server（或主大脑迁至独立计算机），仅需将 `AgentBridge` 从进程内直连替换为 WebSocket/HTTP 传输实现即可。

### 2.2 `ChannelAdapter` 标准插件接口

内置表面（`desktop`、`pet`）与外部通道插件（`feishu` 及未来的 Telegram / `mobile` 等）统一实现同一接口向 `Gateway` 注册：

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

### 2.3 审批边界（透传 `dsh` `ctx.approval`）

- 审批机制复用 `dsh` 原生 `dsh-user-approval`（`ctx.approval`），用于拦截越出沙箱的本机高危操作或未来对外不可逆动作（如给第三方/群聊发消息）。
- **主人私聊免审批**：发往主人自己绑定的通道（`desktop` / `pet` / 本人 `feishu` 私聊）默认直接放行。
- **审批出口跟随活跃通道**：`Gateway` 注册为 `ctx.approval` answerer，将审批卡片透传到当前活跃且实现了 `presentApproval` 的通道，任一端确认即生效。

---

## 3. 单出口路由真值表与本地 HTTP/SSE 协议

Gateway 对每一条出站回复计算**唯一**的 `targetChannel`（彻底根治多表面同步复读）：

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
- `GET /gateway/history?limit=50&before=<id>`：经 `AgentBridge` 沿 `HEAD` 链从 `dsh` session 投影连续聊天历史。
- `POST /gateway/presence`：上报 `desktop` / `pet` 在线与聚焦态（`focused`）。
- `POST /gateway/approval/:id`：提交审批决定。
- `GET /gateway/status`：返回通道在线态与运行中 `Worker` 列表（标题栏“后台在做”唯一真相源）。

---

## 4. `channel_*` 工具精确规格（3 动作）

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `channel_list` | 无参数 | `{ channels: Array<{ id: string, kind: 'local'\|'im', status: 'online'\|'idle'\|'offline', focused?: boolean, capabilities?: string[] }> }` | 列出已接入通道（如 `desktop`、`pet`、`feishu`）、当前在线/活跃态与支持的轻动作能力。 |
| `channel_send` | `text`: `string`（必填）<br>`channel`: `string`（可选，如 `'desktop'` / `'feishu'`；省略时默认当前活跃来源通道）<br>`quote`: `string`（可选，被引用消息的原文片段；宿主按最近优先倒序内容寻址，同时覆盖 `user` 与 `assistant` 消息，失配时返回错误供自愈）<br>`quote_role`: `'user' \| 'assistant'`（可选，配合 `quote` 消歧）<br>`attachments`: `string[]`（可选，本地文件路径列表） | `{ delivered: boolean, channel_id: string, message_id?: string, error?: string }` | 用于显式引用某条历史消息回复或跨通道发送（如在桌面被要求发一份到飞书）；普通回复直接输出文字即可，调用本工具完成回复后若无需补充文字紧接 `no_reply()`。发往主人私聊默认放行，发往第三方/群聊走 `ctx.approval`。 |
| `channel_action` | `channel`: `string`（必填）<br>`action`: `string`（必填，如 `'react'` / `'cue'`）<br>`params`: `object`（可选，如 `{ quote, quote_role?, emoji }` 或 `{ mood }`；`quote` 走与 `channel_send` 一致的倒序原文内容寻址，失配返回错误） | `{ ok: boolean, reason?: string }` | 执行目标通道声明支持的轻交互动作（如飞书贴表情点赞、桌宠表情动作）；仅点赞不说话时紧接调用 `no_reply()`；不支持的通道返回 `unsupported`。 |

---

## 5. 端到端交互时序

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
