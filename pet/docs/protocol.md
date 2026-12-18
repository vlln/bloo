# Body Surface 协议 · pet ↔ 宿主契约

桌宠（body surface）与宿主之间的唯一接口文档。pet 端消费实现见
`app/src/lib/pet-gateway.ts`（类型）与 `app/src/components/pet/PetSurfaceApp.tsx`（行为）；
宿主端实现见 `host/gateway/index.mjs` 与 `host/gateway/adapters/client-desktop.mjs`。
**改协议先改本文，再改两端**；字段语义冲突时以本文为准。

传输：HTTP POST（pet → 宿主）+ SSE `/gateway/stream`（宿主 → pet）。
所有接口在 gateway base URL 下，pet 通过 `initGatewayDiscovery()` 发现地址。

## 1. 生命周期

```
pet 启动 → POST /gateway/body/register（声明能力）
        → EventSource /gateway/stream?channelId=desktop:pet
        → 收 ready（含 presence 快照）→ 持续收 presence / body_cue / surface_focus
pet 交互 → POST /gateway/body/interaction
宿主动作 → POST /gateway/body/cue（通常由宿主内部触发，pet 只收 SSE）
```

`channelId` 必须传桌面端自己的 id（如 `desktop:pet`）：服务端用它计数在线状态，
缺省 `web` 会让桌面表面在宿主眼里显示离线。

## 2. POST /gateway/body/register

```jsonc
// 请求
{ "surfaceId": "desktop:pet", "capabilities": BodyCapabilities }
```

`BodyCapabilities`：

| 字段 | 类型 | 语义 |
|---|---|---|
| `coreStates` | `string[]` | 支持的核心状态：`idle` / `working` / `waiting_user` / `dnd` |
| `extendedActivities` | `string[]?` | 能表现的扩展活动：`thinking` / `coding` / `browsing` / `sleeping` |
| `supportedMoods` | `string[]?` | 能表现的情绪：`calm` / `smile` / `happy` / `curious` / `shy` / `sad` / `focused` |
| `supportsWhisper` | `boolean?` | 是否支持气泡耳语 |
| `supportedCues` | `array?` | 能演的动作：`{name, category, channel?, description?}`，**cue 解析的候选池** |
| `supportedInteractions` | `string[]?` | 会上报哪些交互 kind |
| `interactionZones` | `string[]?` | 交互区域：`crown` / `leftFin` / `rightFin` / `leftCheek` / `rightCheek` / `body` / `bubble` |

注册会广播 `body_surface` SSE 事件。能力声明影响 cue 解析（见下）：**没声明的 cue
不会被解析到**，即使宿主点名要求。

## 3. Presence（宿主 → pet，SSE `presence`）

```jsonc
{
  "personaName": "鲸鱼娘",
  "coreState": "idle | working | waiting_user | dnd",  // 服务端推导，见下
  "activity": "idle | thinking | coding | browsing | sleeping | …",
  "mood": "calm | smile | happy | curious | shy | sad | focused",
  "intensity": 0.0,               // 情绪强度，可选
  "busy": false,                  // 有正在执行的工作
  "running": false,               // 会话有活跃 turn
  "dnd": false,                   // 免打扰；为 true 时 coreState 恒为 dnd
  "activeTasks": 0,
  "pausedAutonomous": false,
  "pendingApprovals": 0           // >0 且非 busy 时 coreState 推导为 waiting_user
}
```

`coreState` 推导规则（宿主侧，pet 不需要自己算）：`dnd` 优先；否则
`busy||running` → `working`；`pendingApprovals>0` → `waiting_user`；否则 `idle`。
pet 渲染时的语义映射是 pet 内部实现，不在协议内。

推送时机：状态每次变化都推全量（不是 diff）。低频轮询宿主 `/whale/presence`
合并 busy/running，交互（摸头）等事件也会触发 mood 更新。

## 4. Cue（宿主 → pet，SSE `body_cue`）

一次性动作指令，区别于持续状态 presence。按 `channel` 分为
`body` / `head` / `gaze` / `face` / `energy` / `tail` 六条轨道。
**`body` 轨道排队执行，其余轨道可与全身动作并行叠加，同轨道新指令平滑替换旧指令**。播完回落到 `presence` 决定的常驻表现。

```jsonc
{
  "id": "cue-…",
  "cue": "wave",                // 宿主点名的动作
  "resolvedCue": "wave",        // 经能力池解析后的实际动作；null = 没有能演的
  "category": "greet | ack | alert | celebrate | emotion | move | point | gaze | reject | body",
  "fallbackCue": "nod",         // 可选，点名 cue 不可演时的候选
  "whisper": "轻声说…",          // 可选，≤120 字符，气泡文本
  "taskId": "…",                // 可选，关联任务（气泡点击带去对应上下文）
  "durationMs": 2600,           // 缺省由各动作自行决定（未指定时默认 2600）
  "params": {},                 // 动作参数（见下表）与可选 mood
  "at": "ISO8601"
}
```

### 标准桌面桌宠 Cue 清单

| `name` | `category` | `channel` | `params` | 语义 |
|---|---|---|---|---|
| `wave` | `greet` | `body` | — | 挥手打招呼 |
| `hop` | `celebrate` | `body` | — | 原地小跳庆祝 |
| `surprise` | `alert` | `body` | — | 惊讶提醒 |
| `face_toward` | `body` | `body` | `side?: 'left' \| 'right'` | 原地侧身 |
| `listen_prone` | `body` | `body` | — | 从站姿趴下或从睡姿抬脸，撑稳后保持顶层 `durationMs`（默认 2600 ms）。重复调用可续时，口型收完后枕手入睡。其他全身动作可提前接管。 |
| `walk_to` | `move` | `body` | `x`, `y?`, `space?: 'normalized' \| 'screen_px'` | 走到/游到桌面落点 |
| `point_at` | `point` | `body` | `x`, `y`, `space?: 'screen_px'`, `stand_at?: {x, y}`, `look_back_ms?` | 指向屏幕坐标（可选先走位、再回头看用户） |
| `nod` | `ack` | `head` | — | 轻点头回应 |
| `shake_head` | `reject` | `head` | — | 轻轻摇头 |
| `tilt_head` | `emotion` | `head` | `side?: 'left' \| 'right'` | 歪头倾听 |
| `look_at` | `gaze` | `gaze` | `target?: 'cursor'\|'center'\|'left'\|'right'\|'up'\|'down'` 或 `{space:'screen_px', x, y}` | 看向指定方向或屏幕坐标 |
| `expression` | `emotion` | `face` | `preset: 'smile'\|'happy'\|'curious'\|'shy'\|'sad'\|'focused'`, `weight?: 0..1` | 独立表情叠加 |
| `set_energy` | `emotion` | `energy` | `value: 0..1` | 调整动作精力与幅度（默认 0.5） |
| `tail_sway` | `emotion` | `tail` | — | 从当前停留侧摆到另一侧，稍停后返回。单次固定 2.6 秒，可叠加歪头、微笑。减少动态效果时仅在同侧轻动。 |

**解析规则**（宿主侧）：在全部已注册 surface 的 `supportedCues` 里，先精确匹配 `cue`，
否则 `fallbackCue`，否则同类目（`category`）第一个；都没有则 `resolvedCue: null`。
只给 `category` 不给 `cue` 时同样按类目解析。pet 端以 `resolvedCue` 为准，`null` 时只播 whisper 不播动作。

Agent 侧入口是 `channel_action(channel="pet", action="cue", params)`：
顶层 `cue` / `category` / `text`（或 `whisper`）/ `durationMs` 映射到 cue 外壳，
其余字段（如 `mood`、`preset`、`weight`、`value`、`target`、`side`、`x`、`y`、`space`、`stand_at`、`look_back_ms`）透传进 `cue.params`。缺省 `category` 为 `emotion`。

### 等待撑稳再说话

随 `listen_prone` 发送的 `text` 或 `whisper` 在 `started` 时显示。要等她撑稳，再按以下顺序调用：

1. `channel_action(channel="pet", action="cue", params={cue:"listen_prone", durationMs:4000})`，保存返回的 `cue.id`。
2. `channel_action(channel="pet", action="cue_status", params={id:cue.id})` 查询回执。`pending` 表示排队中，`started` 表示动作已开始。首个撑稳画面绘制完成后返回 `ready`。
3. 收到 `ready` 后调用 `channel_send(channel="pet", text="嗯，在听。")`。每次续时都有独立的 ID。已确认的 `ready` 记录曾经撑稳，之后起身也会保留这条回执。

开始前超过 `ttl_ms` 返回 `expired`。撑稳前被打断或跳过姿势返回 `cancelled`。开始后 60 秒仍无最终回执返回 `unconfirmed`，迟到的回执仍可确认。回执通过 `cue_result`（`tier: reflex`，`payload.ext: {id, status}`）上报。

## 5. Interaction（pet → 宿主，POST /gateway/body/interaction）

```jsonc
{
  "kind": "activate | bubble_click | file_drop | utterance | tap | pet | poke | …",
  "tier": "reflex | surface | agent",     // 见下，缺省按 kind 推导
  "surfaceId": "desktop:pet",
  "zone": "crown | leftFin | rightFin | leftCheek | rightCheek | body | bubble",
  "count": 3,                             // poke 连点数等
  "durationMs": 1500,                     // pet 抚摸时长等
  "payload": { "files": [], "text": "", "taskId": "", "ext": {} }
}
```

**tier 语义与宿主行为**：

| tier | 语义 | 宿主处理 |
|---|---|---|
| `reflex` | 纯本地反射（单点反应、眨眼等），已自行表现 | 只记录广播，不进一步处理 |
| `surface` | 窗口系统级行为 | `activate`/`bubble_click` → 广播 `surface_focus`（pet 端据此聚焦主窗口）；`dnd_toggle` → 翻转 presence.dnd |
| `agent` | 要惊动她的 | `utterance` → 作为用户输入进入会话；`file_drop` → 包成「看看这些文件」进入会话；`pet`/`poke` → 注入 `[Event:body_interaction …]` 结构化事件进会话（不是闲聊文本），`pet` 附带 mood=happy |

缺省 tier 推导：`activate`/`bubble_click` → surface；`file_drop`/`utterance`/`pet`/`poke` → agent；其余 → reflex。

## 6. SSE 事件一览（`/gateway/stream`）

| 事件 | 载荷 | pet 用途 |
|---|---|---|
| `ready` | `{presence, outboxSeq}` | 初始状态快照 |
| `presence` | `{presence}` | 持续状态，见 §3 |
| `body_cue` | `{cue}` | 动作指令，见 §4 |
| `body_interaction` | `{interaction}` | 交互广播（含自己上报的，pet 可忽略回声） |
| `body_surface` | `{surface}` | 其他 surface 注册（多 surface 时用） |
| `surface_focus` | `{target, taskId, source}` | 聚焦主窗口请求 |
| `inbound` / `outbound` / `card_action` / `approval_*` | — | pet 不用，主窗口工作面板用 |

断线重连：EventSource 自动重连，`after=<seq>` 续传；pet 端在 `onError` 里
只更新连接指示，不丢本地交互能力（离线时她是摆件但还能动）。

## 7. 非协议部分（pet 自治）

以下宿主不知道也不该知道：3D VRM 网格与骨骼驱动、表情着色器、弹簧惯性物理、
注视跟踪与打瞌睡、触摸手势识别阈值、气泡视觉、快捷输入条、窗口拖拽与像素级点击穿透（Tauri Rust 侧）。
反过来 pet 不该知道：任务系统、人格文件、工具、审批流——她只通过 presence/cue 的抽象感知世界。
