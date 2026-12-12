# 慢环成长与动态架构规格（Feed · Learning · Dreaming）

> 本文件定义 Milestone 5 的三项正交慢环能力：**动态（`plugins/feed`）**、**持续学习（`plugins/learning`）**、**异步深度推断与自身记忆（`plugins/dream` + `self/`）**。
> 术语见 [术语表](../GLOSSARY.md)；事实记忆底座见 [个人记忆架构规格](memory.md)；后台例行活动底座见 [HyperAgent 内部运行时架构](hyperagent-runtime.md)；应用内地址见 [`whale://` 协议](whale-uri.md)。

---

## 1. 设计原则

1. **三层认知物理隔离（不可逾越底线）**：
   - **事实层（`<WHALE_HOME>/memory/`）**：`MEMORY.md` / `notes/` / `topics/`，由 `plugins/memory` 独占维护，100% 无推测、可溯源原文。
   - **推断层（`<WHALE_HOME>/self/dreams/`）**：由 `plugins/dream` 维护，站在事实与原文之上做**有证据锚点的合理推测**（异步 System 2）；**只读事实层，严禁回写污染事实层**。
   - **自身记忆层（`<WHALE_HOME>/self/SELF.md`）**：她自己的经历与成长脉络，与“关于用户的事实”物理分离。
2. **动态是朋友圈式异步表达通道，而非机制汇报口**：桌面聊天、桌宠、飞书与「动态（`feed`）」同为主体的表达与感知面。「动态」承载她日常随手分享的短文、图片、视频与卡片，纯拉取式浏览、零弹窗；后台机制（如 `dream`）若有值得分享的想法，也以她的自然口吻发普通动态，不在前台暴露内部机制分类或审计 `refs`。
3. **草稿确认制（主对话审批闭环）**：持续学习只生成技能草稿，并向**主对话**发送一张可交互的技能审批卡（含草稿预览与「采纳生效 / 丢弃」）；仅在用户显式点击「采纳生效」后原子落入正式技能目录，点击「丢弃」即归档，零隐式自改，不污染动态流。
4. **高内聚小模块 + 极简显式契约**：三项能力全部作为独立 Cordis 插件实现，零改动 `host/life.mjs`，经 `ctx.whaleHttp` 自注册 HTTP 路由（自动走 `/gateway/host/*` 透传），经 `/whale/events` 推送实时增量。
5. **后台域统一运行规范（对齐 `Memory` 基准）**：每个主动后台域在 DSH 后台拥有独立的工作区目录、独立的最小权限后台 Preset、标准的 `<域>:<动作>` Routine Key 与 `<中文动作> · <YYYY-MM-DD>` 会话标题：
   - **Memory**：工作区 `记忆`（`<WHALE_HOME>/memory`）、Preset `whale-memory`、`memory:capture`（`沉淀 · <日期>`）/ `memory:semantic`（`整理 · <日期>`）；
   - **Learning**：工作区 `持续学习`（`<WHALE_HOME>/learning`）、Preset `whale-learning`（只读 `memory/` 与 `goals` + `learning_propose` 工具，禁直接写 `skills/`）、`learning:review`（`复盘 · <日期>`）；
   - **Dream**：工作区 `做梦反思`（`<WHALE_HOME>/self`）、Preset `whale-dream`（只读 `memory/` 与 `goals`，只写 `self/` + `dream_publish` 工具，严禁写 `memory/`）、`dream:reflect`（`推断 · <日期>`）；
   - **Worker**：工作区 `后台任务`、会话标题采用 `<触发来源> · <任务摘要>`（触发来源 ∈ `对话` / `定时` / `主动`），同样接入 `ctx.debugRegistry` 可观察面。
6. **去「聊天窗口中心论」· 多交互面统一主体**：桌面聊天、桌宠、飞书与「动态（`feed`）」全部是同一个主体的感知与表达面。点赞通过 `registerContextInjector` 静默注入上下文（不唤醒额外回合），留言与 `desktop / pet / feishu` 共用同一条 `whale:inbound` + 纯用户原话入站通道（零正则）；主助手复用统一的 `channel_send(channel="feed", reply_to=entryId, text=...)` 原地回复留言或发新动态，不增设专用工具。

---

## 2. `plugins/feed` · 动态（朋友圈式异步表达通道）

### 2.1 存储布局
- 目录：`<WHALE_HOME>/feed/`
  - `entries.jsonl`：单调追加的动态记录（单行 JSON；点赞 `liked` 或评论追加通过幂等重写持久化）。
  - `state.json`：`{ readCursor: string | null, updatedAt: string }`，记录用户已读游标，用于计算 L1「动态」的轻量未读数。
  - `preferences.md`：用户用自然语言编写的「动态版块说明」，所有发帖 Agent 发动态前只读参考。

### 2.2 `FeedEntry` 显式契约
```ts
interface FeedMedia {
  kind: 'image' | 'video'
  url: string                 // 本地路径或 data:/https: 地址
  alt?: string
}

interface FeedEntry {
  id: string                  // 例如 fd_<timestamp36>_<rand6>
  ts: string                  // ISO-8601
  author: string              // 默认 'whale'
  body: string                // 自然短文（无默认标题；支持轻 Markdown 与行内链接）
  media?: FeedMedia[]         // 可选图片 / 视频附件
  card?: RichCardSpec         // 可选富媒体 / 交付物 / 小组件卡片（复用 RichCard）
  liked?: boolean
  comments?: FeedComment[]
}
```
> 历史 `entries.jsonl` 中的旧 `kind === 'proposal'` 条目在列表接口中过滤不展示；旧 `image` 字段读取时自动映射为 `media: [{ kind: 'image', url }]`。

### 2.3 Cordis 服务契约（`ctx.feed`）
- `post(input)`：校验正文或附件非空、生成唯一 `id` 与 `ts`，原子追加写入 `entries.jsonl`，并通过宿主事件总线发射 `feed/updated`。
- `list({ limit?, before? })`：倒序分页返回 `{ entries, unreadCount, readCursor, nextCursor }`（过滤历史 `proposal` 条目）。
- `markRead(entryId?)`：将 `readCursor` 推进至最新或指定 `entryId`，发射 `feed/updated`。

### 2.4 HTTP 路由（经 `ctx.whaleHttp` 自注册）
- `GET /whale/feed?limit=&before=` → 返回列表、`unreadCount` 与 `nextCursor`。
- `POST /whale/feed/read` `{ entryId? }` → 推进已读游标。
- `POST /whale/feed/like` `{ entryId, liked? }` → 点赞/取消点赞，发射统一交互面信号 `whale/surface-event`（`surface: 'feed', kind: 'reaction'`）。
- `POST /whale/feed/comment` `{ entryId, body }` → 用户在帖子下留言，落盘 `entry.comments[]` 并发射统一交互面信号 `whale/surface-event`（`surface: 'feed', kind: 'comment'`）。
- `GET / POST /whale/feed/preferences` → 读写 `<WHALE_HOME>/feed/preferences.md`（动态版块偏好说明）。

### 2.5 桌面端呈现（L1「动态」）
- L1 导航紧跟「对话」下方：`对话 ⌘1 / 动态 ⌘2 / 目标 ⌘3 / 文件 ⌘4 / 笔记 ⌘5 / 记忆 ⌘6 / 后台 ⌘7`。
- 侧栏仅在 `unreadCount > 0` 时显示克制小圆点，绝不发系统通知或弹窗。
- **无边框朋友圈式时间线**：去掉顶部机制分类分段条与身份后缀；居中单栏流，左侧鲸鱼娘头像，右侧顶部左侧名字、右侧 `tabular-nums` 相对时间；正文无默认标题，超过 5 行自动折叠并显示「展开全文 / 收起」；下方支持图片网格、视频或内嵌 `RichCard` 卡片；底部 3 项轻量操作栏（`💬 数量` 展开无框时间线评论与顶部回复行、`♡` 点赞不显示数字、`Share` 一键带入对话）。
- 右上角提供极轻的「动态偏好设置」按钮，编辑 `<WHALE_HOME>/feed/preferences.md`。

---

## 3. `plugins/learning` · 持续学习（草稿确认制）

### 3.1 存储与目标边界
- **草稿目录**：`<WHALE_HOME>/learning/drafts/<draftId>.json`，保存 `{ draftId, kind, name, summary, content, reason, refs, status, createdAt, resolvedAt?, appliedPath? }`。
- **采纳后的唯一合法落盘目标**（严禁越界写代码或任意路径）：
  - `kind === 'skill'`：校验 `name` 为安全 slug（`/^[a-z0-9][a-z0-9-]{0,62}$/`），原子写入 `<WHALE_HOME>/skills/<name>/SKILL.md`（若已存在同名文件，先在 `<WHALE_HOME>/learning/backups/` 留一份时间戳备份再覆盖）。

### 3.2 两条触发路径
1. **主助手显式工具（`learning_propose`）**：
   - 参数：`{ kind?: 'skill', name, summary, content, reason, refs? }`。
   - 行为：校验名称与非空正文 → 落盘草稿 → 向主对话 `cardStore` 推送一张技能草稿审批卡（展示名称、摘要、原因与完整 `SKILL.md` 预览，提供「丢弃 / 采纳生效」两个动作）→ 返回 `{ draftId, cardId, status: 'pending' }`。
2. **后台例行作业（`learning:review`）**：
   - 挂接 `ctx.routines`（在 L1「后台」展示、可独立开关），空闲/定期只读扫描近期结案 `Goal` 与 `notes/`；仅当识别出可复用的重复流程时调用同一草稿提案流程，无发现即静默收口。

### 3.3 HTTP 路由与服务契约（`ctx.learning`）
- `propose(input)` / `getDraft(draftId)` / `listDrafts(status?)` / `accept(draftId)` / `discard(draftId)`。
- `GET /whale/learning/draft?id=<draftId>`：供主对话审批卡展开预览草稿正文与现存版本的对比摘要。
- 主对话卡片动作（`POST /whale/card-action`）：当动作携带 `learningDraftId`（`accept` / `discard`）时，直接委托 `ctx.learning` 原子落盘或丢弃，并结算卡片为已处理状态。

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
     - 留下真正高信噪比的推断写入 `<WHALE_HOME>/self/dreams/<YYYY-MM-DD>.md`（含原文证据引用）。
   - 若存在值得用户看到的高价值洞察，最多向 `ctx.feed` 以她的自然口吻推送 **1 条**普通动态（无报告标题、不在前台暴露 `refs` 审计胶囊，证据链保留在 `self/dreams/` 归档中）；否则静默完成，绝不为了刷存在感硬发。

### 4.2 自身记忆（`SELF.md`）与 L1「记忆」双分区
- 目录：`<WHALE_HOME>/self/`
  - `SELF.md`：她的经历与成长笔记（与 `MEMORY.md` 物理隔离）。
  - `dreams/<YYYY-MM-DD>.md`：每日做梦推断归档（保留完整 `refs` 原文证据锚点，不混入「记忆」事实库）。
- **L1「记忆」统一三栏目录映射**（`知识 | 日志 | 人格`）：
  1. **知识**：`topics/`（专题）+ `skills/`（技能）；
  2. **日志**：`notes/`（每日）+ `dreams/`（做梦）；
  3. **人格**：`记忆`（`MEMORY.md`、`SELF.md`）+ `三观`（`IDENTITY.md`、`WORLD.md`、`VALUES.md`、`SOUL.md`）。
- 后台例行作业 `dream:reflect` 挂接 `ctx.routines`，在 L1「后台」作为独立 Agent/例行项可见、可开关、可手动触发一次运行用于调试验收。

---

## 5. 验收与测试契约（黑盒契约 + 边界白盒）

1. **`plugins/feed` 契约测试**：追加、倒序分页（过滤历史 `proposal` 条目）、`media[]` / `card` 持久化与旧 `image` 兼容、`unreadCount` 与 `markRead` 幂等性、重启后持久化恢复、`whale://feed` 解析。
2. **`plugins/learning` 契约与安全边界测试**：`name` 路径穿越/非法字符拦截（表格驱动）、草稿未采纳前正式技能目录零变更、`propose` 向主对话生成审批卡、采纳后原子落盘且同名覆盖自动备份、丢弃后状态终结不可重复采纳。
3. **`plugins/dream` 物理隔离与 2 阶管线测试**：验证 `dream:reflect` 严禁写入 `<WHALE_HOME>/memory/`（只读验证）、1 阶候选经 2 阶证伪过滤后最多发 1 条普通动态、无高价值发现时发 0 条动态、每条落盘归档推断带 `refs` 证据字段。
4. **真 `.app` E2E**：L1「动态」无框时间线与长文折叠渲染、`learning_propose` → 主对话审批卡出现 → 点击「采纳生效」后正式 `SKILL.md` 落盘且卡片结算、点击「带入对话」正确跳转并带引用。
