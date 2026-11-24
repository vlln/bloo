# 技术架构 · 记忆、人格与自动化机制

> 所属层：技术架构（`3-architecture/`）。定义统一记忆账本、双层人格工作区、受控笔记、版本化 Skill 用法及触发器调度机制。

## 1. 统一事实账本（`.facts.json`）

记忆事实存储于独立账本 `<content home>/memory/.facts.json`，与模型提示词渲染解耦：

- **写入唯一来源**：显式记住、规则确认与夜间整理（Dreaming）归并均须通过账本接口写入，禁止绕过账本直接拼接注入段落。每条记录包含唯一 ID、正文、来源类型（`explicit` / `rule` / `dream`）、置信度、状态（`pending` / `active` / `revoked`）、证据引用（`evidence`）及时间戳。
- **裁剪与可追溯**：注入上下文时按状态与置信度筛选，在固定字节预算内优先保留高置信度与近期活跃事实；历史或已撤回条目保留在账本中以维持来源追溯，不进入活跃注入。

## 2. 双层人格工作区与变更撤回

- **只读出厂层 vs 可写工作区**：随包 `personas/` 只读；运行时读取合并后的个人 `workspace/`（包含 `IDENTITY.md`、`SOUL.md`、`AGENTS.md`、`USER.md`、`MEMORY.md`、`NOTES.md`、`DREAMS.md`、`memory/YYYY-MM-DD.md`、`motion/clips/*.json`、`pack.json`、`pack.lock.json`）。
- **语气偏好归属**：说话语气、称呼与表达习惯落盘于 `SOUL.md` 或记忆账本，严禁写入 `Skill / Usage`。
- **升级合并（`pack.lock.json`）**：对比出厂 hash——未改动文件随版本更新并留存 `.bak-*`；**已被助手或用户改过的文件绝不覆盖**（新版写为 `<文件>.new` 并在日记留痕）；纯运行时文件（日记、`NOTES.md`、自编动作）永不触碰。
- **人设自改校验与撤回**：每次工具调用后及提示词装配前比对 `IDENTITY.md` / `SOUL.md` 快照。变更需通过非空、预算与无密钥检查（失败则自动回滚并拒绝留存密钥原文）；4 秒内连续编辑合并为一条变更并唤醒主助手告知用户，支持一键撤回（`undo`）且撤回后禁止助手擅自改回。

## 3. 受控笔记与版本化 Skill 用法

- **受控笔记库（`note`）**：路径按 `notesDir` → `WHALE_NOTES_DIR` → `<内容家>/notes.json` → `<内容家>/notes` 解析；仅接受根目录内相对 `.md` 路径，拒绝符号链接逃逸、隐藏目录与疑似凭据写入，不提供删除；每次写入快照存放在 `<内容家>/notes-history/`。
- **版本化 Skill 用法（`skill`）**：存储于 `<内容家>/skills/`（`index.json` + `<id>/SKILL.md` + `versions/v<n>.md`）。`skill write` 只接收可复用办事流程与自动任务字段；生命周期为 `draft → trial → active / disabled`（常规写入即进入试用，7 天无回滚自动转正；`rollback` 仅移动版本指针至历史生效版）。
- **提示词注入**：仅将 `trial` / `active` 用法注入主助手上下文（不注入 Worker），超预算时后续条目仅列触发条件并按需 `skill read`。

## 4. 触发器调度与统一 Usage 投影

- **触发器调度（`triggers`）**：仅调度授权账本中 `active` 状态的触发器，支持 Cron（宿主本地时区）、`@every` / `@hourly` / `@daily` / `@weekly` / `@at` 定时及 `eventType` 事件匹配（停机错过仅补跑一次）。
- **最终回复投递规则**：触发器唤醒回合在结束前不外发中间旁白，仅将最后一段非静默回复送入 Outbox 与日记；若用户中途插话则自用户发言起切回正常对话。绑定的用法无生效版本时跳过执行并记 `usage-not-accepted`；连续 3 次投递失败自动转 `invalid` 并通知主助手。
- **统一 Usage 投影**：内置例行任务（`built-in`）与自写用法（`self`）共享同一查询、启停与版本回滚投影，不设两套存储。
