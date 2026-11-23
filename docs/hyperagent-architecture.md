# HyperAgent 系统架构与插件化演进设计

> **状态：proposed（目标架构与接口契约提案）**
>
> 本文档定义 `whale-girl-bot` 向 HyperAgent 规范架构演进的目标分层、进程拓扑、核心抽象接口（SPI）与插件拆解方案。
> **本文只表达目标设计与接口契约，不构成已实现或已验收的功能声明。**
>
> - 产品方向与原则见 [产品基准](product-baseline.md)
> - 分层差异参照见 [架构对照表](architecture-comparison.md)
> - 当前 v0.7.0 代码现状见 [工程职责地图](project-layout.md) 与 [Worker 闭环记录](worker-loop-plan.md)
> - 通道基础模型沿用并扩展 [通道设计](history/DESIGN-CHANNELS.md)

---

## 1. 设计背景与阅读边界

当前 v0.7.0 实现把 DSH 宿主视为不可修改的黑盒，将房间会话管理、定时唤醒（`[wg]` 标记消息）、记忆合并、工作索引轮询（`lib/work.mjs`）、远端 DSH 配对（`lib/remote.mjs`）以及桌面 `/whale/*` 接口和 `outbox.jsonl` 全部耦合在 [life.mjs](../host/life.mjs) 与单一插件中。这种“宿主外挂单文件”的写法导致：

1. **状态与会话倒挂**：Session 被当成一等公民，Agent 级工作状态与事实同步只能靠外挂 JSON 补丁维系。
2. **协作能力受限**：Worker 只能对接同类 DSH 宿主且依赖轮询，无法低成本扩展 Claude Code、Codex、OpenJiuwen 等异构 Agent。
3. **消息层与推理层耦合**：桌面面板、Web 与未来 IM 通道直接依赖跑着 Agent-Loop 的重型 DSH 宿主；既无法在不唤醒主 Agent 的情况下旁路直连 Sessionful Worker，也无法在主 Agent 升级重启时保持前端不断线。

本提案基于 **“允许将调度与扩展能力沉淀为正交的 DSH Cordis 插件，并将 Gateway 剥离为独立轻量进程”** 的前提，重新划分系统边界。

---

## 2. 核心概念与术语对齐

| 术语 | 在本架构中的定义 | 实现归属 |
|---|---|---|
| **HyperAgent 系统** | 包含多客户端、多 Channel、独立 Gateway、HyperAgent 调度层、异构 Worker 层以及记忆与演进层的整套架构体系 | 整个系统工程 |
| **HyperAgent** | 对应架构中的 **Persistent Agent（Sessionless Agent）**。它对用户和外部渠道隐藏内部 Session 细节，拥有稳定身份、长期记忆与持续职责，本质上是一个**运行在 Worker 之上的 Agent 意图分发与编排层** | **DSH 宿主 + 扩展插件组**（复用 DSH 官方 Agent-Loop、LLM、基础 Tools、Compaction、Persona） |
| **Worker** | **执行层的统一抽象模型**。可以是外部 Agent（如 Claude Code、Codex、另一个官方 DSH 实例、OpenJiuwen 等），也可以是内部子会话或专用执行体；既包含围绕会话工作的 Sessionful Agent，也包含无状态专职执行器 | 通过 `WorkerDriver` SPI 插件接入 |
| **Gateway** | **独立于 HyperAgent 之外的轻量级消息分发网关**。负责多客户端与多 Channel 的统一接入、消息路由、出站投递与通道降级 | **独立 Node.js 服务进程**（不运行 DSH 宿主） |

---

## 3. 核心架构决策与进程拓扑

### 3.1 决策一：Gateway 与 HyperAgent 进程分离，且 Gateway 不用 DSH 实现

Gateway 与 HyperAgent 承担完全不同性质的职责：
- **Gateway 是「消息与流量分发层」**：纯 I/O、鉴权、协议转换与长连接维护，不涉及大模型推理、上下文组装或工具执行。
- **HyperAgent 是「Agent 意图分发层」**：重模型推理、记忆检索、任务编排与调度决策。

因此，**Gateway 应作为独立的轻量级 Node.js 服务进程运行，不依赖 DSH 宿主与 LLM 运行时**，从而带来三项结构收益：

1. **双路径路由（意图路径 vs. 直连旁路）**
   - **路径 A（主助手意图路径）**：用户从桌面气泡、面板或 IM 找主助手（鲸鱼娘）说话，请求不指定会话 → Gateway 路由给 **HyperAgent 进程**，由主 Agent 理解意图、直接回复或向 Worker 派发 Task。
   - **路径 B（Worker / Sessionful 直连旁路）**：用户在 Web 控制台或任务详情中指定具体 `workerId` 或 `sessionId`（例如查看某次 Claude / Codex / DSH 会话的实时输出流，或在 Sessionful 会话里直接补充调试）→ Gateway **直接路由至对应 Worker**，无需唤醒笨重的 HyperAgent。
2. **连接高可用**：桌面客户端、Web 端及 IM 渠道（如 `dsh-im`）的长连接全部挂在轻量 Gateway 上；后端 HyperAgent 进程升级插件、切换模型或重启时，前端与 IM 通道不掉线。
3. **网关可独立插件化**：Gateway 内部仅通过轻量插件接口（或纯 `cordis` IoC 内核，不引入 `@deepseek-ai/dsh-*`）装配各类客户端与 IM Channel 适配器。

### 3.2 决策二：HyperAgent 侧全面采用 Cordis 元插件模式（Service + Provider）

DSH 底层基于 Cordis 元插件框架，原生插件可替换、可组合。HyperAgent 本身是一个运行在 DSH 上的 Agent，**大部分通用能力直接复用 DSH 官方插件**（Agent-Loop、LLM、`dsh-tool-fs` / `bash` / `schedule`、`dsh-compaction-*`、`dsh-persona`）。

参考 `@deepseek-ai/dsh-tools`（注册表服务）与 `@deepseek-ai/dsh-tool-*`（具体工具实现）的分离模式，将原 `whale-girl-bot` 的自研逻辑拆解为 **「抽象 Service 插件 + 具体 Provider 插件」**：
- **抽象插件**通过 `ctx.provide(...)` 暴露标准服务契约，并向 Agent 作用域注册模型可见工具；
- **实现插件**通过 `inject: [...]` 向抽象服务注册具体驱动或策略，新增一种外部 Agent 或一种记忆存储，只需新增并挂载对应插件，不修改调度层。

### 3.3 拓扑与数据流图

```mermaid
flowchart TD
    subgraph Access["接入表面 (Clients & Channels)"]
        Desk["桌面客户端 (Pet + 气泡 + 面板)"]
        Web["Web 控制台 (任务/会话/调试)"]
        IM["多 Channel (IM 群聊·私聊 / API / Webhook)"]
    end

    subgraph GW["进程 1：Gateway 进程 (独立轻量 Node 服务 · 消息分发)"]
        GW_Core["gateway-core (统一接入 / 路由 / Outbox / 能力降级)"]
        P_Desk["plugin: client-desktop"]
        P_Web["plugin: client-web"]
        P_IM["plugin: channel-im (桥接 dsh-im)"]
        P_Desk --- GW_Core
        P_Web --- GW_Core
        P_IM --- GW_Core
    end

    subgraph HA["进程 2：HyperAgent 进程 (DSH 宿主 · Agent 意图分发层)"]
        DSH_Official["DSH 官方基础插件 (Agent-Loop / LLM / Compaction / 基础 Tools)"]
        PA["plugin: dsh-plugin-persistent-agent (内部 Session 托管 / 意图与主动性调度)"]
        Persona["plugin: dsh-plugin-persona-whale (人设 / 语气 / 主动开口与动作策略)"]
        Mem_Core["plugin: dsh-plugin-memory (抽象服务 ctx.memory)"]
        Mem_Impl["plugin: dsh-plugin-memory-workspace (工作事实 / 偏好 / 检索 / Dreaming)"]
        W_Core["plugin: dsh-plugin-worker (抽象服务 ctx.workers + Task 状态机 + 调度 Tools)"]
        W_Drivers["具体 Worker 驱动插件 (worker-dsh / worker-claude / worker-codex ...)"]
        Ext["扩展预留: dsh-plugin-swarm / dsh-plugin-rsi"]

        Persona --> PA
        PA --> DSH_Official
        PA --> Mem_Core
        PA --> W_Core
        Mem_Impl -->|"inject: memory"| Mem_Core
        W_Drivers -->|"inject: workers"| W_Core
        Ext -.-> PA
    end

    subgraph Workers["执行层 (Workers & Sessionful Agents)"]
        W_DSH["官方 DSH 实例 (本地 / 远端 Sessionful Agent)"]
        W_Claude["Claude Code (ACP / CLI Worker)"]
        W_Codex["Codex (ACP / CLI Worker)"]
        W_Other["其他外部 Agent (OpenJiuwen / MCP)"]
    end

    Access <-->|"WS / HTTP / IM 协议"| GW
    GW <-->|"路由 1: 主助手无 Session 对话与主动通知"| PA
    GW <-->|"路由 2: 指定 workerId / sessionId 旁路直连与实时流"| Workers
    W_Drivers <-->|"spawn / steer / abort / 生命周期事件"| Workers
```

---

## 4. 三大模块与核心接口契约（SPI）

> 说明：以下 TypeScript 风格接口用于冻结模块间的语义边界，实际实现时采用 ESM（`.mjs`）或带类型注释的 JS/TS 均可，字段语义与约束以契约为准。

### 4.1 Gateway 进程（消息分发与通道适配）

Gateway 不感知 Prompt、记忆文件或 Task 内部推导，只处理 **信封（Envelope）、路由（Route）与投递能力协商**。

#### 入站信封 `InboundEnvelope` 与路由契约

所有客户端和 IM 渠道收到的消息、按钮点击、审批答复或外部触发事件，统一归一为 `InboundEnvelope`：

```ts
export interface InboundEnvelope {
  id: string;                 // 全局幂等事件 id
  receivedAt: string;         // ISO8601 时间戳
  channelId: string;          // 来源通道，如 'desktop:panel' | 'im:telegram' | 'web'
  senderId: string;           // 用户或外部触发源标识
  target:
    | { kind: 'hyperagent' }                          // 默认路由：进入主助手（无需 sessionId）
    | { kind: 'worker'; workerId: string; sessionId?: string }; // 旁路路由：直连指定 Worker / Sessionful Agent
  replyTo?: {                 // 若为对某条提问/审批卡的响应，携带关联引用
    envelopeId: string;
    taskId?: string;
    actionId?: string;
  };
  content: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; mediaType: string; urlOrBase64: string; name?: string }
    | { type: 'file'; pathOrUrl: string; name: string }
  >;
}
```

#### 出站信封 `OutboundEnvelope` 与通道能力协商

沿用并细化 [通道设计](history/DESIGN-CHANNELS.md) 的模型，主助手与 Worker 的对外输出统一通过 `OutboundEnvelope` 交给 Gateway 投递：

```ts
export type MessageForm = 'line' | 'card' | 'question' | 'digest';
export type MessageUrgency = 'now' | 'when-free' | 'daily';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'code'; language?: string; code: string }
  | { type: 'image'; pathOrUrl: string; caption?: string }
  | { type: 'file'; pathOrUrl: string; name: string }
  | { type: 'action_group'; actions: Array<{ id: string; label: string; style?: 'primary' | 'danger' }> };

export interface OutboundEnvelope {
  id: string;                 // 同一消息跨通道共用一个 id，用于全局去重
  createdAt: string;
  taskId?: string;            // 若关联某项 Task，供客户端高亮或直达详情
  sourceChannelId?: string;   // 若是对某条入站消息的回复，遵循“谁接的话谁回”
  targetChannelId?: string;   // 显式指定投递通道；留空时由 Gateway 按策略与降级链选择
  form: MessageForm;
  urgency: MessageUrgency;
  blocks: ContentBlock[];
  refs?: string[];            // 关联记忆/任务引用
}

export interface ChannelCapabilities {
  forms: MessageForm[];
  blocks: Array<ContentBlock['type']>;
  canAsk: boolean;            // 是否支持阻塞式/交互式问答按钮
  canInterrupt: boolean;      // 是否允许在用户未主动对话时打断推送
  streaming: boolean;         // 是否支持增量流式输出
  quietHoursAware: boolean;   // 是否受 Gateway 全局安静时段管控
}

export interface ChannelAdapter {
  readonly id: string;
  readonly capabilities: ChannelCapabilities;

  start(onInbound: (event: InboundEnvelope) => Promise<void>): Promise<void>;
  stop(): Promise<void>;
  deliver(envelope: OutboundEnvelope): Promise<{ delivered: boolean; externalId?: string }>;
  syncPresence?(state: { mood?: string; motionSlot?: string; activeTasks: number; busy: boolean }): Promise<void>;
}
```

#### Gateway 内置路由与插件划分

- **路由与投递规则**：
  1. **源路返回**：针对某条入站消息的直接回复，优先回送到 `sourceChannelId`。
  2. **主动消息降级链**：后台主动冒泡或 Worker 汇报时，Gateway 检查全局安静时段（Quiet Hours）和通道在线状态，按配置链（如 `desktop:pet → im → web`）自动降级（例如 `question` 在不支持交互的通道自动降级为 `line` + 选项文本或详情链接），并记录同一个 `envelope.id` 防止重复投递。
  3. **旁路流转发**：当客户端订阅某个 `workerId` 的实时进展时，Gateway 直接转发对应 `Worker` 的状态流，不经过 HyperAgent。
- **第一批 Gateway 插件**：
  - `client-desktop`：向 `desktop/` 客户端提供 WebSocket 长连接与 HTTP 端点（替代原 [life.mjs](../host/life.mjs) 中的 `/whale/*` 路由）。
  - `client-web`：提供 Web 控制台接口与会话/任务状态投影。
  - `channel-im`：对接 `dsh-im`（Telegram、飞书等渠道），完成外部消息与 `InboundEnvelope / OutboundEnvelope` 的双向映射。

---

### 4.2 HyperAgent 进程（DSH 插件族设计）

HyperAgent 运行在一个启用了核心预设的 DSH 实例中。原有业务全部重构为四组职责正交的 DSH Cordis 插件：

#### 组 A：Worker 抽象与驱动插件组（仿 `dsh-tools` 模式）

**1. 抽象层插件 `dsh-plugin-worker`**
- **职责**：
  - 在 Cordis 上暴露 `ctx.workers`（`WorkerRegistryService`）。
  - 维护一等公民 **Task 持久状态机**（替代原 `lib/work.mjs` 的扁平索引），支持状态转换：
    `pending` → `dispatched` → `running` ⇄ `waiting_input`（Worker 提问或请求审批）→ `delivered`（Worker 完成待主 Agent/用户验收）→ `accepted`（验收通过）/ `rejected`（打回重做）/ `interrupted`（崩溃或异常中止）。
  - 维护双游标（`observedSeq` 与 `handledSeq`）和产物引用（`artifacts`）、交接摘要（`handoffSummary`）。
  - 仅在 **Agent 作用域** 向 `ctx.tools` 注册与具体 Worker 无关的统一编排工具（确保普通 DSH Worker 看不到这些工具）：
    - `worker_drivers`：列出当前已注册的 Worker 驱动类型、能力及可用目标。
    - `task_dispatch`：选择合适驱动（如 `dsh`、`claude`、`codex`）创建 Task 并派发目标与当前有效事实（`facts`），非阻塞立即返回 `taskId`。
    - `task_steer`：向运行中或挂起的 Task 发送补充/修改后的约束（Fact Delta）或用户对提问的答复（`mode: 'steer' | 'followup'`），不重建 Worker。
    - `task_read`：读取 Task 状态、最新进度、结构化产物与已完成回合结果。
    - `task_update`：推进 `handledSeq` 游标、更新 `handoffSummary`、标记 `accepted / rejected` 或关闭跟进。
    - `task_abort`：请求中止 Worker 当前回合但保留上下文与历史。

**2. `WorkerDriver` SPI 契约**

所有具体 Worker 插件（`inject: ['workers']`）向 `ctx.workers.registerDriver(...)` 注册实现：

```ts
export interface WorkerCapabilities {
  steer: boolean;            // 运行中是否支持插话改要求
  followup: boolean;         // 空闲后是否支持同上下文续做
  askUser: boolean;          // 是否支持结构化提问/权限审批挂起
  streamingEvents: boolean;  // 是否支持原生事件推送（不支持则由 Driver 内部封装轮询，不暴露给上层）
  artifacts: boolean;        // 是否支持结构化产物输出
}

export interface WorkerHandle {
  driverKind: string;        // 'dsh' | 'claude' | 'codex' | ...
  workerId: string;          // 驱动内唯一标识，如目标地址 + sessionId 或子进程 id
  sessionId?: string;
  metadata?: Record<string, unknown>;
}

export type WorkerLifecycleEvent =
  | { type: 'worker/started'; taskId: string; at: string }
  | { type: 'worker/progress'; taskId: string; seq: number; summary: string; at: string }
  | { type: 'worker/blocked'; taskId: string; seq: number; reason: 'question' | 'approval'; prompt: string; options?: string[]; at: string }
  | { type: 'worker/turn_completed'; taskId: string; seq: number; final: boolean; text: string; handoffSummary?: string; artifacts?: string[]; at: string }
  | { type: 'worker/interrupted'; taskId: string; seq: number; reason: string; recoverable: boolean; at: string };

export interface WorkerDriver {
  readonly kind: string;
  readonly capabilities: WorkerCapabilities;

  listTargets?(): Promise<Array<{ id: string; label: string; healthy: boolean }>>;

  spawn(spec: {
    taskId: string;
    goal: string;
    prompt: string;
    facts: string[];         // 由记忆/任务引擎注入的当前有效事实
    cwd?: string;
    targetId?: string;
  }): Promise<WorkerHandle>;

  send(
    handle: WorkerHandle,
    input: string,
    options: { requestId: string; mode: 'steer' | 'followup'; factsDelta?: string[] }
  ): Promise<{ accepted: boolean; seq?: number }>;

  read(
    handle: WorkerHandle,
    options: { afterSeq?: number; offset?: number }
  ): Promise<{ running: boolean; events: WorkerLifecycleEvent[]; nextSeq: number }>;

  abort(handle: WorkerHandle): Promise<void>;

  subscribe(
    handle: WorkerHandle,
    onEvent: (event: WorkerLifecycleEvent) => void
  ): () => void;
}
```

**2.1 管理已有会话（已实现，契约见 `protocol/worker-sessions.mjs`）**

会话不一定是她派发出来的：用户自己在 DSH、Claude Code 或 Codex 里开的会话，以及宿主重启前留下的会话，
都按同一份契约接入，不为某个驱动单独写路径。驱动可选实现一对方法（必须成对出现）：

```ts
interface WorkerSessionInfo { sessionId: string; target: string; title: string; cwd: string; updatedAt?: string; running?: boolean; preset?: string }

listSessions?(query: { targetId?: string; limit?: number; signal?: AbortSignal }): Promise<WorkerSessionInfo[]>;
attachSession?(ref: { targetId?: string; sessionId: string; cwd?: string }, options?: { signal?: AbortSignal }): Promise<WorkerHandle>;
```

- `capabilities.sessions` 由是否实现这对方法推导，驱动不能自行声明。
- `attachSession` 返回的 handle 与 `spawn` 返回的等价：`send / read / abort / subscribe` 直接可用；
  `read(handle, { afterSeq: -1 })` 返回驱动已知的全部已结束回合。
- `ctx.workers.listSessions({ driver, target?, self? })` 汇总各执行端的会话，标出哪些已在跟进，并隐藏调用者自己的对话会话。
- `ctx.workers.adopt({ driver, target, session, goal })` 把会话挂成一个 Task 的 run：接管前的历史只作为基线
  （一次性返回最后一条回复），之后的新回合照常进入轮询与通知；接管本身不向会话发送任何内容。
- 主 Agent 用 `work_list(sessions: true)` 查看、`work_adopt` 接管，之后沿用 `work_send / work_read / work_stop`。
  模型只看到不透明的会话 ID（`sess-…`），看不到原始 Session ID 和执行端地址。
- 接管的会话同时仍是用户自己的会话：不向它推送记忆更新，也不走 `deliver` 的宿主评审，读到结果后直接转述。

| 驱动 | 会话来源 | 说明 |
|---|---|---|
| `dsh` | 已配对宿主上的普通 Session | 排除子 Agent 会话和空白会话 |
| `claude` | `~/.claude/projects/*/<sessionId>.jsonl`（`CLAUDE_CONFIG_DIR` 可改） | 只读转录；在原目录用 `--resume` 续做 |
| `codex` | `~/.codex/sessions/**/rollout-*-<sessionId>.jsonl`（`CODEX_HOME` 可改） | 只读转录；用 `exec resume` 续做 |

CLI 驱动的对话保存在 CLI 自己那边，本进程只保存事件流；因此宿主重启后，凭工作索引里的 Session ID
就能继续同一个会话，事件序号从已观察到的位置接着编。

宿主的工作通知（`formatWork`）里的 `work` 是 Task ID，与 `work_read / work_send / work_stop` 的入参一致。

验证：`node --test tests/worker-sessions.test.mjs`（内存驱动、Claude、Codex 走同一条用例）；
`DEEPSEEK_API_KEY=... node --test tests/adopt-real-dsh.test.mjs`（真实 DSH：用户自己开的会话被列出、接管、追加、观察和停止）。

**3. 首批具体 Worker 驱动插件**
- `dsh-plugin-worker-dsh`：替代原 `lib/remote.mjs`，适配本地或跨机器配对的官方 DSH 宿主（支持 Sessionful 会话创建、游标探测与断线恢复）。
- `dsh-plugin-worker-claude`：通过 ACP 或 CLI 标准流把 Claude Code 封装为标准 Worker。
- `dsh-plugin-worker-codex`：通过 ACP 或 CLI 标准流把 Codex 封装为标准 Worker。
- 未来扩展示例：`dsh-plugin-worker-openjiuwen`、`dsh-plugin-worker-mcp`。

---

#### 组 B：记忆引擎插件组

**1. 抽象层插件 `dsh-plugin-memory`**
- **职责**：暴露 `ctx.memory` 服务，按 [产品基准](product-baseline.md) 将信息清晰拆分为三类并向模型暴露受控工具（检索与读写）：
  1. `facts`（**当前有效事实**）：当前正在推进的任务要求、已作决定、变更约束（支持随任务实时更新与同步给 Worker，不等压缩才刷新）。
  2. `preferences`（**长期偏好与稳定记忆**）：关于用户与长期背景的可追溯记忆（`USER.md` / `MEMORY.md`）。
  3. `experiences`（**原始历史与任务经验**）：可检索的日记、轨迹与交接证据引用，支持压缩后回溯原始依据。

**2. 实现插件 `dsh-plugin-memory-workspace`**
- `inject: ['memory', 'llm']`
- 接管工作区文件（`USER.md`、`MEMORY.md`、`NOTES.md`、`DREAMS.md`、`memory/YYYY-MM-DD.md`）的受控读写、出厂与用户层合并（保留原 `lib/pack.mjs` 语义）、冻结 bootstrap 快照生成，以及跨天 **Sessionless 夜间合并（Dreaming）** 与本地混合检索索引。

---

#### 组 C：Persistent Agent 调度与角色插件组

**1. 核心调度插件 `dsh-plugin-persistent-agent`**
- `inject: ['sessionController', 'llm', 'workers', 'memory']`
- **对外 Sessionless，对内托管 Session**：
  - 接收来自 Gateway 的 `InboundEnvelope`（不带 `sessionId`），在内部维护连续主对话 Session 的创建、恢复、压缩（`compaction/end` 后从 `ctx.memory` 与 `ctx.workers` 重建冻结事实快照）。
- **Sessionful 与 Sessionless 并行调度**：
  - **前台对话（Sessionful 内部主会话）**：处理用户交办、澄清需求、决定派发 Task 或 `steer` 原 Worker，并经 Gateway 发出 `OutboundEnvelope`。
  - **后台判定（Sessionless 临时执行）**：定时巡检（Heartbeat）、Worker 事件到达初筛（例如：判断一条进展是否值得打断用户）、夜间记忆合并，**均在独立的一次性 Sessionless 回合中完成**，彻底淘汰原 `life.mjs` 中通过零宽字符 `[wg]` 向主对话注入伪用户消息的做法。

**2. 角色与策略插件 `dsh-plugin-persona-whale`**
- `inject: ['persistentAgent', 'memory']`
- 仅承载产品级人格与策略配置：`IDENTITY.md` / `SOUL.md` 注入、安静时段与“无变化不说话”的克制准则、以及向 Gateway `syncPresence` 输出的桌面表情与动作槽位（`motionSlot`）映射。

---

#### 组 D：协作与自演进扩展（预留插件）

- `dsh-plugin-swarm`（`inject: ['workers', 'memory']`）：对应架构图中的 `SwarmEngine`，负责单一复杂任务在多个异构 Worker 间的共享上下文、接力流水线（如 `codex` 实现 → `claude` 审查）与结果汇合。
- `dsh-plugin-rsi`（`inject: ['workers', 'memory']`）：对应 `RSI Engine`，监听 Task 验收结果（`accepted / rejected`）与用户修正，自动提炼执行经验写入 `ctx.memory.experiences` 或生成/修订 Skill。

---

### 4.3 桌面客户端（`desktop/`）

在目标架构中，[desktop/pet/](../desktop/pet/) 定位为**纯 UI 宿主（一个具体的客户端表面）**：
- 通过 `client-desktop` 插件暴露的 WebSocket / HTTP 接口连接 **Gateway 进程**，不再直接耦合 DSH 宿主进程或读写工作区文件。
- 负责接收两类来自 Gateway 的消息：
  1. `OutboundEnvelope`：渲染气泡短句（`line`）、交互问答卡（`question`）或对话面板富文本（`card` / `digest`）；
  2. `syncPresence`：同步思考状态、后台活跃 Task 数与鲸鱼娘动作片段（`clips`）。
- 用户点击“直达任务详情”或选择某个独立 Sessionful Worker 时，桌面客户端可通过 Gateway 旁路直连该 Worker 的实时流。

---

## 5. 目标仓库目录与包导出结构

采用 **方案 A（单包 + `plugins/*` 子路径导出 + 独立 `gateway/` 目录）**：逻辑上按 Cordis 插件彻底解耦，物理上保持单个 npm 包交付与测试。

### 5.1 包组织原则与依赖硬约束

1. **单包共享 SDK 链接与一次打包分发**：根仓库维持单一 npm 包（`whale-girl-bot`），复用根目录的 `node_modules/@deepseek-ai` 开发软链与单包 `npm pack` 分发流程（符合 [仓库规则](../AGENTS.md) 中的安装与依赖解析约束）。
2. **Cordis 视角的独立插件单元**：利用 Node.js `package.json` 的 `exports` 子路径导出，将 HyperAgent 侧每个 Cordis 插件放在 `plugins/<name>/index.mjs` 下，使 DSH 在加载时可以把 `whale-girl-bot/plugins/worker`、`whale-girl-bot/plugins/worker-codex` 等作为独立插件逐个装配、替换或禁用。
3. **插件边界硬约束**：
   - `plugins/<name>/` 之间**禁止使用相对路径跨插件直接 `import`**（例如 `plugins/worker-dsh` 不得直接 `import` `../worker/store.mjs`）；
   - 跨插件协作必须且只能通过 Cordis `inject` 注入的服务契约（如 `ctx.workers`、`ctx.memory`、`ctx.persistentAgent`）或引入零外部运行时依赖的 `protocol/` 共享契约完成；
   - `gateway/` 与 `plugins/` 之间同样只能共享 `protocol/`，不得反向引入 DSH 宿主模块（`@deepseek-ai/dsh-*`）。

### 5.2 目标目录树

```text
whale-girl-bot/
├── package.json                  # 统一包契约、exports 子路径导出与分发白名单
├── cordis.patch.yml              # 装配 HyperAgent 宿主插件组与鲸鱼娘 preset
│
├── protocol/                     # 零依赖共享协议与数据结构（供 gateway/ 与 plugins/ 共用）
│   ├── envelope.mjs              # InboundEnvelope / OutboundEnvelope / ChannelCapabilities 校验与构造
│   └── task.mjs                  # Task 状态枚举、WorkerLifecycleEvent 与标准常量
│
├── plugins/                      # 运行在 DSH 宿主内的 Cordis 插件集（各目录互相隔离）
│   ├── worker/                   # [抽象层] dsh-plugin-worker：提供 ctx.workers、Task 状态机与 task_* 工具
│   │   └── index.mjs
│   ├── worker-dsh/               # [具体驱动] dsh-plugin-worker-dsh：本地/远端官方 DSH 会话驱动
│   │   └── index.mjs
│   ├── worker-claude/            # [具体驱动] dsh-plugin-worker-claude：Claude Code CLI / ACP 驱动
│   │   └── index.mjs
│   ├── worker-codex/             # [具体驱动] dsh-plugin-worker-codex：Codex CLI / ACP 驱动
│   │   └── index.mjs
│   ├── memory/                   # [抽象层] dsh-plugin-memory：提供 ctx.memory 服务（facts/preferences/experiences）
│   │   └── index.mjs
│   ├── memory-workspace/         # [具体实现] dsh-plugin-memory-workspace：工作区文件读写、检索与夜间 Dreaming
│   │   └── index.mjs
│   ├── persistent-agent/         # [调度层] dsh-plugin-persistent-agent：对外无 Session，托管主会话与 Sessionless 巡检
│   │   └── index.mjs
│   └── persona-whale/            # [角色层] dsh-plugin-persona-whale：鲸鱼娘人设、安静时段与动作槽位策略
│       └── index.mjs
│
├── gateway/                      # 独立轻量消息网关进程（不依赖 DSH 宿主）
│   ├── index.mjs                 # Gateway 进程入口、入站路由与旁路转发
│   ├── outbox.mjs                # 通道能力校验、降级链、全局去重与安静时段门控
│   └── adapters/                 # 通道与客户端适配器
│       ├── client-desktop.mjs    # 对接 desktop/pet 的 WebSocket / HTTP 协议
│       ├── client-web.mjs        # 对接 Web 控制台表面
│       └── channel-im.mjs        # 桥接 dsh-im（Telegram / 飞书等渠道）
│
├── desktop/                      # 独立桌面客户端进程（纯 UI 宿主）
│   └── pet/
│
├── personas/                     # 出厂角色、语气、动作 clips 与种子素材
├── workspace/                    # 工作区操作规则模板
├── scripts/                      # 打包、部署与数据迁移辅助脚本
└── tests/                        # 按 protocol / plugins / gateway 分层的单元测试与隔离集成测试
```

### 5.3 `package.json` 子路径导出与 `cordis.patch.yml` 装配示例

在演进过程中保留根入口 `.` 与 `./agent` 作为过渡期兼容壳，同时在 `package.json` 中暴露标准化子路径（后续落地时同步补充 `files` 分发白名单）：

```json
{
  "exports": {
    ".": "./index.mjs",
    "./agent": "./agent.mjs",
    "./client": "./lib/client.js",
    "./gateway": "./gateway/index.mjs",
    "./protocol/*": "./protocol/*.mjs",
    "./plugins/*": "./plugins/*/index.mjs",
    "./locale/*.json": "./locale/*.json",
    "./package.json": "./package.json"
  }
}
```

在 [cordis.patch.yml](../host/cordis.patch.yml) 中，可以像装配原生 `@deepseek-ai/dsh-tool-*` 一样按需启用、替换或裁剪单个插件；其中调度抽象与默认全局能力留在宿主作用域，而 `task_*` 等编排工具仅挂载在 `whale` preset 的 Agent 作用域内，避免泄露给普通 Worker Session：

```yaml
- insert:
    # 1. 宿主作用域：基础设施、抽象服务与具体驱动提供者
    - id: whale-memory
      name: whale-girl-bot/plugins/memory
    - id: whale-memory-workspace
      name: whale-girl-bot/plugins/memory-workspace
    - id: whale-worker
      name: whale-girl-bot/plugins/worker
    - id: whale-worker-dsh
      name: whale-girl-bot/plugins/worker-dsh
    - id: whale-worker-claude
      name: whale-girl-bot/plugins/worker-claude
    - id: whale-worker-codex
      name: whale-girl-bot/plugins/worker-codex
    - id: whale-persistent-agent
      name: whale-girl-bot/plugins/persistent-agent

    # 2. Agent 预设作用域：仅主助手可见的编排工具、人设与 DSH 官方基础插件
    - id: preset-whale
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: whale
        plugins:
          - id: persona-whale
            name: whale-girl-bot/plugins/persona-whale
          - id: worker-tools
            name: whale-girl-bot/plugins/worker/agent
          # 其余复用 @deepseek-ai/dsh-persona / dsh-tool-* / dsh-compaction-* 等官方插件
```

> 注：以上 `whale-girl-bot/plugins/worker/agent` 为演进时的 Agent 作用域子入口示意（可由 `plugins/worker/agent.mjs` 导出并在 `exports` 中显式声明 `"./plugins/worker/agent": "./plugins/worker/agent.mjs"`），用于延续“宿主单例服务 + Agent 作用域注册工具”的隔离边界。

---

## 6. 从现有实现（v0.7.0）向目标架构的演进路线

演进按 **“先立插件内核契约 → 再拆解单文件生命周期 → 最后剥离独立 Gateway”** 三步推进，每一步都可以独立完成隔离测试，避免一次性推倒重来失控：

### Step 1：抽出 `dsh-plugin-worker` 抽象层与多 Worker 驱动插件
- **替换对象**：原 [lib/work.mjs](../host/lib/work.mjs)、[lib/remote.mjs](../host/lib/remote.mjs)、[lib/worker-tools.mjs](../host/lib/worker-tools.mjs) 与 [agent.mjs](../host/agent.mjs)。
- **目标交付**：
  1. 建立 `protocol/task.mjs` 与 `plugins/worker/`（提供 `ctx.workers` 服务、Task 状态机与 `task_*` 统一工具）。
  2. 将 `lib/remote.mjs` 重构为第一个驱动插件 `plugins/worker-dsh/`（保留双游标与崩溃恢复语义）。
  3. 新增 `plugins/worker-claude/` 与 `plugins/worker-codex/` 驱动，验证异构 Worker 可通过纯插件方式扩展，无需修改 `plugins/worker/` 与上层提示词。

### Step 2：将 `life.mjs` 拆解为 `memory`、`persistent-agent` 与 `persona-whale` 插件
- **替换对象**：原 [life.mjs](../host/life.mjs)（2000+ 行单文件）与 [lib/pack.mjs](../host/lib/pack.mjs)。
- **目标交付**：
  1. 记忆文件读写、快照生成与夜间合并迁入 `plugins/memory/` + `plugins/memory-workspace/`。
  2. 内部主会话托管、压缩恢复重建、定时唤醒与 Worker 事件通知路由迁入 `plugins/persistent-agent/`，并将后台检查迁入 Sessionless 通道。
  3. 鲸鱼娘人设、语言与桌面动作映射收拢为薄薄的 `plugins/persona-whale/`。

### Step 3：抽出独立的轻量级 `gateway` 进程与多 Channel / Client 接入
- **替换对象**：原 [life.mjs](../host/life.mjs) 中的 `/whale/*` HTTP 路由、`outbox.jsonl` 消费逻辑、以及 [lib/client.js](../host/lib/client.js)。
- **目标交付**：
  1. 建立 `protocol/envelope.mjs`、独立的轻量 `gateway/` 服务进程与 `InboundEnvelope / OutboundEnvelope` 协议。
  2. 实现 `client-desktop`、`client-web` 与 `channel-im`（对接 `dsh-im`）适配器，验证“桌面说话回桌面、IM 说话回 IM、主动通知按降级链投递”。
  3. 改造 `desktop/pet/` 通信层连接 Gateway，打通 **Gateway → HyperAgent** 与 **Gateway → Worker 旁路直连** 两条链路。

### 6.4 代码落地与隔离单测进度

> 按 [仓库规则](../AGENTS.md) 要求，下表严格区分**模块实现 + 临时目录隔离单测**与**真实 DSH 宿主 / 原生窗口端到端验收**。

| 阶段 | 已落地模块 | 隔离验证状态 | 尚待后续验收 |
|---|---|---|---|
| **Step 1** | [protocol/task.mjs](../host/protocol/task.mjs)、[protocol/cli-driver.mjs](../host/protocol/cli-driver.mjs)、[plugins/worker/](../host/plugins/worker/index.mjs)、[plugins/worker-dsh/](../host/plugins/worker-dsh/index.mjs)、[plugins/worker-claude/](../host/plugins/worker-claude/index.mjs)、[plugins/worker-codex/](../host/plugins/worker-codex/index.mjs) | [tests/worker-plugins.test.mjs](../tests/worker-plugins.test.mjs) 已通过隔离单测（mock Cordis 宿主、scripted CLI runner、`claude`/`codex` MCP 能力翻译）与跨插件零相对导入审计 | 真实 DSH 宿主 + 真实 Claude/Codex CLI 联调 |
| **Step 2** | [plugins/memory/](../host/plugins/memory/index.mjs)（含 [agent.mjs](../host/plugins/memory/agent.mjs)）、[plugins/memory-workspace/](../host/plugins/memory-workspace/index.mjs)（含 [pack.mjs](../host/plugins/memory-workspace/pack.mjs)）、[plugins/persona-whale/](../host/plugins/persona-whale/index.mjs)、[plugins/persistent-agent/](../host/plugins/persistent-agent/index.mjs)；[life.mjs](../host/life.mjs) 已抽离重复实现并补齐 `/whale/hyperagent/inbound` 与 `/whale/workers/:id/*` 桥接路由 | [tests/memory-persistent.test.mjs](../tests/memory-persistent.test.mjs) 已完成工作事实、偏好/经历检索、夜间 Sessionless Dreaming、静音/动作槽位、压缩重建、Worker 阻塞回传与无 `[wg]` Sessionless 检查单测；隔离 `DSH_HOME` 下实机宿主启动零警告激活全部插件 | 在隔离 `DSH_HOME` / `WHALE_HOME` 完成完整真实模型长程对话与真窗口交互回归 |
| **Step 3** | [protocol/envelope.mjs](../host/protocol/envelope.mjs)、[gateway/outbox.mjs](../host/gateway/outbox.mjs)、[gateway/index.mjs](../host/gateway/index.mjs)（含 CLI 默认桌面/Web 通道、`/gateway/cron`、`/gateway/events`、`/gateway/tasks/progress`）、[gateway/bridges.mjs](../host/gateway/bridges.mjs)（`createDiscoveryBridge`）、[gateway/adapters/client-desktop.mjs](../host/gateway/adapters/client-desktop.mjs)、[gateway/adapters/client-web.mjs](../host/gateway/adapters/client-web.mjs)、[gateway/adapters/channel-im.mjs](../host/gateway/adapters/channel-im.mjs)；[desktop/pet/pet.py](../desktop/pet/archive/pet.py) 已支持 `WHALE_GATEWAY_URL`/`gateway.json`、`WHALE_HOME` 回退与本地回环绕过代理 | [tests/gateway.test.mjs](../tests/gateway.test.mjs) 已完成能力降级、全局幂等去重、安静时段门控、双路径路由、Cron/E2A/进度回传、`ui.json` 自动桥接、独立 CLI 子进程启停与跨层零越界导入审计 | `dsh-im` 真实群聊/私聊联调与 Trigger 自动调度 Runner |
| **Task 与自扩展** | [plugins/task/](../host/plugins/task/index.mjs)（Issue/PR 模型，支持可选 `workspaceDir`、`requiredCapabilities`、`runIds`、`handoffSummary` 与 [agent.mjs](../host/plugins/task/agent.mjs) 工具）、[protocol/extension.mjs](../host/protocol/extension.mjs)、[plugins/extensions/](../host/plugins/extensions/index.mjs)（含 [agent.mjs](../host/plugins/extensions/agent.mjs)：`capability_register` / `trigger_register` / `worker_driver_register`） | [tests/worker-plugins.test.mjs](../tests/worker-plugins.test.mjs) 已完成 Task 与多 Worker `runIds` 接力、`workspaceDir` 继承、能力简报注入及 `52/52` 全量单测；隔离 `dsh --dump-config` 合并无诊断 | 按需补充 `broker` 远端能力代理与 Trigger 自动调度器 |
| **组 D 扩展** | [plugins/swarm/](../host/plugins/swarm/index.mjs)（含 [agent.mjs](../host/plugins/swarm/agent.mjs)）、[plugins/rsi/](../host/plugins/rsi/index.mjs)（含 [agent.mjs](../host/plugins/rsi/agent.mjs)，按用户要求暂保持接口搁置） | [tests/swarm-rsi.test.mjs](../tests/swarm-rsi.test.mjs) 已完成异构 Worker 顺序流水线（`codex -> claude`）、并行 `fanOut`、候选改进与长期记忆回写单测 | 结合真实模型与真实任务轨迹做端到端评估 |

---

## 7. 非本阶段覆盖与验证边界

- 本文档记录目标分层、插件契约与当前仓库模块化落地状态；尚未触碰任何真实用户内容家或运行 `./verify.sh`、`scripts/deploy.sh`、`scripts/release.sh`。
- 后续端到端实施与验证时，须继续严格遵守 [仓库规则](../AGENTS.md)：使用隔离的 `DSH_HOME`、`WHALE_HOME`、`WHALE_DATA`、`WHALE_LOG` 与随机端口，不触碰真实用户内容家与在线服务。
