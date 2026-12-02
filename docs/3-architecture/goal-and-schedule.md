# 目标与归属定时规格（`plugins/goal`）

> 本文件定义独立 Cordis 插件 `plugins/goal/` 的状态机、数据边界、`goal_*`（5 动作）与归属 `schedule_*`（4 动作）工具契约。
> 术语口径见 [术语表](../GLOSSARY.md)；全局工具总览见 [工具底座与能力边界规格](tools-spec.md)。

---

## 1. 核心架构原则

- **插件独占状态机（严禁 Agent 裸写文件）**：由独立 Cordis 插件 `plugins/goal/` 内的协调器管理状态与并发写入，底层落盘结构化数据（位于隔离的 `<DSH_HOME>` 插件数据目录，可导出只读人类视图）；打开、关闭或重开时协调器自动追加一条时间线条目。
- **单轨 2 态 + 最多 1 层嵌套**：不拆分 `tracking` 与 `user_goal`，仅 `active / done` 2 态；拥有活跃定时的目标在界面层自然归类为「例行」，无需引入第三种实体。支持可选 `parent_id`（父项必须为顶层 `Goal`，严禁递归多层树；查询父目标时聚合子目标进展，父目标结案时联动完结子目标并暂停其名下定时）。
- **所有状态切换严格可逆（暂停而非删除）**：
  - `Goal` 结案（`status: 'done'`）时，**不删除**名下定时，而是将原本活跃的定时置为暂停（`active: false`），并在 `paused_by_done_schedule_ids` 中记录被本次结案暂停的 ID，`schedule_ids` 保持不变；
  - `Goal` 重开（`status: 'done' -> 'active'`）时，仅自动恢复 `paused_by_done_schedule_ids` 中仍在名下的定时（`active: true`）；此前由用户手动暂停的定时保持暂停；
  - 彻底删除定时只能通过显式 `schedule_edit(action: 'delete')` 或界面二次确认执行。
- **本机路径与产出引用解耦**：`Goal` 支持显式关联本机任意已有路径（`paths: string[]`，如 `~/Projects/foo`），不强制搬运文件；时间线条目可附带可选产出定位（对话消息 ID 或本机文件路径），实现一跳回溯原文或系统打开。
- **内置挂载 `dsh-schedule`（禁止裸定时）**：`plugins/goal` 直接声明 `inject = ['schedule']`，进程内调用 `ctx.schedule`（不向模型暴露无归属的裸 `dsh-tool-schedule`）。
  - 所有定时创建时强制绑定 `goal_id`，`target.sessionId` 默认指向当前会话（接入 `ctx.head` 时取 `currentSessionId`），并监听 Cordis `head/rotated` 事件在换窗时自动将活跃定时批量重绑至新 `HEAD`；
  - 插件启动时与 `ctx.schedule.catalog()` 对账，自动清理孤儿引用（同步清理 `schedule_ids` 与 `paused_by_done_schedule_ids`）。
- **与 `Worker` 权限分层**：`Goal` 处于 `active` 绝不触发标题栏“后台在做”；`HyperAgent` 拥有全部动作，`Worker` 按需仅开放只读 `goal_get` 与受限追加 `goal_log`（禁止结案与改定时）。

---

## 2. `goal_*` 工具精确规格（5 动作）

> 标识符解析遵循 [AX 准则](agent-experience.md)：所有目标 `id`（含 `parent` / `goal`）均支持**完整 ID、唯一前缀或 `slug` 匹配**。

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `goal_create` | `title`: `string`（必填）<br>`description`: `string`（必填，一句话目标）<br>`parent`: `string`（可选，顶层 Goal 的 ID/前缀/slug）<br>`paths`: `string[]`（可选，关联的本机路径列表） | `{ goal_id: string, slug: string, paths: string[], status: 'active' }` | 建立长期目标或定时归属原子；临时单轮步骤用 `dsh-tool-todo`。 |
| `goal_update` | `id`: `string`（必填，Goal ID/前缀/slug）<br>`entry`: `string`（可选，追加一条时间线进展）<br>`current_state`: `string`（可选，刷新一句话现状脉冲）<br>`paths`: `string[]`（可选，更新关联路径）<br>`status`: `'active' \| 'done'`（可选） | `{ goal_id: string, status: 'active' \| 'done', current_state: string }` | 进展走追加 `entry`；状态切换由协调器自动记录变更条目，置为 `done` 时暂停名下活跃定时（不删除），重开为 `active` 时自动恢复因结案暂停的定时。 |
| `goal_list` | `status`: `'active' \| 'done' \| 'all'`（可选，默认 `'active'`） | `{ goals: Array<{ goal_id, parent_id?, slug, title, status, current_state, schedule_count, paths, updated_at }> }` | 换窗或恢复上下文后一眼盘点全部进行中目标。 |
| `goal_get` | `id`: `string`（必填，Goal ID/前缀/slug） | `{ goal_id, parent_id?, slug, title, description, status, current_state, paths, schedules: ScheduleSummary[], children?: GoalSummary[], entries: Array<{ id, at, author, text }> }` | 读取完整时间线、关联路径、子目标与名下定时（`Worker` 可只读调用）。 |
| `goal_log` | `id`: `string`（必填，Goal ID/前缀/slug）<br>`entry`: `string`（必填）<br>`current_state`: `string`（可选） | `{ goal_id: string, entry_id: string }` | 专供受控 `Worker` 串行追加进展条目，标记 `author: 'worker'`，无权结案或改定时。 |

---

## 3. 归属定时工具规格（`schedule_*`，4 动作，对齐 `dsh-tool-schedule` 官方命名）

由 `plugins/goal` 基于 `ctx.schedule` 薄封装提供（不挂载无归属的裸 `dsh-tool-schedule`），强制绑定目标并由系统自动托管 `target`（绑定当前 `HEAD`）；`schedule_view` / `schedule_edit` 的 `id` 支持唯一前缀匹配：

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `schedule_create` | `goal`: `string`（必填，归属目标 ID/前缀/slug）<br>`title`: `string`（必填）<br>`rrule`: `string`（必填，标准 `rrule` 格式）<br>`prompt`: `string`（必填，触发时投递的指令） | `{ id, goal_id, active: true, next_run_at, updatedAt }` | 强制归属 `Goal`，底层调 `ctx.schedule.create`，`target` 自动绑定当前 `HEAD`。 |
| `schedule_list` | `goal`: `string`（可选，目标 ID/前缀/slug；省略列全部）<br>`active`: `boolean`（可选） | `{ schedules: Array<{ id, goal_id, title, rrule, active, next_run_at, last_delivery?, updatedAt }> }` | 全局或按 `Goal` 列出定时摘要。 |
| `schedule_view` | `id`: `string`（必填，Schedule ID 或唯一前缀） | `{ id, goal_id, title, rrule, prompt, active, next_run_at, deliveries: DeliveryRecord[], updatedAt }` | 读取完整指令、投递历史与 `updatedAt`（修改前先查）。 |
| `schedule_edit` | `id`: `string`（必填，Schedule ID 或唯一前缀）<br>`action`: `'update' \| 'delete'`（必填）<br>`title` / `prompt` / `rrule` / `active`: 可选（仅 `update`）<br>`expectedUpdatedAt`: `string`（可选，乐观锁） | `{ id, action, active?, deleted?, updatedAt? }` | 统一处理修改、暂停/恢复（`active: false/true`）与彻底删除（`action: 'delete'`，并从归属 `Goal` 移除引用）。 |

---

## 4. 产物交付通道规格（`artifact_deliver`，1 动作）

长报告、每日快讯、调研总结或代码方案应先写成 Markdown/文件落盘，再通过 `artifact_deliver` 正式交付给用户——对话流保持 1–2 句短评 + 结构化产物卡片，同时归档到对应 `Goal` 与近期产物清单，支持应用内阅读与跨轮追溯：

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `artifact_deliver` | `path`: `string`（必填，已落盘的本机文件路径）<br>`title`: `string`（可选，展示标题，默认取文件名）<br>`summary`: `string`（可选，一句话摘要）<br>`goal`: `string`（可选，归属目标 ID/前缀/slug） | `{ artifact_id, path, title, summary?, goal_id?, size, created_at }` | 校验文件存在后持久化登记；若指定 `goal`，归入 `Goal.artifacts` 并追加一条时间线；同步发射 `artifact/delivered` 事件向活跃通道推送产物卡片。读取内容仅开放已登记路径白名单（`/whale/artifacts/read`）。 |
