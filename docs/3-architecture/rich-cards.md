# 富交互卡片系统架构（`Rich Cards`）

> 本文件是 `whale-girl-bot` 富文本卡片、沙箱 HTML Widget、双向动作回传与跨通道渐进降级的**唯一权威架构文档**。
> 通道传输与路由见 [gateway-and-channels.md](gateway-and-channels.md)；工具总索引见 [tools-spec.md](tools-spec.md)；视觉基线见 [ui-design-system.md](../2-design/ui-design-system.md)。

---

## 1. 设计定位与核心原则

1. **一套语义，多端渐进降级**：不按渠道分裂卡片体系，也不为迁就弱渠道阉割桌面端。Agent 永远只说一种渠道无关的语义语言（`CardSpec`）；各 `ChannelAdapter` 声明渲染能力，Gateway / Adapter 负责确定性降级。
2. **双轨极简表达（不搞垂类工具爆炸）**：
   - **Track A · 原生结构化卡（85% 高频默认）**：由极简扁平语义字段声明（标题、摘要、列表、步骤、文件、轻量输入、按钮），零拼错风险、原生深色/浅色哑光视觉、天然跨端映射飞书/Telegram。
   - **Track B · 沙箱 HTML Widget（15% 开放域逃生舱）**：用于交互图表、对比表、可勾选清单、时间轴等长尾场景，运行于受限 `iframe` 沙箱内并注入主题 Token 与极薄双向桥。
3. **正文与动作严格解耦**：宿主绝不对 Agent 的自然语言正文做正则解析；所有卡片一律走结构化工具（`artifact_deliver` / `card_send` / `card_update`）。
4. **独立成卡 + 最小兜底**：
   - 任何卡片在对话流中**强制独立成卡**，打断普通文字气泡合并，绝不塞进普通对话气泡里。
   - 每张卡（包括 Track B 的 HTML Widget）**必须携带 `title` + `summary`**，保证在任意弱通道与历史摘要中都不白屏、不失义。

---

## 2. 统一数据契约（`CardRecord`）

### 2.1 核心数据结构

```ts
interface CardRecord {
  card_id: string                              // 稳定 ID，用于 card_update 原地刷新与去重
  mode: 'structured' | 'html'                  // Track A 原生结构化卡 / Track B 沙箱 HTML Widget
  title: string                                // 必填：卡片主标题
  summary: string                              // 必填：1~2 句纯文本摘要（用于弱通道降级、pet 提示、已决兜底）
  status: 'active' | 'pending' | 'resolved' | 'expired' | 'cancelled'
  channel_id?: string                          // 目标投递通道（省略时留在主窗口对话）

  // Track A：原生结构化内容（均可选，按需组合）
  fields?: Array<{ label: string; value: string }>
  markdown?: string                            // 精炼正文（超长报告走 file + 阅读浮层）
  items?: Array<{                              // 列表 / 精选卡（如每日快讯、检索结果）
    title: string
    subtitle?: string
    url?: string
    thumbnail?: string
    action?: CardAction
  }>
  steps?: Array<{                              // 进度 / 状态时间线
    label: string
    state: 'done' | 'running' | 'pending' | 'failed'
    detail?: string
  }>
  file?: { path: string; name?: string; mime?: string } // 本地产物（artifact_deliver 统一产出此结构）
  inputs?: Array<{                             // 轻量表单控件（仅交互卡使用）
    name: string
    label: string
    kind: 'single_select' | 'multi_select' | 'text'
    options?: Array<{ value: string; label: string }>
    default?: string | string[]
    placeholder?: string
  }>
  actions?: CardAction[]                       // 底部按钮组（限 1~3 个，唯一 primary）

  // Track B：沙箱 HTML Widget（仅 mode === 'html'）
  html?: string                                // 内联 HTML 片段（或由 html_path 读取）
  html_path?: string                           // 本地自包含 HTML 文件路径
  height?: number                              // 初始高度（px，默认 240，范围 120~560）
  state?: Record<string, unknown>              // 持久化 Widget 状态（供双向同步与重启恢复）

  // 终态回执（5 态机）
  resolved_summary?: string                    // 已决折叠摘要（如 "✓ 已选择：每天 17:00"）
  resolved_payload?: Record<string, unknown>
  created_at: string
  updated_at: string
}

interface CardAction {
  id: string
  label: string
  style?: 'primary' | 'secondary' | 'danger'
  kind: 'open' | 'submit' | 'approve'          // 决定上行路径：纯本地 / 回传 Agent / 走 ctx.approval
  target?: string                              // kind === 'open' 时：本地路径 | https:// | whale:// 应用内资源（app:// 为兼容别名）
  payload?: Record<string, unknown>            // kind === 'submit' 时附带的结构化数据
}
```

### 2.2 与 `artifact_deliver` 的统一关系

- `artifact_deliver` 保留作为绑定 `Goal` 的语义交付入口，底层不再只拼纯文本，而是**直接构造一张 `mode: 'structured'` 的标准产物卡**（含 `title`、`summary`、`file`、`fields` 与 `open` 主按钮「阅读全文」），与 `card_send` 走同一渲染与持久化管线。

---

## 3. 工具精确规格（新增 2 动作）

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `card_send` | `title`: `string`（必填）<br>`summary`: `string`（必填，弱通道与历史兜底）<br>`mode`: `'structured' \| 'html'`（可选，默认 `'structured'`）<br>`channel`: `string`（可选，省略时留在主窗口对话）<br>`fields` / `markdown` / `items` / `steps` / `file` / `inputs` / `actions`（可选，Track A 字段）<br>`html` / `html_path` / `height` / `state`（可选，Track B 字段） | `{ card_id: string, delivered: boolean, channel_id: string, degraded?: boolean, error?: string }` | 发送一张独立富交互卡片（快讯列表、决策选择、轻表单、进度条或沙箱 HTML Widget）。若卡片已完整表达本轮回复，紧接调用 `no_reply()` 不重复刷文本。 |
| `card_update` | `card_id`: `string`（必填）<br>`status`: `'active' \| 'pending' \| 'resolved' \| 'cancelled'`（可选）<br>`title` / `summary` / `markdown` / `steps` / `items` / `actions` / `state` / `resolved_summary`（可选，增量合并） | `{ ok: boolean, card_id: string, status: string, error?: string }` | 按 `card_id` 原地刷新进度步骤、更新状态或取消未决提问卡（支持跨通道同步原地 patch，不刷屏发新消息）。 |

---

## 4. 双向通信、5 态机与持久化

### 4.1 下行与持久化（防重启与换窗退化）

- 宿主维护轻量持久化 `CardStore`（`<WHALE_HOME>/cards/cards.jsonl`，按 `card_id` 索引），记录每张卡的最新快照与 `status`。
- `card_send` / `card_update` / `artifact_deliver` 写入 `CardStore` 后经 Gateway SSE 推送 `card_upsert` 事件；前端拉取 `/gateway/history` 时，宿主将 `CardStore` 快照与对话历史按时间戳/引用对齐投影，确保**重启 App 或 `HEAD` 换窗后卡片仍完整呈现，绝不退化成纯文本**。

### 4.2 上行三路分流（`POST /gateway/card-action`）

| `action.kind` | 触发场景 | 执行路径 | 是否唤醒 LLM |
|---|---|---|---|
| **`open`** | 「阅读全文」、打开文件、打开外链、`whale://settings/model`、`whale://goal/<id>` 内部跳转（见 [whale-uri.md](whale-uri.md)） | 纯客户端执行（680px 阅读浮层 / 系统打开 / 应用内路由切换） | **否（零延迟、零费用）** |
| **`submit`** | 点击决策按钮、提交单选/多选/短文本表单、HTML Widget 调用 `window.whale.submit(payload)` | `POST /gateway/card-action` → Gateway 原子落盘 `5 态机`（`pending → submitting → resolved` 原地折叠 `resolved_summary`）→ 宿主通过 `agent.followup(..., source: { kind: 'card_action' })` 注入非 `user` 结构化事件唤醒 `HEAD` | **是（不污染 `user` 原始消息）** |
| **`approve`** | 敏感操作审批 | 直走现有 `ctx.approval` answerer 通道 | **否（直接恢复工具执行）** |

> 交互卡严格遵守 **5 态机**：`待处理（pending）→ 提交中（submitting）→ 已决（resolved，原地折叠 1~2 行摘要） / 已过期（expired） / 失败可重试`；断线重连或多端操作后已决卡片绝不回弹。

---

## 5. 跨通道能力声明与渐进降级真值表

各 `ChannelAdapter` 在现有 `capabilities: string[]` 中声明自身支持的卡片能力：
- `card:structured`：支持原生结构化卡片展示
- `card:interactive`：支持按钮/选择/表单回调
- `card:update`：支持按 `card_id` 原地更新
- `card:html`：支持沙箱 HTML Widget
- `card:app_nav`：支持 `whale://` 客户端内导航

| 卡片要素 | `desktop`（全量） | `feishu` / `slack`（`structured + interactive + update`） | `telegram`（`structured + interactive + update`） | 纯文本 IM（微信 / iMessage） | `pet` |
|---|---|---|---|---|---|
| **产物 / 列表卡** | 独立哑光卡 + 「阅读全文」680px 浮层 | 飞书卡片（JSON 2.0）：Markdown 要点与外链；本机文件只标注名字，在桌面端打开 | Markdown 列表 + 附件 | `title` + 编号要点 + 外链 + 附件 | 1 句 `summary` 轻提示，点击唤起主窗 |
| **按钮 / 表单卡** | 原生控件 + 5 态机 | 飞书按钮、下拉、文本输入（表单）；回调只认主人在原消息上的操作，复用 `/gateway/card-action` | Inline Keyboard 按钮 + 回调 | 文本列出编号选项，用户直接回复文字 | 同上 |
| **进度卡 + `card_update`** | 原地刷新步骤条 | `CardRecord` 任一端变更后原地 `PATCH` 同一条飞书消息 | 原地 `editMessageText` | **中间态静默不刷屏**，仅终态发 1 条汇总 | 仅终态轻提示 |
| **HTML Widget** | 内嵌沙箱 `iframe` + 展开浮层 | 降级为 `title` + `summary` 文本 | 降级为 `title` + `summary` + `.html` 附件 | 降级为 `title` + `summary` + `.html` 附件 | 1 句 `summary` 轻提示 |
| **`whale://` 导航按钮** | 客户端内跳转 | 自动省略 | 自动省略 | 自动省略 | 自动省略 |

- **桌面端无损总账本**：即使卡片是在弱通道触发并降级投递的，完整 `CardRecord` 仍保存在宿主机 `CardStore` 中；回到 `desktop` 打开主窗时永远看到 100% 完整卡片；任一端完成交互，其余端同步折叠收口。
- **轻量通道感知**：每条用户消息前的 `whale:inbound` 标明来源通道；各通道支持的卡片形态由 `channel_list` 的能力声明给出，她据此在弱通道优先使用 Track A 结构化卡。

---

## 6. 沙箱 HTML Widget 安全与主题协议（Track B）

- **严格沙箱隔离**：渲染在 `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` 中，**不授予 `allow-same-origin`**，禁止访问宿主 DOM、Cookie、localStorage 与本地 Tauri IPC；禁止未经声明的外链脚本加载。
- **主题无缝融入**：宿主在注入 HTML 时自动挂载当前亮/暗主题 CSS 变量（`--bg-surface`、`--text-primary`、`--text-secondary`、`--border-subtle`、`--accent`），确保 Widget 与哑光桌面壳浑然一体。
- **极薄 `postMessage` 桥（`window.whale`）**：
  - `window.whale.submit(payload, summary?)`：触发 `POST /gateway/card-action` 回传 Agent。
  - `window.whale.setState(partialState)`：持久化 Widget 交互态（重启保留）。
  - `window.whale.open(uri)`：请求客户端打开外部链接或本地文件（走客户端白名单校验）。
  - `window.whale.resize(height)`：在 `120~560px` 范围内自适应卡片高度，超长内容可点击卡片右上角「展开」进入 900px 大浮层。

---

## 7. 分期实现路线

| 阶段 | 交付范围 | 验收线 |
|---|---|---|
| **Phase 1 · 底座 + Track A 原生卡** | 统一 `CardRecord` + `CardStore` 持久化；对话流强制独立成卡（**修好 `artifact_deliver` 产物卡渲染**）；`card_send`（Track A）+ `card_update`；`/gateway/card-action` 5 态机与 `source: { kind: 'card_action' }` 回传；`whale://` 内导航；纯文本/`pet` 降级 | 发产物卡/快讯列表卡/决策选项卡独立呈现；点击提交折叠为已决摘要并唤醒 `HEAD`；重启 App 后卡片与已决态无损恢复 |
| **Phase 2 · Track B 沙箱 HTML Widget** | `card_send(mode='html')` 安全 `iframe` 沙箱、主题 CSS Token 注入、`window.whale` 双向桥、自适应高度与展开大浮层 | 沙箱内交互图表/清单可回传状态与动作；跨重启保留 `state`；沙箱无法访问宿主 Cookie/IPC |
| **Phase 3 · 飞书原生交互卡对齐** | `gateway/adapters/feishu-card.mjs` 将 `CardRecord` 编译为飞书卡片 JSON 2.0（按钮/下拉/文本表单、外链按钮，省略 `whale://` 与本机路径）；回调经 `card.action.trigger` 长连接复用 `/gateway/card-action`；`CardRecord` 变更后原地 `PATCH` | 飞书端操作后桌面端同一张卡同步折叠为已决，反之亦然；HTML Widget 降级为摘要文本 |
