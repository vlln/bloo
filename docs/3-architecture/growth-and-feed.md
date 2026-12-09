# 慢环成长与动态架构规格（Feed · Learning · Dreaming）

> 本文件定义 Milestone 5 的三项正交慢环能力：**动态（`plugins/feed`）**、**持续学习（`plugins/learning`）**、**异步深度推断与自身记忆（`plugins/dream` + `self/`）**。
> 术语见 [术语表](../GLOSSARY.md)；事实记忆底座见 [个人记忆架构规格](memory.md)；后台例行活动底座见 [HyperAgent 内部运行时架构](hyperagent-runtime.md)；应用内地址见 [`whale://` 协议](whale-uri.md)。

---

## 1. 设计原则

1. **三层认知物理隔离（不可逾越底线）**：
   - **事实层（`<DSH_HOME>/memory/`）**：`MEMORY.md` / `notes/` / `topics/`，由 `plugins/memory` 独占维护，100% 无推测、可溯源原文。
   - **推断层（`<DSH_HOME>/self/dreams/`）**：由 `plugins/dream` 维护，站在事实与原文之上做**有证据锚点的合理推测**（异步 System 2）；**只读事实层，严禁回写污染事实层**。
   - **自身记忆层（`<DSH_HOME>/self/SELF.md`）**：她自己的经历与成长脉络，与“关于用户的事实”物理分离。
2. **慢环统一出口，零打扰主对话**：后台反思、巡检发现与技能草稿提议统一写入 `plugins/feed`（「动态」），纯拉取式浏览；绝不弹窗、不强塞主对话；用户感兴趣时可一键「带入对话」。
3. **草稿确认制（人在宏观环里拍板）**：持续学习只生成草稿，经用户在「动态」中显式点「采纳」后才原子落入正式技能或执行器模板目录；点「丢弃」即归档，零隐式自改。
4. **高内聚小模块 + 极简显式契约**：三项能力全部作为独立 Cordis 插件实现，零改动 `host/life.mjs`，经 `ctx.whaleHttp` 自注册 HTTP 路由（自动走 `/gateway/host/*` 透传），经 `/whale/events` 推送实时增量。
5. **后台域统一运行规范（对齐 `Memory` 基准）**：每个主动后台域在 DSH 后台拥有独立的工作区目录、独立的最小权限后台 Preset、标准的 `<域>:<动作>` Routine Key 与 `<中文动作> · <YYYY-MM-DD>` 会话标题：
   - **Memory**：工作区 `记忆`（`<DSH_HOME>/memory`）、Preset `whale-memory`、`memory:capture`（`沉淀 · <日期>`）/ `memory:semantic`（`整理 · <日期>`）；
   - **Learning**：工作区 `持续学习`（`<DSH_HOME>/learning`）、Preset `whale-learning`（只读 `memory/` 与 `goals` + `learning_propose` 工具，禁直接写 `skills/`）、`learning:review`（`复盘 · <日期>`）；
   - **Dream**：工作区 `做梦反思`（`<DSH_HOME>/self`）、Preset `whale-dream`（只读 `memory/` 与 `goals`，只写 `self/` + `dream_publish` 工具，严禁写 `memory/`）、`dream:reflect`（`推断 · <日期>`）；
   - **Worker**：工作区 `后台任务`、会话标题采用 `<触发来源> · <任务摘要>`（触发来源 ∈ `对话` / `定时` / `主动`），同样接入 `ctx.debugRegistry` 可观察面。
6. **去「聊天窗口中心论」· 多交互面统一主体**：桌面聊天、桌宠、飞书与「动态（`feed`）」全部是同一个主体的感知与表达面。动态上的点赞（`liked`）与留言（`comments`）不写点对点硬编码胶水，而是发射统一的交互面感知事件（`whale/surface-event`）汇入主体与慢环；主助手可通过 `feed_reply(entryId, body)` 在原帖子下直接回复留言，或静默收口。

---

## 2. `plugins/feed` · 动态流（慢环出口）

### 2.1 存储布局
- 目录：`<DSH_HOME>/feed/`
  - `entries.jsonl`：单调追加的动态记录（单行 JSON；状态变更如点赞 `liked` 或提案 `accepted`/`discarded` 通过幂等重写持久化）。
  - `state.json`：`{ readCursor: string | null, updatedAt: string }`，记录用户已读游标，用于计算 L1「动态」的轻量未读数。
  - `preferences.md`：用户用自然语言编写的「动态版块说明」，所有发帖 Agent 发动态前只读参考。

### 2.2 `FeedEntry` 显式契约
```ts
type FeedEntryKind = 'thought' | 'dream' | 'proposal'
type ProposalStatus = 'pending' | 'accepted' | 'discarded'

interface FeedEntry {
  id: string                  // 例如 fd_<timestamp36>_<rand6>
  ts: string                  // ISO-8601
  author: string              // Agent id，如 'whale' | 'dream' | 'learning'
  kind: FeedEntryKind
  title?: string              // 可选短标题（1 行）
  body: string                // Markdown 简短正文，可含 whale:// 链接
  refs?: string[]             // 原文/证据溯源锚点（whale://... 或相对事实路径）
  proposal?: {
    draftId: string           // 指向 plugins/learning 的草稿 id
    targetKind: 'skill' | 'worker-template'
    targetName: string        // 技能名或 worker-<slug>
    status: ProposalStatus
    resolvedAt?: string
    appliedPath?: string      // 采纳后落盘路径
  }
}
```

### 2.3 Cordis 服务契约（`ctx.feed`）
- `post(input)`：校验字段、生成唯一 `id` 与 `ts`，原子追加写入 `entries.jsonl`，并通过宿主事件总线发射 `feed/updated`。
- `list({ limit?, before?, kind? })`：倒序分页返回 `{ entries, unreadCount, readCursor, nextCursor }`。
- `markRead(entryId?)`：将 `readCursor` 推进至最新或指定 `entryId`，发射 `feed/updated`。
- `updateProposalStatus(entryId, patch)`：由 `plugins/learning` 在采纳/丢弃完成后回写提案状态，保持 `entries.jsonl` 与草稿状态一致。

### 2.4 HTTP 路由（经 `ctx.whaleHttp` 自注册）
- `GET /whale/feed?limit=&before=&kind=` → 返回列表、`unreadCount` 与 `nextCursor`。
- `POST /whale/feed/read` `{ entryId? }` → 推进已读游标。
- `POST /whale/feed/like` `{ entryId, liked? }` → 点赞/取消点赞，发射统一交互面信号 `whale/surface-event`（`surface: 'feed', kind: 'reaction'`）。
- `POST /whale/feed/comment` `{ entryId, body }` → 用户在帖子下留言，落盘 `entry.comments[]` 并发射统一交互面信号 `whale/surface-event`（`surface: 'feed', kind: 'comment'`）。
- `GET / POST /whale/feed/preferences` → 读写 `<DSH_HOME>/feed/preferences.md`（动态版块偏好说明）。
- `POST /whale/feed/proposal` `{ entryId, decision: 'accept' | 'discard' }` → 委托 `plugins/learning` 执行采纳或丢弃，并回写动态状态。

### 2.5 桌面端呈现（L1「动态」）
- L1 导航紧跟「对话」下方：`对话 ⌘1 / 动态 ⌘2 / 目标 ⌘3 / 文件 ⌘4 / 笔记 ⌘5 / 记忆 ⌘6 / 后台 ⌘7`。
- 侧栏仅在 `unreadCount > 0` 时显示克制小圆点，绝不发系统通知或弹窗。
- **无边框朋友圈式时间线**：居中单栏流，左侧鲸鱼娘头像，右侧直接呈现加粗标题 + 简洁短评（Markdown + 行内链接）+ 可选圆角配图 + 右上角极轻的相对时间（`7小时前` / `1天前`）+ 底部极轻的 `♡` 点赞与 `💬 讨论`（带引用跳回 `whale://chat`）。
- 右上角提供极轻的「动态版块说明」偏好弹窗按钮，编辑 `<DSH_HOME>/feed/preferences.md`；`kind === 'proposal'` 条目以内嵌紧凑附件块展示草稿预览与「采纳 / 丢弃」。

---

## 3. `plugins/learning` · 持续学习（草稿确认制）

### 3.1 存储与目标边界
- **草稿目录**：`<DSH_HOME>/learning/drafts/<draftId>.json`，保存 `{ draftId, kind, name, summary, content, reason, refs, status, createdAt, resolvedAt?, appliedPath? }`。
- **采纳后的唯一合法落盘目标**（严禁越界写代码或任意路径）：
  - `kind === 'skill'`：校验 `name` 为安全 slug（`/^[a-z0-9][a-z0-9-]{0,62}$/`），原子写入 `<DSH_HOME>/skills/<name>/SKILL.md`（若已存在同名文件，先在 `<DSH_HOME>/learning/backups/` 留一份时间戳备份再覆盖）。
  - `kind === 'worker-template'`：校验 `name` 为安全 slug（自动规范为 `worker-<slug>`），原子写入 `<DSH_HOME>/worker-templates/<worker-slug>.md`（或宿主约定的模板配置目录，作为可扩展执行器模板源）。

### 3.2 两条触发路径
1. **主助手显式工具（`learning_propose`）**：
   - 参数：`{ kind: 'skill' | 'worker-template', name, summary, content, reason, refs? }`。
   - 行为：校验名称与非空正文 → 落盘草稿 → 调用 `ctx.feed.post({ author: 'whale', kind: 'proposal', ... })` → 返回 `{ draftId, entryId, status: 'pending' }`。
2. **后台例行作业（`learning:review`）**：
   - 挂接 `ctx.routines`（在 L1「后台」展示、可独立开关），空闲/定期只读扫描近期结案 `Goal` 与 `notes/`；仅当识别出可复用的重复流程时调用同一草稿提案流程，无发现即静默收口。

### 3.3 HTTP 路由与服务契约（`ctx.learning`）
- `propose(input)` / `getDraft(draftId)` / `listDrafts(status?)` / `accept(draftId)` / `discard(draftId)`。
- `GET /whale/learning/draft?id=<draftId>`：供「动态」卡片展开预览草稿正文与与现存版本的对比摘要。

---

## 4. `plugins/dream` 与 `self/` · 异步深度推断与自身记忆

### 4.1 定位与双阶极薄管线
`Dreaming` 是脱离实时对话压力的**异步 System 2 推断层**：针对自然聊天中碎片化、隐含情绪或表达不充分的输入，在离线/闲置时段站在事实原文之上进行多视角深度解读。

为防止多层嵌套推断导致价值递减与幻觉滚雪球，管线**封顶 2 阶**（且保持极薄、未来基座模型升级时可随时合并或消融）：

1. **1 阶 · 广度发散（多视角候选推断）**：
   - 只读输入：`MEMORY.md`、近期 `notes/`、活跃与近期 `Goal`、`SELF.md`。
   - 从 3 个正交视角各自生成候选推断，**每条必须附带具体原文/事实证据锚点（`refs`）**：
     - **隐含意图与未明说的卡点**：表层琐碎对话背后真正在推进或消耗精力的事；
     - **跨事件与跨目标关联**：看似分散的多条笔记/目标之间的隐性联系；
     - **盲区与换角度建议**：当前路径下可能被忽略的风险或更轻的做法。
2. **2 阶 · 深度收敛（批判性证伪与提纯）**：
   - 拿 1 阶候选对照原文事实做批判性核查：
     - 缺乏原文支撑、过度脑补的 → **直接剔除**；
     - 显而易见的车轱辘话 → **直接剔除**；
     - 留下真正高信噪比的推断写入 `<DSH_HOME>/self/dreams/<YYYY-MM-DD>.md`（含原文证据引用）。
   - 若存在值得用户看到的高价值洞察，最多向 `ctx.feed` 推送 **1 条** `kind: 'dream'` 动态；否则静默完成，绝不为了刷存在感硬发。

### 4.2 自身记忆（`SELF.md`）与 L1「记忆」双分区
- 目录：`<DSH_HOME>/self/`
  - `SELF.md`：她的经历与成长笔记（与 `MEMORY.md` 物理隔离）。
  - `dreams/<YYYY-MM-DD>.md`：每日做梦推断归档（推断层产物统一在 L1「动态 → 做梦」中浏览，不混入「记忆」页）。
- **L1「记忆」双分区展示**（保持「记忆」语义纯粹，不与推断混杂）：
  1. **关于你（事实）**：现有 `MEMORY.md`、`notes/`、`topics/`（无推测底座）。
  2. **她自己**：`<DSH_HOME>/self/SELF.md`。
- 后台例行作业 `dream:reflect` 挂接 `ctx.routines`，在 L1「后台」作为独立 Agent/例行项可见、可开关、可手动触发一次运行用于调试验收。

---

## 5. 验收与测试契约（黑盒契约 + 边界白盒）

1. **`plugins/feed` 契约测试**：追加、倒序分页、`unreadCount` 与 `markRead` 幂等性、重启后持久化恢复、`proposal` 状态回写、`whale://feed` 解析。
2. **`plugins/learning` 契约与安全边界测试**：`name` 路径穿越/非法字符拦截（表格驱动）、草稿未采纳前正式技能目录零变更、采纳后原子落盘且同名覆盖自动备份、丢弃后状态终结不可重复采纳。
3. **`plugins/dream` 物理隔离与 2 阶管线测试**：验证 `dream:reflect` 严禁写入 `<DSH_HOME>/memory/`（只读验证）、1 阶候选经 2 阶证伪过滤后最多发 1 条动态、无高价值发现时发 0 条动态、每条落盘推断带 `refs` 证据字段。
4. **真 `.app` E2E**：L1「动态」渲染、`learning_propose` → 动态卡片出现 → 点击「采纳」后正式 `SKILL.md` 落盘且卡片状态变为已采纳、点击「带入对话」正确跳转并带引用。
