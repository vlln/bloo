# 工具底座与能力边界总览（Tools Spec）

> 本文件是 `HyperAgent` 能力边界与全部工具的**纯全局索引**（不重复维护局部工具的详细参数表）。
> 各独立子系统的架构、状态机与工具精确入参/出参规格分域维护在唯一权威专文：
> - **Agent 身份与人设（`plugins/persona`：`IDENTITY.md` + `SOUL.md`）**：[persona.md](persona.md)
> - **HyperAgent 内部运行时（`HEAD`、`Background Routines`、`no_reply`）**：[hyperagent-runtime.md](hyperagent-runtime.md)
> - **Gateway 与外部通道（`ChannelAdapter`、`channel_*`）**：[gateway-and-channels.md](gateway-and-channels.md)
> - **富交互卡片系统（`CardRecord`、`card_send` / `card_update`、HTML Widget）**：[rich-cards.md](rich-cards.md)
> - **目标与归属定时（`plugins/goal`：`goal_*` + `schedule_*`）**：[goal-and-schedule.md](goal-and-schedule.md)
> - **个人记忆（`plugins/memory`：CQRS，0 专用工具）**：[memory.md](memory.md)
> - **统一后台执行层（`plugins/worker`：`worker_*`）**：[worker.md](worker.md)
> - **面向 Agent 开发准则（AX：Prompt / Tool 规范）**：[agent-experience.md](agent-experience.md)
> - **统一术语口径**：[GLOSSARY.md](../GLOSSARY.md)

---

## 1. 三层能力边界

能力扩展严格遵循 **`Tool`（固定底座）→ `Skill`（`SKILL.md` 做法说明书）→ `Connector`（MCP / 外部服务接入）** 分层；`HyperAgent` 通过编写 `Skill` 与配置 `Connector` 扩展能力，不动态造新 `Tool`。

| 层级 | 能力域 | 归属与实现方式 | 说明 |
|---|---|---|---|
| **1. 直接复用 `dsh` 原生** | 文件 / 笔记 / 记忆只读 / 终端 / 后台命令 / 网页 | `dsh-tool-fs`、`dsh-tool-bash`、`dsh-jobs-local` + `dsh-tool-jobs`、`dsh-tool-web` | 零重复造轮子；笔记库与 `<WHALE_HOME>/memory/` 只读均复用 `dsh-tool-fs`；`bash` 超时自动转 `ctx.jobs` 后台；`dsh-tool-todo` 仅留给 `Worker`，不挂给 `HyperAgent` |
| | 定时调度底座 | `dsh-schedule`（`ctx.schedule` 服务） | 由 `plugins/goal` 进程内调用并封装为强制归属 `Goal` 的 `schedule_*`（4 动作），不暴露无归属裸定时工具 |
| | MCP 连接器（`Connector`） | `dsh-mcp-manager` + `dsh-mcp-client` + `credentials` | 托管 `stdio` / `streamable-http` MCP Server，支持热增删改、启停、`probe` 与 `${credential:REF}` 脱敏托管；新增/启用外部 MCP 须用户确认 |
| | 技能加载（`Skill`） | `dsh-skill` + `dsh-skill-filesystem` + `dsh-tool-skill` | 直接复用 `dsh` 原生默认加载（`includeDefaultRoots: true`，自动发现工作区与用户技能目录），按需通过 `bundledSkillDir` 附带内置只读技能（同名被用户目录覆盖）；只存办事流程，不存偏好事实或目标进展 |
| | 沙箱与权限审批底座 | `dsh-sandbox-policy` + `dsh-user-approval`（`ctx.approval`）+ `dsh-permission-presets` | 默认工作目录 `workspaceRoot = <WHALE_HOME>/workspace/`，默认预设 `workspace-write`（可动态 `registerWritableRoot` 放行 `Goal.paths`）；`Gateway` 注册为 `approval/request` answerer 透传至活跃通道 |
| **2. 统一抽象执行层** | `Worker` | 唯一一套 `worker_*`（4 动作，禁用 `dsh-tool-subagent`） | 详规见 [worker.md](worker.md) |
| **3. `whale-girl-bot` 独有插件** | 长期目标、定时与产物交付（`plugins/goal`） | `goal_*`（4 动作 + `goal_log` 给 Worker）+ `schedule_*`（4 动作）+ `artifact_deliver`（1 动作） | 详规见 [goal-and-schedule.md](goal-and-schedule.md) |
| | 个人记忆（`plugins/memory`） | **对 `HyperAgent` 0 专用工具**（CQRS 读写分离） | 详规见 [memory.md](memory.md) |
| | 跨通道发送与轻动作（`plugins/gateway`） | `channel_*`（3 动作）+ `card_send` / `card_update`（2 动作，设计定稿待分期落地） | 详规见 [gateway-and-channels.md](gateway-and-channels.md) · [rich-cards.md](rich-cards.md) |
| | 精炼只读历史追溯（`plugins/history-read`） | `history_read`（1 动作，独立无状态工具插件，供 `whale` 与 `whale-memory` 共享） | 详规见 [hyperagent-runtime.md](hyperagent-runtime.md) |
| | 静默收口原语（`plugins/head`） | `no_reply`（1 动作，零参数） | 详规见 [hyperagent-runtime.md](hyperagent-runtime.md) |

> **明确不对 `HyperAgent` 接入**：`dsh-tool-ask-user`（自然文字提问即可）、`dsh-tool-todo`（仅留给 `Worker`，避免与 `Goal` 混淆）、`dsh-tool-subagent`（由 `worker_*` 统一抽象）、`dsh-tool-schedule`（由 `plugins/goal` 归属封装）、`dsh-tool-session-query`（5 个底层原始事件工具噪声重且不支持倒序 `tail`/跨区，统一由单工具 `history_read` 替代）、`dsh-tool-office`（特定文档场景交由 `bash`/Skill/MCP）、`dsh-tool-present`（仅面向 DSH 侧边栏，不跨通道）。

---

## 2. `HyperAgent` 完整工具速查总表（自建仅 20 动作）

| 域 | 暴露给模型的工具 | 权威规格入口 |
|---|---|---|
| **`dsh` 原生工具** | `dsh-tool-fs`、`dsh-tool-bash`、`dsh-tool-jobs`（`job_list / job_output / job_kill`）、`dsh-tool-web`、`dsh-tool-skill` + 动态挂载的 MCP 工具 | 复用 `dsh` 官方包 |
| **统一执行层（4）** | `worker_spawn`、`worker_send`、`worker_list`、`worker_stop` | [worker.md](worker.md#2-worker_-工具精确规格4-动作) |
| **长期目标与产物（5）** | `goal_create`、`goal_update`、`goal_list`、`goal_get`、`artifact_deliver`（`goal_log` 仅给 `Worker`） | [goal-and-schedule.md](goal-and-schedule.md#2-goal_-工具精确规格5-动作) |
| **归属定时（4）** | `schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit` | [goal-and-schedule.md](goal-and-schedule.md#3-归属定时工具规格schedule_4-动作对齐-dsh-tool-schedule-官方命名) |
| **外部通道与富卡片（5）** | `channel_list`、`channel_send`、`channel_action`、`card_send`、`card_update` | [gateway-and-channels.md](gateway-and-channels.md#4-channel_-工具精确规格3-动作) · [rich-cards.md](rich-cards.md#3-工具精确规格新增-2-动作) |
| **历史查阅与静默（2）** | `history_read`、`no_reply` | [hyperagent-runtime.md](hyperagent-runtime.md#4-静默收口原语no_reply) |
| **个人记忆（0）** | 无专用工具（L1 `MEMORY.md` 经 `dsh` 标准上下文注入，L2 只读复用 `dsh-tool-fs`，写/改/删由记忆整理例行活动完成） | [memory.md](memory.md) |

---

## 3. 旧工具废弃与迁移映射

| 旧工具 | 处置 | 替代去向 |
|---|---|---|
| `work_start / work_send / work_read / work_update / work_stop / work_list` | **废弃** | 收敛为唯一一套 5 动作 `worker_*`（[worker.md](worker.md)） |
| `work_adopt` | **暂时移除** | 待后续明确需要时再评估 |
| `note` | **废弃** | 笔记库直接复用 `dsh-tool-fs` 在约定目录读写 |
| `deliver` | **废弃** | 移除重型交付卡与复跑评审，结果由 `HyperAgent` 直接向用户说明 |
| `promise` | **废弃** | 一次性提醒与周期检查统一走归属 `Goal` 的 `schedule_*`（[goal-and-schedule.md](goal-and-schedule.md)） |
| `housekeeping` | **废弃** | 改为 `Background Routines` 底座或 `schedule_*` + `SKILL.md` |
| `ask_user` | **废弃** | 直接用自然语言提问 |
| `send_message` | **替换** | 统一为 `channel_send`（[gateway-and-channels.md](gateway-and-channels.md)） |
| `issue_create / issue_update / issue_list / issue_comment / issue_promise / issue_withdraw_promise` | **废弃** | 不再维护重型工单表 |
| `capability_register / trigger_register / worker_driver_register / extension_*` | **废弃** | 分别回归 `dsh-mcp-manager`、`schedule_*` 与配置/Skill |
| `remember / recall / note_today` | **废弃** | 改为独立插件 `plugins/memory`（CQRS 读写分离，见 [memory.md](memory.md)） |

---

## 4. System Prompt 顶层原则（保持前缀静态以命中 KV Cache）

> 单个工具的触发条件直接写在对应工具的 `description` 中；所有文案遵循 [AX 准则](agent-experience.md) 的正向短句约定。

1. **清晰委派**：需求模糊或自由度高时先用 1~2 句确认目标；派发 `Worker` 时写清目标、路径、原因与期望边界；调整方向用 `worker_send(interrupt=true)`；执行不可逆操作前先确认上次结果。
2. **定时边界**：一次性需求建单次定时；周期性日程与用户确认频率后再创建。
3. **按需开口**：收到后台事件时，向用户汇报其显式要求的结果或值得关注的实质新变化；无新变化时调用 `no_reply()` 静默结束。
