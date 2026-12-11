# 事项系统架构规格（`plugins/matter`）

> 本文件定义 L1「事项」与独立 Cordis 插件 `plugins/matter/` 的三层信息定位、唯一原子领域模型、前台人机共识白板、底层 `dsh-schedule` 托管同步及 `matter_*`（4 动作）工具契约。
> 术语见 [术语表](../GLOSSARY.md)；应用内地址见 [`whale://` 协议](whale-uri.md)；旧版目标与定时规格见 [goal-and-schedule.md](goal-and-schedule.md)（已由本规格接替，保留作存量迁移与 `artifact_deliver` 参考）。

---

## 1. 在三层信息架构中的定位

个人常驻 Agent 的信息空间按垂直层级分为三层，职责单向依赖、互不吞并：

```text
  顶层 · 事项（Matters）       ← 前台行动面：此刻要推进、归属清晰、做完即离场
        │ 消费 / 产出（whale:// 引用）
        ▼
  中层 · 笔记与文件（Library） ← 显性工作台：面向人类可读的资料、产物、复盘与记录
        │ 隐性托底（自动上下文注入）
        ▼
  底层 · 记忆（Memory）        ← 隐性认知层：补齐中层资料对 Agent 缺失的偏好、背景与约束
```

- **顶层不背负知识库职责**：事项里只留行动所需的简短说明与进度；长文、调研报告、对比表、交付物一律落入中层（笔记/文件），事项仅通过 `whale://` 挂载引用。事项完成后离场，中层资料依然独立存活。
- **底层不与中层抢写文档**：记忆负责沉淀中层显性资料里未写明的潜台词、习惯、关系与边界，在 Agent 执行事项时静默托底，平时不要求用户手工维护。

---

## 2. 核心设计公理

1. **唯一原子 `Matter`**：不设 Things 式的异构容器（无独立 `Area`、`Project`、`Heading` 实体）。单次待办、周期例行、委派任务、复合大事项均为同一个 `Matter` 原子。
2. **归属唯一判据：「谁能完成」**：
   - `assignee: 'user'`（**人来完成**）：闭环动作只能由用户亲自完成（如办签证、提交报税、还信用卡）。鲸鱼娘只能提醒、备料、推进前置步骤，自主推进时**不得擅自代替用户标为 `done`**（仅当用户明确告知已完成时可代为勾选）。
   - `assignee: 'agent'`（**她来完成**）：鲸鱼娘可独立执行并交付闭环（如查东京机票、整理发票、每天早上发热点快讯、按时发喝水提醒）。她完成即可自主闭环或记录本次交付。
3. **周期只是可选触发器（`schedule`）**：例行不是另一张表，而是 `Matter` 上的可选 `schedule` 字段。两个正交轴自然构成完备的 2×2 矩阵：

| | **单次**（无 `schedule`） | **周期**（有 `schedule`） |
|---|---|---|
| **`assignee: 'user'`** | **你的待办**（办签证、提交报税） | **你的周期事务**（每周五还信用卡、每月交房租） |
| **`assignee: 'agent'`** | **她的委派**（查东京机票、整理报税发票） | **她的自动例行**（每日热点快讯、每日喝水提醒） |

4. **最多 1 层子事项（`parent_id`）**：
   - 用于表达人机混编的复合大事（如父事项「东京自由行」下挂 `[她] 查机票酒店对比`、`[你] 办理日本签证`、`[她] 整理行程草案`）。
   - 硬约束深度 ≤ 1（子事项不可再挂子事项）；简单事项直接独立存在，不为孤立例行硬套 `0/1` 假壳。
5. **`Area` 由 Agent 自动维护**：
   - `area` 为 `Matter` 上的轻量字符串软属性（如 `旅行`、`财务`、`健康`、`资讯`），由鲸鱼娘在创建或整理时自动归类，用户新建零负担；仅在活跃事项存在多个领域时作为可选筛选维度。
6. **调度器对人隐身，对话优先于填表**：
   - `schedule` 自动同步到 `ctx.schedule` 托管触发并监听 `head/rotated` 重绑；
   - 复杂编排与口径调整主路径在对话里自然完成，界面保持为**极轻的人机共识白板**。

---

## 3. 领域模型（单一 `Matter` 原子）

存储位置：`<DSH_HOME>/matters/matters.json`（`version: 2`，由 `plugins/matter` 串行原子写入）。

```ts
type MatterStatus = 'active' | 'someday' | 'done' | 'canceled'
type MatterAssignee = 'user' | 'agent'

interface MatterSchedule {
  rrule: string                 // 标准 RRULE（含 DTSTART 或 BYHOUR/BYMINUTE）
  prompt: string | null         // 到点唤醒鲸鱼娘的执行/提醒约定
  active: boolean               // 例行开关
  schedule_id?: string | null   // 内部托管的 ctx.schedule ID
  next_run_at?: string | null   // 由 ctx.schedule 实时水合
  last_run_at?: string | null   // 最近一次运行时间
  last_summary?: string | null  // 最近一次交付/运行的一句话摘要
  paused_by_parent?: boolean    // 因父事项切离 active 而被动暂停
}

interface MatterEntry {
  id: string
  at: string
  author: string
  text: string
  uri?: string | null           // 可选指向中层笔记/文件的 whale:// 地址
}

interface Matter {
  id: string                    // mt_<hex>
  title: string
  notes: string                 // 简短行动说明（长文落中层笔记/文件）
  status: MatterStatus
  assignee: MatterAssignee      // 唯一判据：谁能完成
  parent_id: string | null      // null 为顶层事项；非空为子事项（深度 ≤ 1）
  area: string | null           // Agent 自动维护的软领域
  when: string | null           // 'YYYY-MM-DD' | null
  deadline: string | null       // 'YYYY-MM-DD' | null
  schedule: MatterSchedule | null
  refs: string[]                // 挂载的中层资料/产物 whale:// URI
  entries: MatterEntry[]        // 进展与最近交付记录
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
}
```

### 状态机约束
- **深度约束**：若 `B.parent_id = A.id`，则 `A.parent_id` 必须为 `null`；试图给子事项再挂子事项时拒绝报错。
- **父事项进度**：仅当某事项拥有子事项时计算聚合进度（`doneSubCount / (activeSubCount + doneSubCount)`，不含 `canceled`）；无子事项的孤立事项不显示进度计数。
- **父事项生命周期可逆联动**：父事项切离 `active`（进入 `someday` / `done` / `canceled`）时，自动暂停其名下活跃的子 `schedule`（标记 `paused_by_parent: true`）；恢复 `active` 时仅恢复因此次切换暂停的项。

---

## 4. 前台白板与交互契约

- **L1 导航**：`⌘3`「事项」，复用 `PageShell`（`reading: 660px`）。
- **顶栏 2 个视图**：
  1. **当前**（默认全景白板，自上而下 3 块）：
     - **等你完成**：`status === 'active'` 且（`assignee === 'user'`，或含子事项的复合大事项）。
       - 交互形态：`[ ]` 复选框 + 标题 + 右侧轻量时间提示（`今天` / `剩 N 天` / `已逾期`）；复合大事项直接展开带归属微标的子事项。
     - **她在管着**：`status === 'active'` 且 `assignee === 'agent'` 的顶层委派与周期例行。
       - 交互形态：**绝不用复选框**；周期项用 `↻` + 标题 + 下方一行灰字显示最近一次交付摘要（`last_summary` 或最新 `entry`）+ 右侧节奏文案与 `Switch` 开关；单次委派显示状态图标与交付入口。
     - **以后再说**：`status === 'someday'`，沉在页面底部默认折叠为 `以后再说 (N) ›`。
  2. **已完成**：`status === 'done' | 'canceled'`，按结束日期倒序归档。
- **Agent 维护的 `Area` 轻量筛选**：仅当活跃顶层事项存在 ≥ 2 个不同的 `area` 时，在页面顶部呈现轻巧筛选胶囊（`全部` + 各领域）；用户无任何创建/管理入口。
- **纯白浮起纸片编辑（零嵌套灰框）**：
  - 点击任意事项原地浮起纯白卡片，点击外部 / `Esc` 自动保存；
  - **单次事项卡片**：标题、简短备注、子事项列表（支持回车添加、勾选、切换 `我 / 她` 归属）、挂载的中层资料引用，底栏 4 个轻图标（`日历 MiniCalendarPopover`、`搁置`、`带入对话`、`删除`）；
  - **周期例行卡片**：顶部标题 + 节奏快选（每天/每周 + 时间，单层玻璃弹层）+ 开关；中部自然语言约定说明（复杂口径调整一键 `带入对话`）；下部最近交付记录。
- **极轻新建**：在「等你完成」区块底部提供一行无框快捷输入（回车即建一条 `assignee: 'user'` 的待办）；复合事项与周期例行主路径通过对话由鲸鱼娘创建。

---

## 5. 工具契约与 HTTP 路由

### 5.1 `matter_*` 工具（4 动作）
- `matter_create`：创建一条 `Matter`（`title`, `assignee: 'user' | 'agent'`, 可选 `parent_id`, `area`, `notes`, `when`, `deadline`, `schedule` / `rrule` + `prompt`, `refs`, `status`）。
- `matter_update`：更新属性、切换状态、启停 `schedule`、追加 `entry` 或 `ref`、或删除。
- `matter_list`：按视图（`active` / `someday` / `completed` / `all`）或 `assignee` / `area` / `parent_id` 查询。
- `matter_get`：读取单条 `Matter` 完整详情（附带其 `submatters` 列表）。

### 5.2 HTTP 路由（经 `ctx.whaleHttp` 自注册）
- `GET /whale/matters`：返回 `{ ok: true, version: 2, matters }`（附 `next_run_at` 实时水合）。
- `POST /whale/matters/create`
- `POST /whale/matters/update`
- `POST /whale/matters/delete`

---

## 6. `whale://matter` 与一次性数据转换

- 地址：`whale://matter[/<id>]`；`whale://goal[/<id>]` 与 `whale://schedule[/<id>]` 保留兼容别名，统一跳转至「事项」视图。
- 启动加载时自动一次性转换旧格式（不保留双轨运行）：
  - 若检测到 v1 `matters.json`（含 `areas / projects / todos`）：单壳周期 `Project`（仅含 1 条带 `rrule` 的子 `To-Do`）扁平合并为 1 条 `assignee: 'agent'` 周期 `Matter`（继承 `entries`、`notes`、`schedule_id` 与对应 `Area` 名称）；其余 `Project` 转为父 `Matter` + 1 层子 `Matter`；独立周期/自动 `To-Do` 转为 `assignee: 'agent'` 顶层 `Matter`，普通 `To-Do` 转为 `assignee: 'user'` 顶层 `Matter`。
  - 若无 `matters.json` 但存在旧 `goals/goals.json`，直接迁入 v2 单表结构（旧文件保留备份）。
