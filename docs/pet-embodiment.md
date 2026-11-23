# Pet 具身表面设计与接入规范（BodySurface）

> 状态：target-design（目标架构与接口契约，非已实现或已验收声明）。  
> 上级产品定位见 [产品基准](product-baseline.md)；主窗口规范见 [主 Client 设计](client-design.md)；底层动作注册契约见 [动作注册与绘制边界](../desktop/pet/archive/MOTION.md)。

---

## 1. 定位与边界

- **虚拟身体，而非第二个聊天应用**：pet 表面（`app/` 的 `pet` 窗）是 HyperAgent 在桌面上的**具身陪伴表面（BodySurface）**，负责传递存在感、工作状态与轻触达；长文阅读、代码 Diff、任务列表与审批表单统一归属主 Client。
- **与主 Client 严格解耦**：桌宠与主 Client 不直接通信，双方各自作为独立表面接入 `gateway/`，共享同一个“她”（同一身份、同一对话流与同一状态源）。
- **渲染无关抽象**：HyperAgent 与 Gateway 只输出**语义级身体信号**，不关心桌宠内部是 2D 帧动画、Live2D、3D 模型还是菜单栏动态图标。

---

## 2. 能力声明与可扩展原则（Core + Extensions）

不同虚拟身体的表现力差异很大（从极简菜单栏图标到多通道 2D/Live2D/3D 模型）。协议采用**“核心极小必选 + 扩展开放可选 + 优雅降级”**：

1. **核心只锁死极小不变量**：4 个必选 `coreState`（`idle` / `working` / `waiting_user` / `dnd`）与 5 个动作兜底分类 `CueCategory`（`greet` / `ack` / `alert` / `celebrate` / `emotion`）。
2. **动态能力协商（`BodyCapabilities`）**：任何 `BodySurface` 接入 `gateway/` 时声明自己支持的能力目录；Gateway 据此做本地降级，并按需将当前可用的 `supportedCues` 透传给 Agent。
3. **不因缺动作而报错**：动作降级链固定为 `cue` → `fallbackCue` → 按 `category` 匹配默认动作 → 静默忽略动作（但保留可选 `whisper`）。

```ts
export type CoreBodyState = 'idle' | 'working' | 'waiting_user' | 'dnd'
export type CueCategory = 'greet' | 'ack' | 'alert' | 'celebrate' | 'emotion'

export interface BodyCapabilities {
  // 【必选】任何身体必须能兜底表达的 4 个核心状态
  coreStates: CoreBodyState[]

  // 【可选】更细的扩展活动、情绪底色与气泡能力
  extendedActivities?: string[]   // 推荐词表: 'thinking' | 'coding' | 'browsing' | 'sleeping'
  supportedMoods?: string[]       // 推荐词表: 'calm' | 'happy' | 'concerned' | 'tired'
  supportsWhisper?: boolean

  // 【可选】动态注册的动作目录（Agent 可据此感知当前身体的肢体语言能力）
  supportedCues?: Array<{
    name: string                  // 如 'wave' | 'celebrate' | 'yawn' | 'peek'
    category: CueCategory
    channel?: string              // 如 'body' | 'face' | 'accessory'
    description?: string          // 语义说明，用于提示 Agent 何时使用
  }>

  // 【可选】身体支持的上行交互能力与分区（用于向 Gateway/Agent 声明交互模态）
  supportedInteractions?: string[] // 推荐词表: 'activate' | 'bubble_click' | 'file_drop' | 'utterance' | 'tap' | 'pet' | 'poke'
  interactionZones?: string[]      // 如 'head' | 'body' | 'bubble'
}
```

---

## 3. 双层动作控制模型（Autonomic vs. Voluntary）

类比人类“不经意的自主神态”与“有意识的肢体表达”，桌宠动作分为两层：

### 3.1 底层：自主状态层（Autonomic Baseline）
由 Gateway 持续推送的 `presence` 与桌面本地环境（勿扰、时段、用户活跃度）自动映射，**不需要大模型每轮显式调用**，保证身体时刻与真实状态一致且有呼吸感：

| `coreState`（必选） | 桌宠基准表现（由 Pet 内部映射） | 常见自动触发来源 |
| :--- | :--- | :--- |
| `idle` | 轻柔待机呼吸、偶发眨眼 | 默认安静陪伴，无活跃任务 |
| `working` | 专注 / 伏案工作姿态 | `busy` 或后台有 Worker 推进 |
| `waiting_user` | 轻柔抬头张望 / 轻微提示姿态 | 存在待确认审批或待验收产物 |
| `dnd` | 休息 / 打盹态 | 主 Client 开启勿扰或夜间时段 |

```ts
export interface BodyStatePayload {
  // 【必选】4 个保底基准态之一
  coreState: CoreBodyState

  // 【可选】细粒度活动；身体未实现时自动回落到 coreState
  activity?: 'thinking' | 'coding' | 'browsing' | 'sleeping' | string

  // 【可选】情绪底色（用于面部微表情或呼吸光）；不支持的身体忽略
  mood?: 'calm' | 'happy' | 'concerned' | 'tired' | string

  // 【可选】强度 0..1（如多任务忙碌程度）
  intensity?: number

  // 【可选】特定身体插件私有扩展槽（Gateway 不解析、只透传）
  ext?: Record<string, unknown>
}
```

### 3.2 上层：有意动作层（Voluntary Cue）
当 Agent 主动想打招呼、庆祝交付、轻敲提醒或回应情绪时，通过轻量表达原语下发一次性 `body_cue` 叠层指令：

```ts
export interface BodyCuePayload {
  // 【必选】目标动作名（优先匹配身体注册表）
  cue: string

  // 【必选】兜底分类：当身体未注册 cue 时按分类匹配默认动作或静默跳过
  category: CueCategory

  // 【可选】显式次选动作、短气泡（建议 <= 24 字）、优先级与时长
  fallbackCue?: string
  whisper?: string
  taskId?: string
  priority?: 'low' | 'normal' | 'high'
  durationMs?: number

  // 【可选】动作参数（例如视线看向主窗口 { lookAt: 'main_client' }）
  params?: Record<string, unknown>
}
```

- **叠播与回落**：`body_cue` 通过 [MOTION.md](../desktop/pet/archive/MOTION.md) 的通道与优先级机制叠播在当前自主态之上；播放完成后自动停止并平滑回落到底层 `BodyStatePayload` 对应的基准姿态。

---

## 4. 上行交互模型（User → Body → System/Agent）

虚拟身体是双向接口：除了下行表达（Agent → Body），用户对身体的触碰、拖拽与轻唤也应有清晰的分层路由，**绝不把每次物理触碰都直接打给大模型**。

### 4.1 三层交互路由

| 层级 | 名称 | 处理去向 | 典型交互 | 成本与原则 |
| :--- | :--- | :--- | :--- | :--- |
| **Layer 1** | **本地反射层（Local Reflex）** | **Body 本地消化** | 拖拽移动位置、光标跟随微转头、单次轻点立刻眨眼/微晃、右键菜单 | 0ms 延迟，0 Token，不上报 Gateway |
| **Layer 2** | **表面控制层（Surface Action）** | **Gateway 消化** | 点击 `whisper` 气泡聚焦主 Client 并定位任务；双击唤醒主窗口；快捷切换 `dnd` | 实时状态联动，0 Token |
| **Layer 3** | **具身感知层（Embodied Perception）** | **聚合/防抖后上报 Agent** | `file_drop`（拖入文件投喂）、`utterance`（轻输入/语音快说）、`pet` / `poke`（持续摸头/连戳） | 仅在具备明确意图时触发主对话流 |

- **本地聚合与防抖**：触觉类连续交互（如 `pet` 抚摸滑动、`poke` 连戳）必须由 Body 在本地先给出 Layer 1 即时微反馈，并在时间窗口内聚合（例如连续抚摸 ≥ 1.5s 或 3s 内连戳 ≥ 3 次）后再合成一条 `BodyInteractionEvent` 上报，避免高频触发思考。
- **状态反哺闭环**：部分温和交互（如 `pet`）除通知 Agent 感知外，可由 Gateway / Body 平滑微调当前 `mood`（如转向 `happy`），与主 Client 共享同一份存在感变化。

### 4.2 上行事件契约（`BodyInteractionEvent`）

```ts
export type CoreBodyInteraction =
  | 'activate'      // 唤醒/聚焦主 Client
  | 'bubble_click'  // 点击轻气泡（可选带 taskId）
  | 'file_drop'     // 拖放文件交给她
  | 'utterance'     // 通过桌宠轻输入/语音说一句话

export type BodyInteractionTier = 'reflex' | 'surface' | 'agent'

export interface BodyInteractionEvent {
  // 【必选】核心交互或扩展触觉/物理交互（如 'tap' | 'pet' | 'poke' | 'shake'）
  kind: CoreBodyInteraction | string

  // 【必选】路由层级
  tier: BodyInteractionTier

  // 【可选】触达部位（不支持分区的身体可省略）
  zone?: 'head' | 'body' | 'bubble' | string

  // 【可选】本地聚合后的频次或持续时长
  count?: number
  durationMs?: number

  // 【可选】交互载荷（拖入文件、关联任务或快捷文本）
  payload?: {
    files?: string[]
    text?: string
    taskId?: string
    ext?: Record<string, unknown>
  }
}
```

---

## 5. 与主 Client 的联动与视觉统一

1. **轻气泡 → 主窗口接力**：
   - 桌宠气泡只承载 1–2 句轻提示或极简快速应答；
   - 点击气泡（或需要查看产物/审批卡片时），触发聚焦主 Client 窗口并自动定位到对应消息/卡片；
   - 用户直接拖拽文件给桌宠或快速说话，经 `gateway/` 进入同一条连续对话流，主 Client 实时同步出现。
2. **多表面存在感同步**：
   - 主 Client 的 `Runtime -> 已连接表面` 实时显示桌宠在线/忙碌/休息状态；
   - 主 Client 切换 `勿扰` 时，桌宠同步收敛为主动静音与休息态。
3. **视觉同源（Calm Marine · Porcelain Glass）**：
   - 桌宠气泡延用主 Client 的冷雾瓷白半透明材质（`1px` 顶部玻璃高光、轻弥散阴影、克制冷蓝点缀），与主窗口并排放置时保持同一设计语言。

---

## 6. 参考实现选型（Non-Normative）

- 协议层保持渲染无关；当前推荐的轻量桌面参考实现为 **Tauri 透明无边框置顶窗口 + Rive（MIT 开源运行时 + State Machine）**，与主 Client 共享原生 `WKWebView` 生态与 Porcelain Glass 气泡样式，并按需接入独立小鲸鱼伴随精灵、可插拔道具与三层本地防抖交互。
