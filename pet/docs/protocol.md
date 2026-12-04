# Body Surface 协议 · pet ↔ 宿主契约

桌宠（body surface）与宿主之间的唯一接口文档。pet 端消费实现见
`app/src/lib/pet-gateway.ts`（类型）与 `app/src/components/pet/PetSurfaceApp.tsx`（行为）；
宿主端实现见 `host/gateway/index.mjs`。**改协议先改本文，再改两端**；
字段语义冲突时以本文为准。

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
| `coreStates` | `string[]` | 支持的核心状态：`idle`/`working`/`waiting_user`/`dnd` |
| `extendedActivities` | `string[]?` | 能表现的扩展活动（`thinking`/`coding`/`browsing`/`sleeping`…） |
| `supportedMoods` | `string[]?` | 能表现的情绪（`calm`/`happy`/`concerned`/`tired`…） |
| `supportsWhisper` | `boolean?` | 是否支持气泡耳语 |
| `supportedCues` | `array?` | 能演的动作：`{name, category, channel?, description?}`，**cue 解析的候选池** |
| `supportedInteractions` | `string[]?` | 会上报哪些交互 kind |
| `interactionZones` | `string[]?` | 交互区域（`head`/`body`/`bubble`…） |

注册会广播 `body_surface` SSE 事件。能力声明影响 cue 解析（见下）：**没声明的 cue
不会被解析到**，即使宿主点名要求。

## 3. Presence（宿主 → pet，SSE `presence`）

```jsonc
{
  "personaName": "鲸鱼娘",
  "coreState": "idle | working | waiting_user | dnd",  // 服务端推导，见下
  "activity": "idle | thinking | coding | browsing | sleeping | …",
  "mood": "calm | happy | concerned | tired | …",
  "intensity": 0.0,               // 情绪强度，可选
  "busy": false,                  // 有正在执行的工作
  "running": false,               // 会话有活跃 turn
  "dnd": false,                   // 免打扰；为 true 时 coreState 恒为 dnd
  "activeTasks": 0,
  "motionSlot": "idle",           // 动作槽位提示，pet 可据此选基础动作
  "pausedAutonomous": false,
  "pendingApprovals": 0           // >0 且非 busy 时 coreState 推导为 waiting_user
}
```

`coreState` 推导规则（宿主侧，pet 不需要自己算）：`dnd` 优先；否则
`busy||running` → `working`；`pendingApprovals>0` → `waiting_user`；否则 `idle`。
pet 渲染时的语义映射（基础动作选择）是 pet 内部实现，不在协议内。

推送时机：状态每次变化都推全量（不是 diff）。低频轮询宿主 `/whale/presence`
合并 busy/running，交互（摸头）等事件也会触发 mood 更新。

## 4. Cue（宿主 → pet，SSE `body_cue`）

一次性动作指令，区别于持续状态 presence。**pet 播完即回 presence 决定的基础动作**。

```jsonc
{
  "id": "cue-…",
  "cue": "alert",               // 宿主点名的动作
  "resolvedCue": "alert",       // 经能力池解析后的实际动作；null = 没有能演的
  "category": "greet | ack | alert | celebrate | emotion",
  "fallbackCue": "wave",        // 可选，点名 cue 不可演时的候选
  "whisper": "轻声说…",          // 可选，≤120 字符，气泡文本
  "taskId": "…",                // 可选，关联任务（气泡点击带去对应上下文）
  "priority": "low | normal | high",
  "durationMs": 2600,           // 缺省 2600
  "params": { "mood": "happy" }, // 可选；mood 是本次 cue 想表达的情绪（取值同 supportedMoods），其余键协议不定义
  "at": "ISO8601"
}
```

**解析规则**（宿主侧）：在全部已注册 surface 的 `supportedCues` 里，先精确匹配 `cue`，
否则 `fallbackCue`，否则同类目（`category`）第一个；都没有则 `resolvedCue: null`。
只给 `category` 不给 `cue` 时同样按类目解析。pet 端应以 `resolvedCue` 为准，`null` 时只播 whisper 不播动作。
cue 期间 pet 的表情取 cue 自带的表现，其次 `params.mood`，再次 presence 的 mood。

Agent 侧入口是 `channel_action(channel="pet", action="cue", params)`，`params` 为
`{ cue?, category?, mood?, text?, durationMs?, priority? }`：`text` 进 whisper，`mood` 进 `params.mood`，
缺省 `category` 为 `emotion`。

`priority` 目前协议不强制行为，pet 端实现是「高优先级打断当前 cue，否则排队/忽略」
一类的本地策略（现行实现：新 cue 直接替换，重置计时器）。

## 5. Interaction（pet → 宿主，POST /gateway/body/interaction）

```jsonc
{
  "kind": "activate | bubble_click | file_drop | utterance | tap | pet | poke | …",
  "tier": "reflex | surface | agent",     // 见下，缺省按 kind 推导
  "surfaceId": "desktop:pet",
  "zone": "head | body | bubble",
  "count": 3,                             // poke 连点数等
  "durationMs": 1500,                     // pet 抚摸时长等
  "payload": { "files": [], "text": "", "taskId": "", "ext": {} }
}
```

**tier 语义与宿主行为**：

| tier | 语义 | 宿主处理 |
|---|---|---|
| `reflex` | 纯本地反射（眨眼、弹跳），已自行表现 | 只记录广播，不进一步处理 |
| `surface` | 窗口系统级行为 | `activate`/`bubble_click` → 广播 `surface_focus`（pet 端据此聚焦主窗口）；`dnd_toggle` → 翻转 presence.dnd |
| `agent` | 要惊动她的 | `utterance` → 作为用户输入进入会话；`file_drop` → 包成「看看这些文件」进入会话；`pet`/`poke` → 注入 `[Event:body_interaction …]` 结构化事件进会话（不是闲聊文本），`pet` 附带 mood=happy |

缺省 tier 推导：`activate`/`bubble_click` → surface；`file_drop`/`utterance`/`pet`/`poke` → agent；其余 → reflex。

**pet 端的 kind 约定**（现行实现，宿主不校验）：

- `tap`（单击/按下，reflex）、`pet`（摸头：持续滑动距离+时长阈值，zone=head/body）、
  `poke`（连点 3 次）是触摸三连；`utterance` 来自快捷输入条；`activate` 来自双击；
  `bubble_click` 来自气泡点击（带 taskId）。
- 注入会话的 pet/poke 事件格式：`[Event:body_interaction surface=pet kind=<kind> zone=<zone> …]`——
  这是她的「被摸/被戳」感知，人格层决定怎么回应，pet 不替她回答。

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

以下宿主不知道也不该知道：渲染与分层（rig-data）、弹簧物理、注视跟踪、
摸头/poke 的手势识别阈值、气泡视觉、快捷输入条、窗口拖拽与命中穿透（Tauri Rust 侧）、
表情配方。反过来 pet 不该知道：任务系统、人格文件、工具、审批流——
她只通过 presence/cue 的抽象感知世界。
