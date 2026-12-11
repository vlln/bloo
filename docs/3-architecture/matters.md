# 事项系统架构规格（`plugins/matter`）

> 本文件定义 L1「事项」与独立 Cordis 插件 `plugins/matter/` 的三层信息定位、控制面模型（`Project` 容器 + `Matter` 原子含 `Checklist`）、前台人机共识白板、底层 `dsh-schedule` 托管同步及 `matter_*`（4 动作）工具契约。
> 术语见 [术语表](../GLOSSARY.md)；应用内地址见 [`whale://` 协议](whale-uri.md)；旧版目标与定时规格见 [goal-and-schedule.md](goal-and-schedule.md)（已由本规格接替）。

---

## 1. 在四面信息本体中的定位

个人常驻 Agent 的信息空间按「控制面 vs 存储面」分为四面，职责单向依赖、互不吞并：

```text
  交互面 · 对话 / 动态（Chat & Feed） ← 意图协商、拍板卡片、Agent 汇报与活动流水
  控制面 · 事项（Matters）            ← 时间与执行流：Matter 原子 + 可选 Project 容器
        │ 消费 / 产出（受控文件路径引用）
        ▼
  显性存储面 · 资料（Resources）      ← 面向人类可迁移资产：产物、附件与可选挂载笔记
        │ 隐性托底（自动上下文注入）
        ▼
  隐性存储面 · 记忆（Memory）         ← 面向 Agent 认知层：补齐显性资料缺失的隐性约束
```

---

## 2. 核心设计公理

1. **唯一可执行原子 `Matter`（= `agent.task`）**：只有 `Matter` 携带执行字段（`assignee`、`when`、`deadline`、`schedule`、`checklist`、`notes`、`refs`、`entries`）。
2. **`Project` 是克制的纯容器（无 `Heading`，不套假壳）**：
   - `Matter` 的容器只有 `Project` 或无归类（`project_id: null`）；
   - **克制铁律**：单次待办与单条周期例行直接无归类平铺，**绝不为 1 条 `Matter` 建 `Project`**；仅当 2 条及以上 `Matter` 共享同一终点与共同资料产物（如「东京自由行」）时才聚合成 `Project`；
   - `Project` 不可嵌套 `Project`。
3. **`Checklist` 是 `Matter` 内部的轻量步骤（= `agent.todo_list`）**：
   - 依附于单条 `Matter`，不可独立排期或跨项目移动，不在未展开列表中缩进占行（仅以极轻 `☰` 微标提示，点开卡片即可打勾与增删）。
4. **`Area` 是软分类 Tag（非容器），`Archive` 是状态**：
   - `areas: string[]` 由 Agent 自动维护，一条 `Project` 或 `Matter` 可挂 0~N 个 `area`（通常 0~2 个），用户零维护负担；
   - 已完成（`done`）、已取消（`canceled`）、以后再说（`someday`）均为状态，不单设归档容器。
5. **归属唯一判据：「谁能完成」**：
   - `assignee: 'user'`（**人来完成**）：闭环动作只能由用户亲自完成（办签证、提交报税）。Agent 只能提醒、备料，自主推进时**不得擅自标为 `done`**（用户明确口头告知已完成除外）。
   - `assignee: 'agent'`（**她来完成**）：Agent 可独立执行并交付闭环（查机票、整理发票、每日快讯、喝水提醒）。
6. **周期只是可选触发器（`schedule`）**：与 `assignee` 构成完备 2×2 矩阵，底层自动同步 `ctx.schedule` 并监听 `head/rotated` 重绑。

---

## 3. 领域模型（`Project` + `Matter`）

存储位置：`<DSH_HOME>/matters/matters.json`（`version: 3`，由 `plugins/matter` 串行原子写入）。

```ts
type MatterStatus = 'active' | 'someday' | 'done' | 'canceled'
type MatterAssignee = 'user' | 'agent'

interface ChecklistItem {
  id: string
  title: string
  done: boolean
}

interface MatterSchedule {
  rrule: string                 // 标准 RRULE（含 DTSTART 或 BYHOUR/BYMINUTE）
  prompt: string | null         // 到点唤醒鲸鱼娘的执行/提醒约定
  active: boolean               // 例行开关
  schedule_id?: string | null   // 内部托管的 ctx.schedule ID
  next_run_at?: string | null   // 由 ctx.schedule 实时水合
  last_run_at?: string | null
  last_summary?: string | null
  paused_by_project?: boolean   // 因所属 Project 切离 active 而被动暂停
}

interface MatterEntry {
  id: string
  at: string
  author: string
  text: string
  uri?: string | null
}

interface Project {
  id: string                    // prj_<hex>
  title: string
  notes: string                 // 背景说明与完成标准
  status: MatterStatus
  areas: string[]               // Agent 自动维护的软分类 Tag（0~N）
  refs: string[]                // 挂载的中层资料/产物路径或 whale:// 引用
  entries: MatterEntry[]        // 阶段进展
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
}

interface Matter {
  id: string                    // mt_<hex>
  title: string
  notes: string
  status: MatterStatus
  assignee: MatterAssignee
  project_id: string | null     // 归属 Project，或 null（无归类平铺）
  areas: string[]               // 软分类 Tag（0~N）
  when: string | null           // 'YYYY-MM-DD' | null
  deadline: string | null       // 'YYYY-MM-DD' | null
  schedule: MatterSchedule | null
  checklist: ChecklistItem[]    // 卡片内轻量步骤（不独立排期）
  refs: string[]
  entries: MatterEntry[]
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
}
```

### 状态机约束
- **项目进度自动计算**：严格按名下 `doneCount / (activeCount + somedayCount + doneCount)`（不含 `canceled`）计算，0 条事项为 `0`。
- **项目生命周期可逆联动**：`Project` 切离 `active`（进入 `someday` / `done` / `canceled`）时自动暂停名下活跃周期 `Matter`（标记 `paused_by_project: true`）；恢复 `active` 时仅恢复因此次切换暂停的项。

---

## 4. 前台白板与交互契约

- **L1 导航**：`⌘3`「事项」，复用 `PageShell`（`reading: 660px`）。
- **顶栏 2 个视图**：**「当前」** 与 **「已完成」**；右上角 `+` 快速新建事项或项目。
- **「当前」白板分区**：
  1. **等你完成**：无归类（`project_id: null`）且 `assignee === 'user'` 的活跃 `Matter`（单行克制排版，备注用 `📄`、清单用 `☰` 微标提示）。
  2. **项目**（仅当存在活跃 `Project` 时显示）：Things 3 进度圆环 + 标题 + `done/total` + 软 `areas` 胶囊；点击打开居中 `liquid-glass-sheet` 详情（背景、生命周期切换、名下事项列表与回车新增、已完成折叠、资料引用与阶段进展）。
  3. **她在管着**：无归类且 `assignee === 'agent'` 的委派与周期例行（`↻` + 节奏 + 开关，绝不用复选框）。
  4. **以后再说**：底部折叠收纳 `someday` 的事项与项目。
- **浮起编辑卡片**：使用 `var(--focus-card-bg)` + `var(--focus-card-shadow)`（深浅双模均实心浮起、无外框线、内部零横分割线），底栏仅保留 4 个核心微图标（日历、旗子、清单、带入对话）+ `···` 溢出菜单（归属项目 / 切换归属 / 以后再说 / 删除）。

---

## 5. 工具契约与 HTTP 路由

### 5.1 `matter_*` 工具（4 动作）
- `matter_create`：创建 `kind: 'matter'`（默认）或 `kind: 'project'`。
- `matter_update`：按 `id`（`mt_` / `prj_`）更新属性、切换状态、启停 `schedule`、更新 `checklist` / `areas` / `project_id`、追加 `entry` 或 `ref`、或删除。
- `matter_list`：按 `view`（`active` / `someday` / `completed` / `all`）与可选 `assignee` / `area` / `project_id` 查询，返回 `{ projects, matters }`。
- `matter_get`：读取单条 `Project`（含名下 `matters`）或 `Matter` 完整详情。

### 5.2 HTTP 路由（经 `ctx.whaleHttp` 自注册）
- `GET /whale/matters`：返回 `{ ok: true, version: 3, projects, matters }`（附 `next_run_at` 与 `progress` 实时水合）。
- `POST /whale/matters/create`
- `POST /whale/matters/update`
- `POST /whale/matters/delete`

---

## 6. 存量一次性转换

- 启动加载检测到旧版 `version: 2`（含 `parent_id`）时自动升级到 `version: 3`：含子事项的父 `Matter` 自动升格为 `Project`，子事项转为该 `Project` 名下 `Matter`；孤立 `Matter` 保持 `project_id: null`，`area` 转为 `areas[]`。
- 检测到 `version: 1` 或旧 `goals/goals.json` 时同样一次性转换入 `version: 3`（单壳周期项目扁平化为独立 `agent` 周期 `Matter`）。
