# 上下文协议与通道路由

> 本文件定义单大脑多通道路由、双层上下文注入格式、单出口路由真值表、SSE 过滤契约与静默协议。
> 术语口径见 [术语表](../GLOSSARY.md)；工具契约见 [工具底座与能力边界规格](tools-spec.md)。

---

## 1. 单一主大脑与极简通道路由（Jarvis 原则）

- **用户层零 Session 概念**：前台不暴露“多会话列表”“新建对话”或“旁聊”概念；用户在主窗口（`Workspace`）、桌宠（`Pet`）或外部私聊通道（如飞书私聊）开口，面对的始终是同一个 `HyperAgent`。
- **主人私聊共享单一主大脑**：所有主人私聊入口汇聚到同一个主上下文，不为每个通道造独立发送工具。
- **外部多人 / 群聊边界**：仅当未来接入多人或群聊场景时，按群隔离独立会话，避免公共对话污染私人主上下文；跨会话对 `Worker` 保持只读可见，不跨归属（`owner`）执行操作。

### 1.1 连续性来源与 `HEAD` 指针换窗模型（替代黑盒 Compaction）

常驻个人 Agent 的连续性来自 **`Persona（身份）+ Memory（记忆）+ Goal（进行中的事）`**，而不是一条靠黑盒 compaction 强行续命到无限长的 Session：

- **对外 Sessionless，对内 `HEAD -> current_session_id`**：宿主维护一个持久化的 `HEAD` 指针指向当前唯一活跃的底层 `dsh` session。用户发言、Gateway、`dsh-schedule` 定时触发、`Worker` 完成回调一律只向逻辑入口 **`HEAD`** 投递，不感知具体底层 `session_id`。
- **可随时切换的短期工作窗（ephemeral）**：当当前 `HEAD` 指向的工作窗达到长度阈值、长时间闲置（如隔夜）或需要切入干净工作上下文时，宿主执行**静默换窗**：
  1. 触发 `ctx.memory.flush()`（投递至 `memory:consolidate` 单飞作业），将旧工作窗内值得长期保留的信息精炼写入 `MEMORY.md` / `notes/` / `topics/`（未完事项本来已在 `Goal` 中）；
  2. 创建干净的新底层 `dsh` session，自动注入 **`Persona` + `MEMORY.md`（L1 Hot Cache 全量）+ 活跃 `Goal` 摘要 + 最近 N 轮原始对话**（保持当下聊天的语感连贯）；
  3. 原子切换 **`HEAD -> new_session_id`**，确保切换期间所有新入站与后台回调均精准落入新大脑；
  4. 旧工作窗的原始记录作为 L3 Transcript 留存，必要时通过 `dsh-tool-session-query` 检索，避免黑盒摘要反复压缩失真。

### 1.2 三元执行模型与后台单心流底座（`Background Routines`）

为避免模型在同一上下文内频繁切换思维模式（对话/执行 vs 记忆整理 vs 元反思）导致注意力互相污染，运行时将所有 Session 明确分为三类单心流执行体：

| 类别 | 触发方 | 运行形态 | 前台可见性 | 典型职责 |
|---|---|---|---|---|
| **主大脑（`HyperAgent`）** | 用户发言 / 归属 `Goal` 的 `schedule` | 当前唯一活跃工作窗（有 Persona） | 可见（对话流） | 交互沟通、目标推进、委派决策 |
| **委派执行（`Worker`）** | `HyperAgent` 调 `worker_spawn` | 独立子会话（`dsh-subagent` / `codex` / `claude`） | 可见（标题栏“后台在做”+ 完成回传主大脑） | 编码、深度调研等具体任务 |
| **后台单心流作业（`Background Routine`）** | 内部事件（Cordis `ctx.on`）或定时（`dsh-schedule`） | 独立、一次性、无 Persona、极窄工具白名单的无头 `dsh` Session | **完全静默**（不进聊天流、不亮“后台在做”、对模型零工具暴露） | 记忆整理（`memory:consolidate`）、未来元思维复盘（`meta:reflect`）等 |

宿主提供极薄的内部服务 `ctx.routines` 统一承载所有 `Background Routine`：
- **声明式注册**：插件仅声明 `key`（唯一标识）、`triggers`（事件或定时）、`preset`（无 Persona + 窄工具白名单）与 `deliver`（默认 `silent`，必要时才以 `event` 层轻声通知主大脑）。
- **四项公共底座能力**：① 按 `key` 自动单飞互斥锁（防止同一作业并发写脏）；② 低优先级并发上限与失败退避（不抢主对话额度）；③ 静默隔离标记与优雅退出清理；④ 统一运行台账（触发源、耗时、token、状态）。
- **演进原则**：v1 仅挂载 `memory:consolidate` 跑通闭环；后续元思维/自我迭代等认知任务作为独立插件即插即用，不改动底座与主大脑。

---

## 2. 上下文双层注入协议

进入模型的上下文严格区分为 `user` 层与 `event` 层，防止内部事件污染用户聊天记录：

### 2.1 入站用户消息（`user` 层，进入聊天记录）

```json
{
  "id": "env_01...",
  "layer": "user",
  "sourceChannel": "web | desktop:pet | im:feishu",
  "text": "帮我记一下明天上午十点开会",
  "replyTo": { "envelopeId": "env_00...", "excerpt": "可选引用摘要" },
  "receivedAt": "2026-11-26T06:00:00Z"
}
```

### 2.2 后台事件唤醒（`event` 层，仅注入模型上下文，永不进聊天记录）

所有非用户自然发言统一走 `developer / event` 层注入，不写入聊天 `timeline`，也不通过 SSE `inbound` 推给前台：

| 事件源 | 注入结构示例 | 预期行为 |
|---|---|---|
| **定时触发（`schedule`）** | `[Event:schedule id=cron_morning] 定时任务「每日早报」已触发。指令：...` | 执行检查；有值得通知的新内容才回复，否则调 `nothing_to_do()` |
| **`Worker` 完成回调** | `[Event:worker_done id=wrk_01 owner=chat:desktop status=done] 摘要：...` | 审阅结果；必要时向用户汇报，否则调 `nothing_to_do()` |
| **桌宠身体互动** | `[Event:body_interaction surface=desktop:pet kind=pet\|poke zone=head]` | 可轻声回应或调用 `nothing_to_do()`，绝不在聊天流露出原始事件文本 |

---

## 3. 单出口路由真值表（零复读铁律）

Gateway 对每一条出站回复计算**唯一**的 `targetChannel`，不再向所有在线表面广播弹窗：

| 触发场景 | `sourceChannel` | 计算出的唯一 `targetChannel` | 其余表面的处理 |
|---|---|---|---|
| 用户在主窗口发言 | `web` | `web` | `desktop:pet` **不弹气泡**；飞书不推送 |
| 用户在桌宠快捷输入 / 摸头回应 | `desktop:pet` | `desktop:pet` | 主窗口静默追加到历史记录（不抢焦点）；飞书不推送 |
| 用户在飞书私聊发言 | `im:feishu` | `im:feishu` | 主窗口静默留档历史；`desktop:pet` **不弹气泡** |
| 定时 / 后台主动提醒（无来源） | `null` | 按当前活跃态择一：<br>1. 主窗口在线且聚焦 → `web`<br>2. 否则桌宠在线 → `desktop:pet`<br>3. 否则外部通道在线 → `im:feishu` | 仅选中的唯一出口提醒；主窗口历史同步留档 |
| 主助手显式调用 `channel_send` | 任意 | 工具指定的 `channel_id` | 仅发往指定通道 |

### SSE 实时推送过滤契约

- 每个前端连接 `/gateway/stream?channelId=<id>` 时显式声明自己的表面身份（主窗口 `web`，桌宠 `desktop:pet`）。
- 服务端推送 `outbound` 事件时携带 `targetChannel` 字段：
  - **`desktop:pet` 客户端**：仅当 `record.targetChannel === 'desktop:pet'` 时弹出气泡，彻底根治与主窗口同步复读。
  - **`web` 主窗口客户端**：始终接收对话记录以保持时间线完整，但仅在 `targetChannel === 'web'` 时触发前台提醒音或焦点提示。

---

## 4. 静默协议（防打扰收口）

- **`nothing_to_do()`**（零参数）：`event` 层唤醒后判断无需打扰用户时调用；Gateway 不生成任何出站记录，前台零动静。
- **`skip_reply()`**（零参数）：`user` 层消息仅为礼貌收尾（如“好的”“谢谢”“晚安”）时调用；不生成出站回复。

---

## 5. 端到端交互时序

```mermaid
sequenceDiagram
    participant U as 用户
    participant GW as Gateway
    participant HA as HyperAgent (单一主大脑)
    participant PET as 桌宠 (desktop:pet)
    participant WEB as 主窗口 (web)
    participant IM as 飞书 (im:feishu)

    Note over U,IM: 场景 A：主窗口被动回复（零复读）
    U->>WEB: 发送消息
    WEB->>GW: POST /gateway/inbound (source=web)
    GW->>HA: 注入 user 层消息
    HA-->>GW: 返回普通文字回复
    GW-->>WEB: SSE outbound (target=web)
    Note right of PET: target != desktop:pet，桌宠静默不弹气泡

    Note over U,IM: 场景 B：定时触发 -> 无新变化 -> 静默
    GW->>HA: 注入 event 层 [Event:schedule]（不进聊天历史）
    HA->>HA: 检查目标，无实质变化
    HA-->>GW: 调用 nothing_to_do()
    Note over WEB,IM: 前台与外部通道零动静

    Note over U,IM: 场景 C：定时触发 -> 有重要提醒 -> 选唯一活跃出口
    GW->>HA: 注入 event 层 [Event:schedule]
    HA-->>GW: 返回提醒文字
    alt 桌面主窗口未聚焦且桌宠在线
        GW-->>PET: SSE outbound (target=desktop:pet) 弹气泡
        GW-->>WEB: 静默写入历史
    else 用户不在电脑前
        GW-->>IM: 推送飞书私聊消息
        GW-->>WEB: 静默写入历史
    end
```
