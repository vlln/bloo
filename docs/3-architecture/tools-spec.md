# 工具底座与能力边界总览（Tools Spec）

> 本文件是 `HyperAgent` 能力边界与全部工具的**纯全局索引**（不重复维护局部工具的详细参数表）。
> 各独立子系统的架构、状态机与工具精确入参/出参规格分域维护在唯一权威专文：
> - **HyperAgent 内部运行时（`HEAD`、`Background Routines`、`no_reply`）**：[hyperagent-runtime.md](hyperagent-runtime.md)
> - **Gateway 与外部通道（`ChannelAdapter`、`channel_*`）**：[gateway-and-channels.md](gateway-and-channels.md)
> - **目标与归属定时（`plugins/goal`：`goal_*` + `schedule_*`）**：[goal-and-schedule.md](goal-and-schedule.md)
> - **个人记忆（`plugins/memory`：CQRS，0 专用工具）**：[memory.md](memory.md)
> - **统一后台执行层（`plugins/worker`：`worker_*`）**：[worker.md](worker.md)
> - **统一术语口径**：[GLOSSARY.md](../GLOSSARY.md)

---

## 1. 三层能力边界

能力扩展严格遵循 **`Tool`（固定底座）→ `Skill`（`SKILL.md` 做法说明书）→ `Connector`（MCP / 外部服务接入）** 分层；`HyperAgent` 通过编写 `Skill` 与配置 `Connector` 扩展能力，不动态造新 `Tool`。

| 层级 | 能力域 | 归属与实现方式 | 说明 |
|---|---|---|---|
| **1. 直接复用 `dsh` 原生** | 文件 / 笔记 / 记忆只读 / 终端 / 后台命令 / 网页 / 会话检索 / 待办 | `dsh-tool-fs`、`dsh-tool-bash`、`dsh-jobs-local` + `dsh-tool-jobs`、`dsh-tool-web`、`dsh-tool-session-query`、`dsh-tool-todo` | 零重复造轮子；笔记库与 `<DSH_HOME>/memory/` 只读均复用 `dsh-tool-fs`；`bash` 命令超时自动转 `ctx.jobs` 后台 |
| | 定时调度底座 | `dsh-schedule`（`ctx.schedule` 服务） | 由 `plugins/goal` 进程内调用并封装为强制归属 `Goal` 的 `schedule_*`，不暴露无归属裸定时工具 |
| | MCP 连接器（`Connector`） | `dsh-mcp-manager` + `dsh-mcp-client` + `credentials` | 托管 `stdio` / `streamable-http` MCP Server，支持热增删改、启停、`probe` 与 `${credential:REF}` 脱敏托管；新增/启用外部 MCP 须用户确认 |
| | 技能加载（`Skill`） | `dsh-skill` + `dsh-skill-filesystem` + `dsh-tool-skill` | 两层热加载目录：`bundledSkillDir`（内置只读）+ `<DSH_HOME>/skills/`（用户/未来持续学习沉淀，同名覆盖内置，`includeDefaultRoots: false`）；只存办事流程，不存偏好事实或目标进展 |
| | 沙箱与权限审批底座 | `dsh-sandbox-policy` + `dsh-user-approval`（`ctx.approval`）+ `dsh-permission-presets` | 默认工作目录 `workspaceRoot = <WHALE_HOME>/workspace/`，默认预设 `workspace-write`（可动态 `registerWritableRoot` 放行 `Goal.paths`）；`Gateway` 注册为 `approval/request` answerer 透传至活跃通道 |
| **2. 统一抽象执行层** | `Worker` | 唯一一套 `worker_*`（5 动作，禁用 `dsh-tool-subagent`） | 详规见 [worker.md](worker.md) |
| **3. `whale-girl-bot` 独有插件** | 长期目标与定时（`plugins/goal`） | `goal_*`（5 动作）+ `schedule_*`（6 动作） | 详规见 [goal-and-schedule.md](goal-and-schedule.md) |
| | 个人记忆（`plugins/memory`） | **对 `HyperAgent` 0 专用工具**（CQRS 读写分离） | 详规见 [memory.md](memory.md) |
| | 跨通道发送与轻动作（`plugins/gateway`） | `channel_*`（3 动作） | 详规见 [gateway-and-channels.md](gateway-and-channels.md) |
| | 静默收口原语（`HyperAgent`） | `no_reply`（1 动作，零参数） | 详规见 [hyperagent-runtime.md](hyperagent-runtime.md) |

> **明确不接入**：`dsh-tool-ask-user`（缺少关键信息时直接用自然文字提问，不强绑结构化问答卡片）。

---

## 2. `HyperAgent` 完整工具速查总表

| 域 | 暴露给模型的工具 | 权威规格入口 |
|---|---|---|
| **`dsh` 原生工具** | `dsh-tool-fs`（读写/搜索/目录）、`dsh-tool-bash`、`dsh-tool-jobs`（`job_list / job_output / job_kill`）、`dsh-tool-web`、`dsh-tool-session-query`、`dsh-tool-todo`、`dsh-tool-skill` + 动态挂载的 MCP 工具 | 复用 `dsh` 官方包 |
| **统一执行层（5）** | `worker_spawn`、`worker_send`、`worker_list`、`worker_resume`、`worker_stop` | [worker.md](worker.md#2-worker_-工具精确规格5-动作) |
| **长期目标（5）** | `goal_create`、`goal_update`、`goal_list`、`goal_get`、`goal_log`（`Worker` 仅可见 `goal_get / goal_log`） | [goal-and-schedule.md](goal-and-schedule.md#2-goal_-工具精确规格5-动作) |
| **归属定时（6）** | `schedule_create`、`schedule_list`、`schedule_view`、`schedule_update`、`schedule_delete`、`schedule_run` | [goal-and-schedule.md](goal-and-schedule.md#3-归属定时工具规格schedule_6-动作仅-hyperagent-可调用) |
| **外部通道（3）** | `channel_list`、`channel_send`、`channel_action` | [gateway-and-channels.md](gateway-and-channels.md#4-channel_-工具精确规格3-动作) |
| **静默收口（1）** | `no_reply` | [hyperagent-runtime.md](hyperagent-runtime.md#4-静默收口原语no_reply) |
| **个人记忆（0）** | 无专用工具（每轮自动全量注入 `MEMORY.md`，L2 只读复用 `dsh-tool-fs`，写/改/删由后台单心流作业完成） | [memory.md](memory.md) |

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

## 4. System Prompt 全局行为铁律（以提示词替代重型代码防御）

1. **委派纪律**：委派前对模糊或高自由度任务用 1~2 句对齐意图；委派时必须传入 `Why + 反例`；派发后简短确认并结束回合，绝不循环轮询 `worker_list` 或编造进度。
2. **改方向 vs 终止**：不因执行慢就 `worker_stop`；改需求用 `worker_send(interrupt=true)`；不可逆操作在结果未知时绝不重复执行。
3. **定时授权边界**：用户同意一次性的事只建 1 个一次性任务；改为周期性必须另行确认日程。修改定时任务前先 `schedule_view`，完整修改后更新同一个 ID。
4. **防打扰筛选**：后台事件唤醒时，用户显式要求的结果必报；非显式请求的巡检，仅当存在实质新变化且值得打断时开口，否则调用 `no_reply()` 静默结束。
5. **通道路由纪律**：普通对话回复直接输出文字，绝不调用 `channel_send`；仅在显式跨通道送达时调用。
