# 工具底座与能力边界规格（Tools Spec）

> 本文件定义 `HyperAgent` 的精确工具契约：`dsh` 原生复用边界、薄适配层、`whale-girl-bot` 独有工具的入参/出参规格、权限审批接入与旧工具废弃清单。
> 术语口径见 [术语表](../GLOSSARY.md)；上下文与静默契约见 [上下文协议与通道路由](context-and-channels.md)。

---

## 1. 三层能力边界

能力扩展严格遵循 **`Tool`（固定底座）→ `Skill`（`SKILL.md` 做法说明书）→ `Connector`（MCP / 外部服务接入）** 分层；`HyperAgent` 通过编写 `Skill` 与配置 `Connector` 扩展能力，不动态造新 `Tool`。

| 层级 | 能力域 | 归属与实现方式 | 说明 |
|---|---|---|---|
| **1. 直接复用 `dsh` 原生** | 文件 / 笔记读写 / 终端 / 网页 / 会话检索 / 待办 | `dsh-tool-fs`、`dsh-tool-bash`、`dsh-tool-web`、`dsh-tool-session-query`、`dsh-tool-todo` | 零重复造轮子；笔记库直接通过 `dsh-tool-fs` 在约定笔记目录读写，不再单造 `notes_*` 工具 |
| | 定时调度底座 | `dsh-schedule`（`ctx.schedule` 服务） | 底层时区、持久化、防并发与投递确认完全复用原生引擎；上层由 `plugins/goal` 提供 `schedule_*` 6 个平铺动词并强制 `goal_id` 归属，不暴露无归属裸定时工具 |
| | MCP 连接器 | `dsh-mcp-client` + `dsh-mcp-manager` | 取代自建 `capability_register` |
| | 技能加载 | `dsh-skill-filesystem` + `dsh-tool-skill` | 系统只读技能与用户自定义技能均以 `SKILL.md` 存储，支持 `active / disabled` 与回滚 |
| | 权限审批底座 | `dsh-user-approval`（`ctx.approval` seam）+ `dsh-permission-presets` | 桌面主窗口与飞书卡片注册为 `approval/request` answerer，取代自建 `ConfirmationGate` |
| **2. 统一抽象执行层** | `Worker` | 唯一一套 `worker_*` 5 动作接口 | 统一抽象所有后台执行体（`dsh-subagent`、`claude`、`codex` 等均为平等驱动，不同时向模型暴露 `dsh-tool-subagent` 与 `worker_*` 两套重叠工具），与 `Goal` 零 API 耦合 |
| **3. `whale-girl-bot` 独有核心（4 组）** | 长期目标与定时 | `goal_*`（5 动作）+ `schedule_*`（6 动作） | 唯一的跨对话持久化管理原子（2 态 + 1 层嵌套 + 本机路径解耦 + 强制归属定时） |
| | 记忆 | `memory_*`（5 动作，独立插件 `plugins/memory`） | 封装个人记忆存储与权限边界；L1 `MEMORY.md`（<300 行热缓存全量注入）+ L2 归档目录 + 极薄 CRUD 工具，底层可无痛演进 |
| | 跨通道发送 | `channel` 工具组 | 仅用于显式跨通道发送；常规对话回复不调用 |
| | 静默收口 | `nothing_to_do`、`skip_reply` | 零参数静默结束当前回合 |

> **明确不接入**：`dsh-tool-ask-user`（缺少关键信息时直接用自然文字提问，不强绑结构化问答卡片）。

---

## 2. `whale-girl-bot` 独有工具精确规格

### 2.1 `memory`（独立 Cordis 插件，三级存储 + 极薄 CRUD）

- **插件独占存储与权限封装**：由独立插件 `plugins/memory/` 管理固定存储根目录（位于 `WHALE_HOME/memory/`），屏蔽底层绝对路径与文件权限边界；所有记忆操作统一通过薄工具完成，未来从纯 Markdown 演进为 SQLite/向量索引时，外部与 Prompt 契约保持兼容。
- **三级存储结构**：
  - **L1（Hot Cache）**：`MEMORY.md` —— 高频、核心的长期偏好、规则、稳定事实与 L2 索引指针；**每轮全量注入上下文（不做静默截断）**，通过写入反馈与整理规则约束体量保持在 **`< 300` 行**。
  - **L2（Cold Archive）**：`memory/*.md`（按主题或日期下沉的专题/归档文件）—— 不自动注入上下文；当 `MEMORY.md` 接近 300 行时，将低频细节下沉到 L2，在 `MEMORY.md` 中只留一行摘要或路径指针；需要时通过工具检索/读取。
  - **L3（Ground Truth）**：底层工作窗的原始对话记录（Transcript），由 `dsh` 留存，需要追溯原话时直接复用 `dsh-tool-session-query`。
- **与工作窗换新联动**：插件对外提供 `ctx.memory.flush()` 服务接口；当宿主准备丢弃旧工作窗、开启干净新工作窗前触发静默落盘，将本窗口值得长期保留的信息精炼写入 L1/L2（不存放任务进度，任务进度归 `Goal`）。

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `memory_list` | 无参数 | `{ hot: { path: 'MEMORY.md', lines: number }, archive: Array<{ path: string, lines: number, updated_at: string }> }` | 列出 L1 行数与全部 L2 归档文件清单，避免重复创建碎片文件。 |
| `memory_read` | `path`: `string`（必填，相对插件根目录，如 `'MEMORY.md'` 或 `'topics/work.md'`）<br>`from`: `number`（可选，1 起始行号）<br>`lines`: `number`（可选，读取行数） | `{ path: string, total_lines: number, from: number, content: string }` | 按路径或行窗口读取记忆原文（插件层校验路径沙箱，拒绝越界路径）。 |
| `memory_write` | `path`: `string`（必填，相对插件根目录）<br>`content`: `string`（必填）<br>`mode`: `'replace' \| 'append'`（可选，默认 `'replace'`） | `{ path: string, line_count: number, warning?: string }` | 原子写入/追加 L1 或 L2；写入 `MEMORY.md` 后若 `line_count >= 300`，返回 `warning` 提示将低频细节下沉至 L2（不静默截断）。 |
| `memory_search` | `queries`: `string[]`（必填，1–3 项关键词或短语）<br>`limit`: `number`（可选，默认 `10`） | `{ hits: Array<{ path: string, line: number, snippet: string }> }` | 跨 L1 与 L2 检索；v1 为纯文本/关键词检索，后续可在插件内部无痛升级为混合索引。 |
| `memory_delete` | `path`: `string`（必填，相对路径） | `{ path: string, deleted: true }` | 删除已过时或已合并的 L2 归档文件；**禁止删除 `MEMORY.md`**。 |

### 2.2 `channel`（显式跨通道发送）

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `channel_list` | 无参数 | `{ channels: Array<{ id: string, kind: 'desktop'\|'im', status: 'online'\|'idle'\|'offline', active: boolean }> }` | 列出已接入通道及其当前在线/活跃态。 |
| `channel_send` | `channel_id`: `string`（必填）<br>`text`: `string`（必填） | `{ delivered: boolean, channel_id: string, message_id?: string }` | **仅用于显式跨通道发送**（如在桌面被要求发一份到飞书）；普通回复直接输出文字，绝不调用此工具。外部通道发送默认走 `ctx.approval` 权限策略。 |

### 2.3 `silence`（静默收口原语）

| 工具名 | 参数 | 返回结构 | 行为边界 |
|---|---|---|---|
| `nothing_to_do` | **无参数** | `{ ok: true, ended: true }` | 后台事件唤醒（定时、钩子、`Worker` 完成）经判断无需打扰用户时调用；立即结束整轮，前台零动静。 |
| `skip_reply` | **无参数** | `{ ok: true, ended: true }` | 用户发来无需回应的礼貌结束语（如“好的”“晚安”）时调用；若用户提问、接受提议或交代做事，禁止调用。 |

### 2.4 `goal`（独立 Cordis 插件服务，唯一的持久化管理原子）

- **插件独占状态机（严禁 Agent 裸写文件）**：由独立插件 `plugins/goal/` 内的协调器管理状态与并发写入，底层落盘结构化数据（可导出只读人类视图），关闭或重开时自动追加一条时间线条目。
- **单轨 2 态 + 1 层嵌套**：不拆分 `tracking` 与 `user_goal`，仅 `active / done` 2 态；支持可选 `parent_id`（最多 1 层子目标，父项必须为顶层 `Goal`；查询父目标时聚合子目标进展，父目标结案时联动清理子目标与定时）。
- **本机路径解耦**：`Goal` 支持显式关联本机任意已有路径（`paths: string[]`，如 `~/Projects/foo`），不强制把用户本机文件搬入插件目录。
- **内置挂载 `dsh-schedule`**：`plugins/goal` 直接声明 `inject = ['schedule']` 进程内调用 `ctx.schedule`（不向模型暴露无归属裸定时工具），所有定时带 `[Event:schedule goal=<slug>]` 前缀投递到唯一 `HyperAgent` 主会话；插件启动时与 `ctx.schedule.catalog()` 对账清理孤儿引用，结案时自动删除名下全部定时。
- **与 `Worker` 权限分层**：`Goal` 处于 `active` 绝不触发标题栏“后台处理中”；`HyperAgent` 拥有全部动作，`Worker` 按需仅开放只读 `goal_get` 与受限追加 `goal_log`（禁止结案与改定时）。

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `goal_create` | `title`: `string`（必填）<br>`description`: `string`（必填，一句话目标）<br>`parent_id`: `string`（可选，仅限顶层 Goal ID）<br>`paths`: `string[]`（可选，关联的本机路径列表） | `{ goal_id: string, slug: string, paths: string[], status: 'active' }` | 建立长期目标或定时归属原子；临时单轮步骤用 `dsh-tool-todo`。 |
| `goal_update` | `goal_id`: `string`（必填）<br>`entry`: `string`（可选，追加一条时间线进展）<br>`current_state`: `string`（可选，刷新一句话现状脉冲）<br>`paths`: `string[]`（可选，更新关联路径）<br>`status`: `'active' \| 'done'`（可选） | `{ goal_id: string, status: 'active' \| 'done', current_state: string }` | 进展走追加 `entry`；状态切换由协调器自动记录变更条目，置为 `done` 时联动清理名下所有 `schedule_ids`。 |
| `goal_list` | `status`: `'active' \| 'done' \| 'all'`（可选，默认 `'active'`） | `{ goals: Array<{ goal_id, parent_id?, slug, title, status, current_state, schedule_count, paths, updated_at }> }` | 压缩或恢复上下文后一眼盘点全部进行中目标。 |
| `goal_get` | `goal_id`: `string`（必填） | `{ goal_id, parent_id?, slug, title, description, status, current_state, paths, schedules: ScheduleSummary[], children?: GoalSummary[], entries: Array<{ id, at, author, text }> }` | 读取完整时间线、关联路径、子目标与名下定时（`Worker` 可只读调用）。 |
| `goal_log` | `goal_id`: `string`（必填）<br>`entry`: `string`（必填）<br>`current_state`: `string`（可选） | `{ goal_id: string, entry_id: string }` | 专供受控 `Worker` 串行追加进展条目，标记 `author: 'worker'`，无权结案或改定时。 |

#### 归属定时工具（`schedule_*`，由 `plugins/goal` 基于 `ctx.schedule` 提供，仅 `HyperAgent` 可调用）

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `schedule_create` | `goal_id`: `string`（必填）<br>`title`: `string`（必填）<br>`rrule`: `string`（必填，支持 `rrule` 或标准 `cron`）<br>`instruction`: `string`（必填） | `{ schedule_id, goal_id, status: 'active', next_run_at }` | 强制归属 `Goal`，底层调 `ctx.schedule.create`，自动附 `[Event:schedule goal=<slug>]` 前缀投递主会话。 |
| `schedule_list` | `goal_id`: `string`（可选，不传列全部）<br>`status`: `'active' \| 'paused' \| 'all'`（可选，默认 `'active'`） | `{ schedules: Array<{ schedule_id, goal_id, title, rrule, status, next_run_at, last_delivery? }> }` | 全局或按 Goal 列出定时摘要。 |
| `schedule_view` | `schedule_id`: `string`（必填） | `{ schedule_id, goal_id, title, rrule, status, instruction, next_run_at, deliveries: DeliveryRecord[] }` | 读取完整指令与最近 10 条执行/投递历史（修改前先读）。 |
| `schedule_update` | `schedule_id`: `string`（必填）<br>`title`: `string`（可选）<br>`rrule`: `string`（可选）<br>`instruction`: `string`（可选）<br>`paused`: `boolean`（可选） | `{ schedule_id, status: 'active' \| 'paused', next_run_at? }` | 修改排程规则、指令内容或暂停/恢复，同步 `ctx.schedule`。 |
| `schedule_delete` | `schedule_id`: `string`（必填） | `{ schedule_id, deleted: true }` | 彻底删除定时并从归属 `Goal` 移除引用。 |
| `schedule_run` | `schedule_id`: `string`（必填） | `{ schedule_id, triggered: true }` | 立即手动执行一次（复用 `ctx.schedule.run`）。 |

---

## 3. 统一抽象执行层：`worker` 精确规格

所有后台执行体（无论底层由 `dsh-subagent`、`claude`、`codex` 或其他驱动实现）均通过**唯一一套** `worker_*` 5 动作接口暴露给 `HyperAgent`，不同时暴露 `dsh-tool-subagent` 避免概念与调用重叠（暂时移除 `work_adopt` 外部会话接管）：

- **运行时自动回传**：`Worker` 跑完后，运行时自动把带时间戳的结果摘要作为 `event` 层（`developer`）消息注入主助手上下文（超长产出落盘并附路径，用 `dsh-tool-fs` 读取），不需要子执行体调回传工具，也不需要专门的 `worker_read`。
- **降权执行身位**：`Worker` 看不到主助手专属的 `worker_*`、`goal_*`、`memory_write`、`channel_*` 与前台/身份层工具。

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `worker_spawn` | `prompt`: `string`（必填，自包含自然语言任务书：目标 + 输入/输出路径 + Why 与反例）<br>`driver`: `string`（可选，省略走默认驱动）<br>`workspace`: `string`（可选，工作目录） | `{ worker_id: string, status: 'running', owner: OwnerRef }` | 异步派发，不阻塞对话；完成后结果通过 `event` 层自动送回，进程与资源由运行时自动释放，禁止轮询。 |
| `worker_send` | `worker_id`: `string`（必填）<br>`message`: `string`（必填）<br>`interrupt`: `boolean`（可选，默认 `false`） | `{ accepted: boolean, worker_id: string }` | 异步追加指示；`interrupt: true` 时先打断当前步骤再执行新指示，取代旧 `steer / followup / queue` 枚举。 |
| `worker_list` | `limit`: `number`（可选，默认 `20`） | `{ active: WorkerSummary[], recent: WorkerSummary[] }` | 返回归一化 4 态（只读查看，不是通信手段）；仅按需查一次，禁止循环轮询。 |
| `worker_resume` | `worker_id`: `string`（必填） | `{ worker_id: string, status: 'running' }` | 从断点恢复 `interrupted` 状态的 `Worker`；已完成或已停止的不可恢复。 |
| `worker_stop` | `worker_id`: `string`（必填） | `{ worker_id: string, status: 'interrupted' }` | 仅用于强制中止仍在 `running` 的 `Worker`（急刹车）；已完成任务由运行时自动释放，无需手动调用。改方向用 `worker_send(interrupt=true)`。走 `ctx.approval` 权限策略。 |

### `WorkerSummary` 归一化结构

```json
{
  "worker_id": "wrk_01...",
  "driver": "codex",
  "owner": { "kind": "chat | trigger", "ref": "desktop | cron:daily-news" },
  "status": "running | done | interrupted | failed",
  "seen_status": "unseen | seen",
  "created_at": "2026-11-26T06:00:00Z",
  "completed_at": null,
  "prompt_preview": "一句话任务摘要",
  "result_preview": "一句话结果摘要（未完成时为 null）"
}
```

---

## 4. 旧工具废弃与迁移映射

| 旧工具 | 处置 | 替代去向 |
|---|---|---|
| `work_start / work_send / work_read / work_update / work_stop / work_list` | **废弃** | 收敛为唯一一套 5 动作 `worker_*` |
| `work_adopt` | **暂时移除** | 待后续明确需要时再评估 |
| `note` | **废弃** | 笔记库直接复用 `dsh-tool-fs` 在约定目录读写 |
| `deliver` | **废弃** | 移除重型交付卡与复跑评审，结果由 `HyperAgent` 直接向用户说明 |
| `promise` | **废弃** | 一次性提醒与周期检查统一走 `dsh-tool-schedule` |
| `housekeeping` | **废弃** | 改为 `dsh-tool-schedule` + `SKILL.md` 组合实现 |
| `ask_user` | **废弃** | 直接用自然语言提问 |
| `send_message` | **替换** | 统一为 `channel_send` |
| `issue_create / issue_update / issue_list / issue_comment / issue_promise / issue_withdraw_promise` | **废弃** | 不再维护重型工单表 |
| `capability_register / trigger_register / worker_driver_register / extension_*` | **废弃** | 分别回归 `dsh-mcp-*`、`dsh-tool-schedule` 与配置/Skill |
| `remember / recall / note_today` | **收敛** | 统一为独立插件 `plugins/memory` 的 5 个极薄工具（`memory_list / memory_read / memory_write / memory_search / memory_delete`） |

---

## 5. System Prompt 行为铁律（以提示词替代重型代码防御）

1. **委派纪律**：委派前对模糊或高自由度任务用 1~2 句对齐意图；委派时必须传入 `Why + 反例`；派发后简短确认并结束回合，绝不循环轮询 `worker_list` 或编造进度。
2. **改方向 vs 终止**：不因执行慢就 `worker_stop`；改需求用 `worker_send(interrupt=true)`；不可逆操作在结果未知时绝不重复执行。
3. **定时授权边界**：用户同意一次性的事只建 1 个一次性任务；改为周期性必须另行确认日程。修改定时任务前先 `view`，完整修改后更新同一个 ID。
4. **防打扰筛选**：后台事件唤醒时，用户显式要求的结果必报；非显式请求的巡检，仅当存在实质新变化且值得打断时开口，否则调用 `nothing_to_do()` 静默结束。
