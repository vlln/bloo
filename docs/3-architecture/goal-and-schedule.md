# 目标与归属定时规格（`plugins/goal`）

> 本文件定义独立 Cordis 插件 `plugins/goal/` 的状态机、数据边界、`goal_*`（5 动作）与归属 `schedule_*`（6 动作）工具契约。
> 术语口径见 [术语表](../GLOSSARY.md)；全局工具总览见 [工具底座与能力边界规格](tools-spec.md)。

---

## 1. 核心架构原则

- **插件独占状态机（严禁 Agent 裸写文件）**：由独立 Cordis 插件 `plugins/goal/` 内的协调器管理状态与并发写入，底层落盘结构化数据（位于隔离的 `<DSH_HOME>` 插件数据目录，可导出只读人类视图）；打开、关闭或重开时协调器自动追加一条时间线条目。
- **单轨 2 态 + 最多 1 层嵌套**：不拆分 `tracking` 与 `user_goal`，仅 `active / done` 2 态；支持可选 `parent_id`（父项必须为顶层 `Goal`，严禁递归多层树；查询父目标时聚合子目标进展，父目标结案时联动清理子目标与全部定时）。
- **本机路径解耦**：`Goal` 支持显式关联本机任意已有路径（`paths: string[]`，如 `~/Projects/foo`），不强制把用户本机文件搬入插件目录。
- **内置挂载 `dsh-schedule`（禁止裸定时）**：`plugins/goal` 直接声明 `inject = ['schedule']`，进程内调用 `ctx.schedule`（不向模型暴露无归属的裸 `dsh-tool-schedule`）。
  - 所有定时创建时强制绑定 `goal_id`，`target.sessionId` 默认指向当前会话（接入 `ctx.head` 时取 `currentSessionId`），并监听 Cordis `head/rotated` 事件在换窗时自动将活跃定时批量重绑至新 `HEAD`；
  - 插件启动时与 `ctx.schedule.catalog()` 对账，自动清理孤儿引用；
  - `Goal` 结案（`status: 'done'`）时自动删除其名下及子目标名下的全部定时。
- **与 `Worker` 权限分层**：`Goal` 处于 `active` 绝不触发标题栏“后台在做”；`HyperAgent` 拥有全部动作，`Worker` 按需仅开放只读 `goal_get` 与受限追加 `goal_log`（禁止结案与改定时）。

---

## 2. `goal_*` 工具精确规格（5 动作）

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `goal_create` | `title`: `string`（必填）<br>`description`: `string`（必填，一句话目标）<br>`parent_id`: `string`（可选，仅限顶层 Goal ID）<br>`paths`: `string[]`（可选，关联的本机路径列表） | `{ goal_id: string, slug: string, paths: string[], status: 'active' }` | 建立长期目标或定时归属原子；临时单轮步骤用 `dsh-tool-todo`。 |
| `goal_update` | `goal_id`: `string`（必填）<br>`entry`: `string`（可选，追加一条时间线进展）<br>`current_state`: `string`（可选，刷新一句话现状脉冲）<br>`paths`: `string[]`（可选，更新关联路径）<br>`status`: `'active' \| 'done'`（可选） | `{ goal_id: string, status: 'active' \| 'done', current_state: string }` | 进展走追加 `entry`；状态切换由协调器自动记录变更条目，置为 `done` 时联动清理名下所有 `schedule_ids`。 |
| `goal_list` | `status`: `'active' \| 'done' \| 'all'`（可选，默认 `'active'`） | `{ goals: Array<{ goal_id, parent_id?, slug, title, status, current_state, schedule_count, paths, updated_at }> }` | 换窗或恢复上下文后一眼盘点全部进行中目标。 |
| `goal_get` | `goal_id`: `string`（必填） | `{ goal_id, parent_id?, slug, title, description, status, current_state, paths, schedules: ScheduleSummary[], children?: GoalSummary[], entries: Array<{ id, at, author, text }> }` | 读取完整时间线、关联路径、子目标与名下定时（`Worker` 可只读调用）。 |
| `goal_log` | `goal_id`: `string`（必填）<br>`entry`: `string`（必填）<br>`current_state`: `string`（可选） | `{ goal_id: string, entry_id: string }` | 专供受控 `Worker` 串行追加进展条目，标记 `author: 'worker'`，无权结案或改定时。 |

---

## 3. 归属定时工具规格（`schedule_*`，6 动作，仅 `HyperAgent` 可调用）

由 `plugins/goal` 基于 `ctx.schedule` 薄封装提供：

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `schedule_create` | `goal_id`: `string`（必填）<br>`title`: `string`（必填）<br>`rrule`: `string`（必填，支持 `rrule` 或标准 `cron`）<br>`instruction`: `string`（必填） | `{ schedule_id, goal_id, status: 'active', next_run_at }` | 强制归属 `Goal`，底层调 `ctx.schedule.create`，自动附 `[Event:schedule goal=<slug>]` 前缀投递当前 `HEAD` 会话。 |
| `schedule_list` | `goal_id`: `string`（可选，不传列全部）<br>`status`: `'active' \| 'paused' \| 'all'`（可选，默认 `'active'`） | `{ schedules: Array<{ schedule_id, goal_id, title, rrule, status, next_run_at, last_delivery? }> }` | 全局或按 `Goal` 列出定时摘要。 |
| `schedule_view` | `schedule_id`: `string`（必填） | `{ schedule_id, goal_id, title, rrule, status, instruction, next_run_at, deliveries: DeliveryRecord[] }` | 读取完整指令与最近 10 条执行/投递历史（修改前先读）。 |
| `schedule_update` | `schedule_id`: `string`（必填）<br>`title`: `string`（可选）<br>`rrule`: `string`（可选）<br>`instruction`: `string`（可选）<br>`paused`: `boolean`（可选） | `{ schedule_id, status: 'active' \| 'paused', next_run_at? }` | 修改排程规则、指令内容或暂停/恢复，同步 `ctx.schedule`。 |
| `schedule_delete` | `schedule_id`: `string`（必填） | `{ schedule_id, deleted: true }` | 彻底删除定时并从归属 `Goal` 移除引用。 |
| `schedule_run` | `schedule_id`: `string`（必填） | `{ schedule_id, triggered: true }` | 立即手动执行一次（复用 `ctx.schedule.run`）。 |
