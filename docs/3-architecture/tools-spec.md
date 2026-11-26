# 工具底座与能力边界规格（Tools Spec）

> 本文件定义 `HyperAgent` 的精确工具契约：`dsh` 原生复用边界、薄适配层、`whale-girl-bot` 独有工具的入参/出参规格、权限审批接入与旧工具废弃清单。
> 术语口径见 [术语表](../GLOSSARY.md)；上下文与静默契约见 [上下文协议与通道路由](context-and-channels.md)。

---

## 1. 三层能力边界

能力扩展严格遵循 **`Tool`（固定底座）→ `Skill`（`SKILL.md` 做法说明书）→ `Connector`（MCP / 外部服务接入）** 分层；`HyperAgent` 通过编写 `Skill` 与配置 `Connector` 扩展能力，不动态造新 `Tool`。

| 层级 | 能力域 | 归属与实现方式 | 说明 |
|---|---|---|---|
| **1. 直接复用 `dsh` 原生** | 文件 / 终端 / 网页 / 会话检索 / 待办 | `dsh-tool-fs`、`dsh-tool-bash`、`dsh-tool-web`、`dsh-tool-session-query`、`dsh-tool-todo` | 零重复造轮子 |
| | 定时调度 | `dsh-schedule` + `dsh-tool-schedule`（`schedule_create / list / view / edit`） | 取代旧 `promise` 与自建 `triggers`；触发时按 `event` 层注入上下文唤醒 `HyperAgent` |
| | MCP 连接器 | `dsh-mcp-client` + `dsh-mcp-manager` | 取代自建 `capability_register` |
| | 技能加载 | `dsh-skill-filesystem` + `dsh-tool-skill` | 系统只读技能与用户自定义技能均以 `SKILL.md` 存储，支持 `active / disabled` 与回滚 |
| | 权限审批底座 | `dsh-user-approval`（`ctx.approval` seam）+ `dsh-permission-presets` | 桌面主窗口与飞书卡片注册为 `approval/request` answerer，取代自建 `ConfirmationGate` |
| | 内部子代理 | `dsh-subagent` + `dsh-tool-subagent` + `dsh-tool-subagent-control` | 纯 `dsh` 内部子任务直接复用原生能力 |
| **2. 统一抽象薄适配** | 外部 `Worker` | `worker` 工具组（5 动作） | 仅当委派给外部执行器（如 `claude`、`codex` 或其他兼容驱动）时走统一抽象，不区分“特殊内置”与“外部”模型 |
| **3. `whale-girl-bot` 独有核心** | 记忆 | `memory` 工具组 | 长期偏好、规则与事实的检索、写入与溯源 |
| | 笔记库 | `notes` 工具组 | 用户随手交代整理的文章、资料与主题笔记 |
| | 跨通道发送 | `channel` 工具组 | 仅用于显式跨通道发送；常规对话回复不调用 |
| | 静默收口 | `nothing_to_do`、`skip_reply` | 零参数静默结束当前回合 |

> **明确不接入**：`dsh-tool-ask-user`（缺少关键信息时直接用自然文字提问，不强绑结构化问答卡片）。

---

## 2. `whale-girl-bot` 独有工具精确规格

### 2.1 `memory`（个人记忆与溯源）

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `memory_search` | `queries`: `string[]`（必填，1–3 项相近表述，`queries[0]` 最贴近原话）<br>`maxResults`: `number`（可选，默认 `8`）<br>`minScore`: `number`（可选，`0..1`） | `{ hits: Array<{ ref: string, snippet: string, score: number, kind: 'preference'\|'rule'\|'fact' }> }` | 检索 `MEMORY.md` 与日期记忆文件；`ref` 格式为 `MEMORY.md#L7` 或 `memory/YYYY-MM-DD.md#L12`。 |
| `memory_get` | `path`: `string`（必填，支持直接传 `ref`）<br>`from`: `number`（可选，1 起始行号）<br>`lines`: `number`（可选，读取行数） | `{ path: string, from: number, content: string }` | 按引用窗口精确读取原文，避免整文件灌入上下文。 |
| `memory_write` | `action`: `'add' \| 'correct' \| 'revoke'`（必填）<br>`id`: `string`（`correct`/`revoke` 必填）<br>`kind`: `'preference' \| 'rule' \| 'fact'`（`add` 必填）<br>`content`: `string`（`add`/`correct` 必填）<br>`reason`: `string`（可选） | `{ id: string, revision: number, status: 'active' \| 'revoked' }` | 纠正已有记忆必须用 `correct` 而非新增冲突条目；`revoke` 为软撤销，支持恢复；不存放任务进度。 |
| `memory_explain` | `target`: `string`（必填，claim id 或 `ref`） | `{ id, kind, content, source, createdAt, updatedAt, supersedes?, supersededBy? }` | 只读；解释某条记忆的来源、强化时间与取代链。 |

### 2.2 `notes`（受控笔记库）

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `notes_read` | `path`: `string`（必填，相对笔记库根路径） | `{ path: string, content: string, updatedAt: string }` | 严格限制在受控笔记库根目录内，拒绝路径穿越。 |
| `notes_write` | `path`: `string`（必填）<br>`content`: `string`（必填）<br>`mode`: `'overwrite' \| 'append'`（可选，默认 `'overwrite'`） | `{ path: string, bytes: number, updatedAt: string }` | 用于整理用户转发的文章、资料摘录与主题知识，与 `memory`（偏好/规则）分离。 |
| `notes_list` | `dir`: `string`（可选，默认根目录） | `{ entries: Array<{ path: string, kind: 'file'\|'dir', updatedAt?: string }> }` | 列出目录结构。 |
| `notes_search` | `query`: `string`（必填）<br>`limit`: `number`（可选，默认 `10`） | `{ hits: Array<{ path: string, line: number, excerpt: string }> }` | 全文检索笔记库，便于主动关联提醒。 |

### 2.3 `channel`（显式跨通道发送）

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `channel_list` | 无参数 | `{ channels: Array<{ id: string, kind: 'desktop'\|'im', status: 'online'\|'idle'\|'offline', active: boolean }> }` | 列出已接入通道及其当前在线/活跃态。 |
| `channel_send` | `channel_id`: `string`（必填）<br>`text`: `string`（必填） | `{ delivered: boolean, channel_id: string, message_id?: string }` | **仅用于显式跨通道发送**（如在桌面被要求发一份到飞书）；普通回复直接输出文字，绝不调用此工具。外部通道发送默认走 `ctx.approval` 权限策略。 |

### 2.4 `silence`（静默收口原语）

| 工具名 | 参数 | 返回结构 | 行为边界 |
|---|---|---|---|
| `nothing_to_do` | **无参数** | `{ ok: true, ended: true }` | 后台事件唤醒（定时、钩子、`Worker` 完成）经判断无需打扰用户时调用；立即结束整轮，前台零动静。 |
| `skip_reply` | **无参数** | `{ ok: true, ended: true }` | 用户发来无需回应的礼貌结束语（如“好的”“晚安”）时调用；若用户提问、接受提议或交代做事，禁止调用。 |

---

## 3. 薄适配层：`worker` 精确规格

当任务需要委派给统一抽象的外部 `Worker`（非纯 `dsh-subagent`）时，收敛为 **5 个动作**（暂时移除 `work_adopt` 外部会话接管）：

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `worker_spawn` | `prompt`: `string`（必填，须包含用户意图 Why、期望结果与反例约束）<br>`driver`: `string`（可选，省略走默认驱动）<br>`workspace`: `string`（可选，工作目录） | `{ worker_id: string, status: 'running', owner: OwnerRef }` | 异步派发，不阻塞对话；完成后结果通过 `event` 层自动送回上下文，禁止轮询。 |
| `worker_send` | `worker_id`: `string`（必填）<br>`message`: `string`（必填）<br>`interrupt`: `boolean`（可选，默认 `false`） | `{ accepted: boolean, worker_id: string }` | 异步追加指示；`interrupt: true` 时先打断当前步骤再执行新指示，取代旧 `steer / followup / queue` 枚举。 |
| `worker_list` | `limit`: `number`（可选，默认 `20`） | `{ active: WorkerSummary[], recent: WorkerSummary[] }` | 返回归一化 4 态；仅按需查询一次，禁止循环轮询。 |
| `worker_resume` | `worker_id`: `string`（必填） | `{ worker_id: string, status: 'running' }` | 仅可恢复 `interrupted` 状态的 `Worker`；已完成或已关闭不可恢复。 |
| `worker_close` | `worker_id`: `string`（必填） | `{ worker_id: string, status: 'interrupted' }` | 终止不再需要或卡死的 `Worker`；改方向用 `worker_send(interrupt=true)`。走 `ctx.approval` 权限策略。 |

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
| `work_start / work_send / work_read / work_update / work_stop / work_list` | **废弃** | 收敛为 `dsh-subagent` 或 5 动作 `worker_*` |
| `work_adopt` | **暂时移除** | 待后续明确需要时再评估 |
| `deliver` | **废弃** | 移除重型交付卡与复跑评审，结果由 `HyperAgent` 直接向用户说明 |
| `promise` | **废弃** | 一次性提醒与周期检查统一走 `dsh-tool-schedule` |
| `housekeeping` | **废弃** | 改为 `dsh-tool-schedule` + `SKILL.md` 组合实现 |
| `ask_user` | **废弃** | 直接用自然语言提问 |
| `send_message` | **替换** | 统一为 `channel_send` |
| `issue_create / issue_update / issue_list / issue_comment / issue_promise / issue_withdraw_promise` | **废弃** | 不再维护重型工单表 |
| `capability_register / trigger_register / worker_driver_register / extension_*` | **废弃** | 分别回归 `dsh-mcp-*`、`dsh-tool-schedule` 与配置/Skill |
| `remember / recall / note_today` | **收敛** | 统一为 `memory_search / memory_get / memory_write / memory_explain` |

---

## 5. System Prompt 行为铁律（以提示词替代重型代码防御）

1. **委派纪律**：委派前对模糊或高自由度任务用 1~2 句对齐意图；委派时必须传入 `Why + 反例`；派发后简短确认并结束回合，绝不循环轮询 `worker_list` 或编造进度。
2. **改方向 vs 终止**：不因执行慢就 `worker_close`；改需求用 `worker_send(interrupt=true)`；不可逆操作在结果未知时绝不重复执行。
3. **定时授权边界**：用户同意一次性的事只建 1 个一次性任务；改为周期性必须另行确认日程。修改定时任务前先 `view`，完整修改后更新同一个 ID。
4. **防打扰筛选**：后台事件唤醒时，用户显式要求的结果必报；非显式请求的巡检，仅当存在实质新变化且值得打断时开口，否则调用 `nothing_to_do()` 静默结束。
