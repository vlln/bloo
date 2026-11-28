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
| **右侧停靠栏**（`ctx.sidebarRightTabs.register` + `sidebar.right.pane.tab`） | `🐋 Event Stream` | **跨端可视化事件流调试器**：与左侧 `Chat` / `Trajectory` 并排，汇总渲染 **Host + Gateway + Client/Pet** 三端结构化事件（来源过滤、域过滤、关键词搜索、暂停/清屏、点击展开完整 JSON payload）。 |
| **左侧栏全局入口**（`ctx.slots.register('sidebar.panellist')` + `main`） | `🐋 Whale Runtime` | **分功能域控制台（数据面 + 控制面）**：全屏分 4 个功能域 Tab，查看内部参数并一键触发后台动作。 |

不占用 Session 顶部页签（`Chat | Trajectory`），避免与对话主视窗争抢空间。

---

## 3. `Whale Runtime` 四个功能域（数据面 + 控制面）

| 功能域 Tab | 数据面（内部参数与当前状态） | 控制面（即时动作） |
|---|---|---|
| **Memory** | `MEMORY.md` 实时全文与行数（`xx / 300`）、`notes/<date>.md` 列表与预览、`topics/*.md` 列表与预览、`memory:capture` / `memory:semantic` 最近执行账本（耗时、`ok` 或 `skipped` 原因） | 【立即运行 `memory:capture`】、【立即运行 `memory:semantic`】 |
| **HEAD & Routines** | 换窗实时参数（空闲时长 vs `4h` 阈值、估算 Token vs `50k` 阈值、`04:00` 跨日边界）、`head.json` 换窗历史链、Routines 单飞锁与最近运行账本 | 【立即换窗（`head.rotate`）】、【触发指定 Routine】 |
| **Goals & Sandbox** | 活跃/已完成 Goal 树、每个 Goal 绑定的 `paths` 与实际已向 `sandboxPolicy` 放行的目录对照、关联 schedule ID 映射 | 【创建测试 Goal（带路径验放行）】、【标记 Goal Done（验级联删定时）】 |
| **Gateway & Surfaces** | 在线通道与具身表面（`desktop` / `desktop:pet` / `feishu`）、当前 `presence` 状态（`coreState / busy / dnd / motionSlot`）、当前挂起审批单 | 【发测试审批卡到桌面】、【发送桌宠动作 Cue】、【模拟桌宠交互（`pet/poke`）】 |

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
| `/whale-debug/state` | `GET` | 返回 4 个功能域的完整实时数据面快照（Memory / HEAD & Routines / Goals & Sandbox / Gateway & Surfaces） |
| `/whale-debug/events` | `GET` | SSE 实时事件流（首帧推送环形缓冲历史快照 `event: snapshot`，后续增量推送 `event: debug_event`） |
| `/whale-debug/events/clear` | `POST` | 清空内存事件缓冲 |
| `/whale-debug/action` | `POST` | 执行控制面动作：`head.rotate`、`routine.run`、`goal.create`、`goal.done`、`approval.test`、`pet.cue`、`pet.interact` |
| `/whale/debug/event` | `POST` | （仅限 `uiServer` + `x-whale-secret`）供 Gateway 进程推送跨进程事件进入统一事件流 |
