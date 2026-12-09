# DSH 后台调试面架构（`Whale Runtime` & `Event Stream`）

> 所属层：技术架构（`3-architecture/`）。本文件定义挂载在 DSH 原生 Web 后台的两个调试扩展面、统一跨端事件流（`DebugEventBus`）与 `/whale-debug/*` 控制面契约。

---

## 1. 设计原则与边界

1. **绝不重复 DSH 原生能力**：
   - 会话列表与正在运行的内置 `Worker` 子会话由 DSH 左侧 Session 树原生展示；
   - System Prompt、工具调用、思考流与 Token 用量由 DSH 原生 `Trajectory` 页签展示；
   - 定时任务管理由 DSH 原生左侧 `Automation tasks` 展示。
2. **按功能域聚合，每域自带「数据面 + 控制面」**：
   - 不将“查看数据”和“触发动作”拆到两处；每个功能域内同屏呈现内部运行参数/当前状态（数据面）与即时操作按钮（控制面）。
3. **单一数据源**：
   - 所有数据面直接读取真实运行时服务（`ctx.head`、`ctx.memoryCqrs`、`ctx.routines`、`ctx.whaleGoals`、`ctx.sandboxPolicy`、`Gateway`），不维护第二套假状态。
4. **仅限本地后台访问**：
   - `/whale-debug/*` 挂载在 `ctx.webserver` 同源前缀下，仅接受回环地址（`127.0.0.1` / `::1`）；所有写操作（`POST`）强制校验自定义请求头 `x-whale-debug: 1` 或 `x-whale-secret`，防止跨站 CSRF；绝不向模型工具面暴露。

---

## 2. DSH 原生双槽位分工

| DSH 官方扩展点 | 挂载名称 | 职责 |
|---|---|---|
| **右侧停靠栏**（`ctx.sidebarRightTabs.register` + `sidebar.right.pane.tab`） | `Events` | **跨端可视化事件流调试器**：复刻 `Trajectory` 紧凑工具栏，与左侧 `Chat` / `Trajectory` 并排，汇总渲染 **Host + Gateway + Client/Pet** 三端结构化事件（单行搜索 + 来源/域下拉过滤 + Pause/Clear，高密度日志行点击展开 JSON payload）。 |
| **左侧栏全局入口**（`ctx.slots.register('sidebar.panellist')` + `main`） | `Whale Runtime` | **分功能域控制台（数据面 + 控制面）**：复刻 `Automation tasks` 的 `960px` 居中流式布局、线性 SVG 图标与下划线 Tab，100% 复用 DSH 原生 `--dsw-alias-*` CSS Token，分 4 个功能域查看结构化参数并一键触发后台动作。 |

不占用 Session 顶部页签（`Chat | Trajectory`），避免与对话主视窗争抢空间。

---

## 3. `Whale Runtime` 四个功能域（数据面 + 控制面）

| 功能域 Tab | 数据面（内部参数与当前状态） | 控制面（即时动作） |
|---|---|---|
| **Memory** | `MEMORY.md` 行数（`xx / 300`）与可编辑正文、`notes/<date>.md` 与 `topics/*.md` 左右分栏预览、`memory:capture` / `memory:semantic` 最近执行记录 | 【在线编辑保存 `MEMORY.md`】、【快速追加 Daily Note】、【立即运行 `memory:capture`】、【立即运行 `memory:semantic`】 |
| **HEAD & Routines** | 当前 HEAD Session ID、换窗参数（Idle `4h` / Token `50k` / 日界 `04:00`）、轮转历史链、已注册 Routines 状态列表 | 【一键跳转打开当前 HEAD 会话】、【立即换窗（`head.rotate`）】、【单行触发指定 Routine】 |
| **Goals & Sandbox** | 已向当前 HEAD `sandboxPolicy` 放行的目录列表、活跃 Goal 列表（标题、路径标签、关联定时任务数） | 【新建 Goal 并即时放行目录】、【标记 Goal Done（级联清理定时）】 |
| **Gateway & Surfaces** | Gateway 在线状态、已注册通道、当前 `presence` 状态、当前挂起审批单列表 | 【发送测试审批卡】、【就地批准 / 拒绝挂起审批】、【自定义心情/文案发送桌宠 Cue】、【模拟桌宠交互（`pet/poke`）】 |

### 3.1 插件自注册调试面（`ctx.debugRegistry` · 数据驱动扩展点）

为避免每新增一个 Cordis 插件就硬编码修改 `debug-http.mjs` 与 `client.js`，`plugins/debug-registry` 提供极薄的 `ctx.debugRegistry` 服务，由各领域插件自行注册调试面板（如 `feed`、`learning`、`dream`、`vault`）：

```ts
interface DebugPanelSpec {
  id: string                        // 唯一分区 id，如 'feed' | 'learning' | 'dream'
  title: string                     // 调试面 Tab 显示名
  order?: number                    // 排序权重（默认 100）
  routinePrefix?: string            // 自动按前缀过滤并展示该域 Routine Runs 台账（如 'learning:' / 'dream:'）
  snapshot: () => {
    /** 顶部主文档区（可选，支持在线查看/保存，如 SELF.md） */
    editor?: { title: string; meta?: string; content: string; saveAction?: string; readOnly?: boolean }
    /** 左右分栏内容浏览器（如 Drafts / Dreams / Feed Entries） */
    browser?: { title: string; empty?: string; items: Array<{ key: string; label: string; meta?: string; content: string }> }
    /** 其余只读元数据（仅当未提供 editor/browser 时作兜底展示） */
    [key: string]: unknown
  } | Promise<Record<string, unknown>>
  actions?: Array<{
    id: string                      // 全局唯一动作 id（真实触发优先走 routine.run，如 Run review / Run reflect）
    label: string                   // 标准按钮文案，如 'Run review' / 'Run reflect'
    params?: Array<{ name: string; label?: string; type?: 'string' | 'boolean'; default?: unknown }>
    run: (params: Record<string, unknown>) => unknown | Promise<unknown>
  }>
}
```

- `Whale Runtime` 使用统一的 3 原语渲染器呈现所有 `panels`（与 `Memory` 面板保持一致的视觉和可观察度）：**主文档/动作栏** → **左右分栏原文浏览器** → **本域 `Routine Runs` 执行台账**。
- `ctx.debugRegistry.emit({ domain, event, level?, summary, data? })` 直接汇入统一 `DebugEventBus`（右侧 `Events` 实时流），插件无需直接持有 `debugBus`。

---

## 4. 统一跨端事件流（`DebugEventBus`）

- **存储形态**：纯内存环形缓冲（默认保留最近 `500` 条，不写盘、不污染用户数据目录）。
- **标准事件结构**：
  ```json
  {
    "seq": 42,
    "at": "2026-11-28T11:30:00.123Z",
    "source": "host | gateway | client",
    "domain": "head | memory | routine | worker | goal | approval | gateway | pet",
    "event": "routine:completed",
    "level": "info | warn | error",
    "summary": "memory:capture -> ok (+1 note, MEMORY.md 48 lines)",
    "data": {}
  }
  ```
- **三端采集路径**：
  - **Host**：`host/life.mjs` 订阅 `head/rotated`、`worker/completed`、`approval/request` 及 `routines` / `goal` / `memory` 关键节点直接 `debugBus.push(...)`。
  - **Gateway & Client/Pet**：Gateway 在处理 `inbound`、`outbound`、SSE 建连/断连、`approval_request/resolved`、`body/interaction`、`pet/cue` 时通过内部桥接异步上报 `POST /whale/debug/event`（best-effort，绝不阻塞主业务）。

---

## 5. HTTP / SSE 调试接口契约（`/whale-debug/*`）

| 端点 | 方法 | 作用 |
|---|---|---|
| `/whale-debug/state` | `GET` | 返回 4 个核心功能域快照，以及所有经 `ctx.debugRegistry` 自注册的 `panels`（含 `id`、`title`、`actions` 元数据与实时 `snapshot`） |
| `/whale-debug/events` | `GET` | SSE 实时事件流（首帧推送环形缓冲历史快照 `event: snapshot`，后续增量推送 `event: debug_event`） |
| `/whale-debug/events/clear` | `POST` | 清空内存事件缓冲 |
| `/whale-debug/action` | `POST` | 执行核心控制面动作，或自动路由分发至 `ctx.debugRegistry` 中插件注册的自定义动作 |
| `/whale/debug/event` | `POST` | （仅限 `uiServer` + `x-whale-secret`）供 Gateway 进程推送跨进程事件进入统一事件流 |
