# 个人记忆架构规格（`plugins/memory`）

> 本文件定义独立 Cordis 插件 `plugins/memory/` 的存储布局、CQRS 读写分离模型、Hot Cache 换入换出策略与整理流水线。
> 术语口径见 [术语表](../GLOSSARY.md)；后台单心流底座见 [HyperAgent 内部运行时架构](hyperagent-runtime.md)。

---

## 1. 核心原则：独立插件 + CQRS 读写分离

- **路径与宿主解耦**：`plugins/memory/` 是独立的 `dsh` 插件，默认存储根为 `<WHALE_HOME>/memory/`（`WHALE_HOME` 默认 `~/.whale`，支持通过插件配置覆盖）。
- **彻底读写分离（单一职责心流）**：
  - **`HyperAgent` 侧（0 专用 Memory 工具）**：每轮自动全量注入 `MEMORY.md`（不做静默截断）及记忆库只读根目录路径；需要深挖 L2 细节时直接复用 `dsh-tool-fs` 只读，翻阅过往对话记录统一使用精炼只读工具 `history_read`（按 `<id>#seq:<n>`、倒序 `tail` 或关键词直达）。`HyperAgent` 专注对话与推进事情，不持有任何记忆写/改/删工具。
  - **独立整理 Session（专用 Preset `whale-memory` + 独立工作区「记忆整理」）**：
    - 每次 `memory:capture` 或 `memory:semantic` 运行都会在 `<WHALE_HOME>/memory` 对应的独立工作区（`记忆整理`）下创建一个全新独立的 DSH Session（`whale-memory-capture-*` / `whale-memory-semantic-*`），在 DSH 左侧 Session 列表中原生可见，支持直接点开 `Chat | Trajectory` 审计完整思考、工具调用、文件改动与 Token 消耗。
    - 使用专用精简 Preset `whale-memory`：挂载记忆整理系统提示词（`plugins/memory/agent`）与独立跨区只读历史插件 `plugins/history-read`（`history_read`）、时间上下文（`dsh-time-context`）与文件读写/检索工具（`dsh-tool-fs` / `dsh-tool-fs-search`）；**不挂载**主助手人格、`worker_* / goal_* / channel_* / bash / web` 或受跨区限制的 `dsh-tool-session-query`。
    - 任何整理 run 都是一个多轮、不定次数的原子 Agent Session：触发 `memory:capture` 时 Runtime 仅传入源窗口 ID（不代读、不硬截断聊天文本），由 Memory Agent 自主调用 `history_read(ref="<id>", afterSeq=...)` 顺序翻阅过滤后的干净对话与工具摘要（每条自带精确 `seq` 序号），将带精确坐标 **`[src: <id>#seq:<n>]`** 的事实写入 `notes/` 并维护 `MEMORY.md` / `topics/`。
    - **L1 → L2 → L3 一跳直达索引**：`HyperAgent` 从 `MEMORY.md` → `notes/` 看到 `[src: <id>#seq:<n>]` 后，可直接调用 `history_read(ref="<id>#seq:<n>")` 一跳回溯原始对话上下文。**不维护跨 session 增量游标**。
- **严守记录边界（不存任务进度与系统内部规则）**：长期目标与瞬时进展由 [目标与归属定时规格](goal-and-schedule.md) 管理；`Memory` 只存放**关于用户及其外部世界**的稳定偏好、事实与关键决策，绝不将底层工具调用规范、排障流程、内部文件名或系统提示词规则写入 `MEMORY.md`。

---

## 2. 三级存储布局（`<WHALE_HOME>/memory/`）

```text
<WHALE_HOME>/memory/               # plugins/memory 存储根（对 HyperAgent 只读公开）
├── MEMORY.md                      # L1：Hot Cache + Index（< 300 行，每轮全量注入）
├── notes/                         # L2：按天事实日志（Episodic，只增不删，带 #seq 溯源坐标）
│   ├── 2026-11-26.md
│   └── 2026-11-27.md
└── topics/                        # L3：Wiki 式长期专题知识（按需抽象沉淀，初期可为空）
    └── <slug>.md
```

*(底层工作窗的原始对话 Transcript 作为证据源由 `dsh` 原生留存，通过统一精炼只读工具 `history_read` 按 `#seq` 一跳回溯。)*

### 2.1 L1：`MEMORY.md`（Hot Cache + Index，严格 `< 300` 行）

将高频热事实与 L2/L3 索引合二为一，实现高频信息 **0 跳直达**、专题/近期详情 **1 跳直达**：

```markdown
# MEMORY
> 记忆库根目录：`<WHALE_HOME>/memory`（只读；需要细节时用文件工具按下方路径直接读取）

## 核心偏好与稳定事实（Hot，0 跳直达）
- [pref] 回复保持简洁，先给结论再展开 (src: notes/2026-11-25.md)
- [fact] 主力开发机为 macOS，当前重点项目是 whale-girl-bot (src: notes/2026-11-26.md)

## 专题索引（L3 Wiki，1 跳直达）
- `topics/whale-girl-bot.md` — 架构决策、目录边界与工具规格
- `topics/people.md` — 协作成员与沟通偏好

## 近期日志索引（L2，最近 3–5 天，1 跳直达）
- `notes/2026-11-27.md` — 敲定独立 memory 插件与读写分离方案
```

### 2.2 L2：`notes/<YYYY-MM-DD>.md`（按天事实日志）

每条记录包含时间、类型、来源与压缩后的事实，既方便人工审阅又保留溯源能力：

```markdown
# 2026-11-27

- [14:20] [decision] [src: session:s_019#seq:42] 确定 Memory 拆为独立 Cordis 插件，读写分离，HyperAgent 不持写工具。
- [15:05] [pref] [src: session:s_019#seq:88] 不喜欢长篇铺垫，直接列要点。
```

### 2.3 L3：`topics/<slug>.md`（Wiki 式长期专题知识）

- **定位**：类似个人 Wiki 词条，围绕**长期稳定实体**（某位重要联系人、长期项目、稳定工作/生活规范）从多日 L2 笔记中提炼出的高密度稳定知识；暂不建立专题间的双向图谱链接（未来按需演进）。
- **建页时机**：当 `MEMORY.md` 接近 300 行，或同一长期实体在多日 `notes/` 中已积累出适合独立成篇的稳定知识时，由 `memory:semantic` 按需创建或更新；初期或尚无此类主题时保持 `topics/` 精简或为空即可。
- **词条写法**：按主题分节（如「概览」「稳定偏好与规范」「关键共识」），以当前有效结论为主体，合并旧说与冲突，只保留长期对未来协作有价值的提炼认知。

---

## 3. 快/慢双周期整理流水线（挂载至 `ctx.routines`）

`plugins/memory` 向宿主的 [例行活动底座](hyperagent-runtime.md#22-例行活动底座ctxroutines) 登记两个例行活动（自带单飞互斥锁、低优先级并发控制与运行台账）：

### 3.1 快整理（Episodic：`memory:capture`，被动无游标）
- **触发时机（两个“上下文即将清空”的时刻）**：
  1. `dsh` 即将执行原生 compaction 前；
  2. `HEAD` 发生长闲置/隔夜懒换窗（`head/rotated`）时。
- **输入与职责**：只接收该 session 当前模型可见的上下文（不管历史），无推测地提炼事实与偏好，**仅更新 `notes/<YYYY-MM-DD>.md` 与 `MEMORY.md`**；后台静默完成不发通知（若改了 `MEMORY.md`，`dsh` 注入机制会自动将最新内容/diff 带给新 `HEAD`）。

### 3.2 慢整理（Semantic：`memory:semantic`，每日一次定时）
- **触发时机**：每日固定时段定时触发（挂载在 `ctx.routines`）。
- **输入与职责**：读取近期 `notes/<YYYY-MM-DD>.md` + 现有 `topics/` + `MEMORY.md`，做**Semantic（语义）记忆整理**——将跨天沉淀的细节归类合并进 `topics/<slug>.md`、合并冲突与淘汰过时条目、确保 `MEMORY.md` 稳定保持在 `< 300` 行高密度热缓存。
