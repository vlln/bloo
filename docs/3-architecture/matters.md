# 事项系统架构规格（`plugins/matter`）

> 本文件定义 L1「事项」与独立 Cordis 插件 `plugins/matter/` 的领域模型、纯视图规则、人机双写控制面、底层 `dsh-schedule` 托管同步及 `matter_*`（4 动作）工具契约。
> 术语见 [术语表](../GLOSSARY.md)；应用内地址见 [`whale://` 协议](whale-uri.md)；旧版目标与定时规格见 [goal-and-schedule.md](goal-and-schedule.md)（已由本规格接替，保留作存量迁移与 `artifact_deliver` 参考）。

---

## 1. 核心设计公理

1. **人为主体，鲸鱼娘协同**：「事项」帮助用户管理自己的事情，而不是 Agent 的后台任务表；鲸鱼娘以协作者身份参与记录、拆解、提醒与自动执行。
2. **只有 `To-Do` 可被执行**：系统严格对齐 Things 3 的 4 种 Item（`Area`、`Project`、`Heading`、`To-Do`），其中**只有 `To-Do` 携带执行字段**（`when`、`deadline`、`rrule`、`active`、`prompt`、`notes`、`checklist`、`tags`）。`Area` 与 `Project` 是容器，`Heading` 是项目内的分段线。
3. **唯一父归属 + 固定浅层深度**：深度固定为 `Area → Project → Heading → To-Do → Checklist`：
   - `Area` 不可嵌套 `Area`；
   - `Project` 不可嵌套 `Project`，最多归属 1 个 `Area`（或为空）；
   - `Heading` 只能存在于某个 `Project` 内部，无状态、无日期、无标签；
   - `To-Do` 最多有 1 个父容器（某个 `Project`、某个 `Area`，或为空即未归类）。
4. **视图与归属严格分离**：`今天`、`即将到来`、`全部（随时）`、`已完成（Logbook）` 全是计算视图，不是容器；对象归属只有一份真相。
5. **调度器对人隐身**：周期提醒或 Agent 定时任务本质上是带 `rrule` 与 `prompt` 的 `To-Do`。插件协调器自动将其同步到 `ctx.schedule` 托管触发并监听 `head/rotated` 重绑；前台不再分裂出独立的「定时日程」实体。
6. **人机双写控制面**：用户在桌面端可直接勾选、新建、编辑、启停自动执行；鲸鱼娘通过同一插件状态机读写同一份数据。

---

## 2. 领域模型（4 种 Item）

存储位置：`<DSH_HOME>/matters/matters.json`（由 `plugins/matter` 串行原子写入）。

### 2.1 `Area`（领域 · 长期职责）
判据：**说不出「done 长什么样」的就是 Area**（如「工作」「健康」「信息追踪」）。无终点、不可完成、无日期、无进度，用于容纳 `Project` 与散装 `To-Do`。

```ts
interface Area {
  id: string              // area_<hex>
  title: string
  order: number
  created_at: string
}
```

### 2.2 `Project`（项目 · 有终点的容器）
判据：**说得出「done 长什么样」的就是 Project**。

```ts
type ProjectStatus = 'active' | 'someday' | 'done' | 'canceled'

interface Heading {
  id: string              // hdg_<hex>
  title: string
  order: number
}

interface Project {
  id: string              // prj_<hex>
  slug: string
  title: string
  description: string
  area_id: string | null  // 唯一归属 Area，或 null
  status: ProjectStatus
  paths: string[]         // 关联本机目录（只读引用）
  headings: Heading[]     // 项目内部的分段线
  entries: Array<{ id: string; at: string; author: string; text: string }>
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
}
```
- **进度自动计算**：严格按 `doneCount / (openCount + doneCount)`（不含 `canceled`）计算，0 条待办为 `0`。
- **生命周期可逆**：`Project` 切离 `active`（进入 `someday` / `done` / `canceled`）时自动暂停名下活跃自动化 `To-Do`（记录 `paused_by_project_status`）；恢复 `active` 时仅恢复因此次切换暂停的项。

### 2.3 `To-Do`（事项 · 唯一可执行原子）

```ts
type TodoStatus = 'open' | 'done' | 'canceled'

interface ChecklistItem {
  id: string
  title: string
  done: boolean
}

interface Todo {
  id: string              // td_<hex>
  title: string
  notes: string
  status: TodoStatus
  project_id: string | null
  heading_id: string | null   // 仅当 project_id 非空时有效
  area_id: string | null      // 仅当 project_id 为空时有效
  when: string | null         // 'YYYY-MM-DD' | 'someday' | null
  deadline: string | null     // 'YYYY-MM-DD' | null
  rrule: string | null        // 标准 RRULE（周期事项/提醒）
  active: boolean             // 周期自动化开关
  prompt: string | null       // 到点由鲸鱼娘自动执行/提醒的指令；null 为纯用户待办
  schedule_id?: string | null // 内部托管的 ctx.schedule ID
  next_run_at?: string | null // 由 ctx.schedule 同步
  paused_by_project?: boolean
  checklist: ChecklistItem[]
  tags: string[]
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
}
```

---

## 3. 纯视图与控制面

- **L1 导航**：`⌘3`「事项」，页面复用 `PageShell`。
- **4 个纯视图**：
  - **今天**：`status === 'open'` 且 `when <= 今天`、`deadline === 今天`、或今日将触发的活跃周期 `To-Do`。
  - **即将到来**：`status === 'open'` 且有未来 `when` / `deadline` / `next_run_at` 的 `To-Do`，按时间轴分组。
  - **全部**：活跃 `Project`（`active`）与 `open To-Do`（非 `someday`），顶部未归类与独立例行、下方按 `Area` 列出 `Project`（带进度圆环）与散装 `To-Do`、底部折叠收纳 `某天（Someday）`。
  - **已完成**：`done` / `canceled` 的 `To-Do` 与 `Project`（Logbook），按结束日期归档。
- **人机双写交互**：
  - 点击 `To-Do` 左侧方框直接勾选完成；周期自动 `To-Do` 行尾直接带 `Switch` 启停；
  - 右上角 `+` 快速新建 `To-Do` / `Project` / `Area`；
  - 点击 `To-Do` 原地浮起白卡编辑（标题、备注、清单、时间、重复与自动指令、归属）；
  - 点击 `Project` 打开居中 Sheet（背景、`Heading` 分段下的待办、关联目录、阶段进展、生命周期切换）。

---

## 4. 工具契约与 HTTP 路由

### 4.1 `matter_*` 工具（4 动作）
- `matter_create`：创建 `todo` / `project` / `area` / `heading`。
- `matter_update`：更新属性、切换状态、启停周期、追加项目进展、或删除。
- `matter_list`：按视图（`today` / `upcoming` / `anytime` / `logbook`）或父容器/标签查询。
- `matter_get`：读取单个 `To-Do` 或 `Project` 完整详情。

### 4.2 HTTP 路由（经 `ctx.whaleHttp` 自注册）
- `GET /whale/matters`：返回完整 `{ areas, projects, todos }`（带 `next_run_at` 实时水合）。
- `POST /whale/matters/create`：创建 `area` / `project` / `heading` / `todo`。
- `POST /whale/matters/update`：更新对应实体。
- `POST /whale/matters/delete`：删除对应实体（同步清理托管定时）。

---

## 5. `whale://matter` 与存量迁移

- 新地址：`whale://matter[/<id>]`；`whale://goal[/<id>]` 与 `whale://schedule[/<id>]` 保留兼容别名，统一跳转至「事项」视图。
- 首次启动检测到 `<DSH_HOME>/goals/goals.json` 且无 `matters/matters.json` 时自动一次性迁移（保留旧文件备份）：无子目标、无交付物、仅挂 1 条定时的旧 `Goal` 迁为独立周期 `To-Do`（复用原 `schedule_id`）；其余旧 `Goal` 迁为 `Project` 及其名下 `To-Do`。
