# 统一执行层规格（`Worker`）

> 本文件定义统一后台执行抽象 `Worker` 的驱动边界、`worker_*`（4 动作）工具契约、`WorkerSummary` 归一化结构与回传机制。
> 术语口径见 [术语表](../GLOSSARY.md)；全局工具总览见 [工具底座与能力边界规格](tools-spec.md)。

---

## 1. 核心架构原则

- **唯一统一执行面**：所有后台执行体（无论底层由内置同进程 `dsh`、`claude`、`codex` 或远端配对 `dsh` 实现）均通过**唯一一套** `worker_*` 4 动作接口暴露给 `HyperAgent`。在 preset 中禁用 `dsh-tool-subagent`，不同时向模型暴露两套重叠工具（`work_adopt` 外部会话接管暂不纳入）。
- **内置默认同进程 Worker（零配置开箱即用）**：不指定 `driver`（或 `driver: 'local'`）时，直接在本宿主 `dsh` 进程内通过 `ctx.sessionController` 创建 `standard` 预设异步子会话执行，零外部配对依赖、且执行轨迹可直接在 DSH 后台查看；`claude`、`codex` 与已配对远端 `dsh` 保留为可选 `driver`。
- **与 `Goal` 零 API 耦合**：`Worker` 负责“把一件具体事异步做完”，不绑定 `Goal` 状态机；若任务需要记录进展，由 `HyperAgent` 在 prompt 中告知 `goal_id`，`Worker` 仅可按需调用只读 `goal_get` 与受限追加 `goal_log`。
- **运行时自动回传与释放（事件解耦）**：`Worker` 跑完后，插件发射标准 Cordis 事件 `ctx.emit('worker/completed', ...)` 并自动释放进程与资源；编排层订阅该事件后，把带时间戳的结果摘要通过 `dsh` 标准 context 注入此刻最新的 `HEAD` 会话（超长产出落盘并附路径，用 `dsh-tool-fs` 读取），不需要专门的 `worker_read` 或手动回收，也避免 `plugins/worker` 反向耦合 `HEAD`。
- **降权执行身位**：`Worker` 看不到主助手专属的 `worker_*`、`goal_create / goal_update`、`schedule_*`、`channel_*` 与前台/身份层工具。
- **前台状态绑定**：标题栏“后台在做”严格且仅绑定存在 `status === 'running'` 的 `Worker`（绝不因 `Goal` 处于 `active` 或后台静默 `Background Routine` 而亮起）。

---

## 2. `worker_*` 工具精确规格（4 动作）

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `worker_spawn` | `prompt`: `string`（必填，自包含自然语言任务书：目标 + 输入/输出路径 + Why 与反例）<br>`driver`: `string`（可选，省略走默认驱动）<br>`workspace`: `string`（可选，工作目录） | `{ worker_id: string, status: 'running', owner: OwnerRef }` | 异步派发，不阻塞对话；完成后结果通过 `worker/completed` 自动送回当前 `HEAD` 会话，进程与资源由运行时自动释放，禁止轮询。 |
| `worker_send` | `worker_id`: `string`（必填）<br>`message`: `string`（可选，传空字符串或省略时表示从断点恢复 `interrupted` 状态的 Worker）<br>`interrupt`: `boolean`（可选，默认 `false`） | `{ accepted: boolean, worker_id: string, status: 'running' }` | 异步追加指示或恢复已中断的 Worker；`interrupt: true` 时先打断当前步骤再执行新指示，取代旧 `steer / followup / queue / resume`。 |
| `worker_list` | `limit`: `number`（可选，默认 `20`） | `{ active: WorkerSummary[], recent: WorkerSummary[] }` | 返回归一化 4 态（只读查看，不是通信手段）；仅按需查一次，禁止循环轮询。 |
| `worker_stop` | `worker_id`: `string`（必填） | `{ worker_id: string, status: 'interrupted' }` | 仅用于强制中止仍在 `running` 的 `Worker`（急刹车）；已完成任务由运行时自动释放，无需手动调用。改方向用 `worker_send(interrupt=true)`。走 `ctx.approval` 权限策略。 |

---

## 3. `WorkerSummary` 归一化结构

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
