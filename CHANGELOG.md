# 变更记录

从 `AGENTS.md` 拆出来的部分：这里只写每个版本做了什么、踩了什么坑、实测到哪些数字。
**现在仍然成立的硬约束与纪律在 [AGENTS.md](AGENTS.md)**，找规则不要去翻这里。

## v0.9.0 (2026-12-04) — Milestone 3 封版

- **新增**
  - L1「资源库」（`⌘3`）：浏览与编辑她的记忆（核心记忆、每日笔记、专题）和跨目标的交付产物；保存时按内容哈希检测冲突，她在后台改过会提示并给出最新版本；编辑到一半切走视图草稿会保留。
  - 输入框 `@` 引用目标、执行器、技能、记忆与产物，以 `@[标题](句柄)` 内联发送，消息里显示为可点的芯片；退格一次删除整个芯片。
  - `/activity`、`/usage`、`/context`、`/memory`、`/skills` 本地查看命令：结果只在本地显示，不发给她、不进对话历史。
  - 心跳例行活动：`HEAD` 每回合结束后空闲满 30 分钟投递一次心跳，她可以开口、推进事情或 `no_reply()`；静默的心跳回合不出现在对话里。
  - 技能只读预览：设置页技能库与 `@技能` 芯片打开同一个应用内阅读浮层，不提供编辑。
  - `whale://` 统一资源定位（`app://` 兼容）：对话、目标、定时任务、执行器、资源库、技能、设置一跳直达；消息带 `{会话, seq}` 锚点，可跳到具体某条消息；外部渠道自动去掉内部链接。
- **改进**
  - 后台活动统一清单：例行活动、定时任务、执行器由宿主汇总成一份，设置页与 `/activity` 共用；每个例行活动都可开关，状态持久保存。用户可见名称统一为「后台活动」。
  - 后端报错改写成可读文案，宿主启动期间自动重试；桌面端在线状态按真实连接判断。
- **修复**
  - 同版本号的 `.app` 也会按插件包 SHA-256 判断并重装插件，开发构建不再出现前端新、宿主旧。
  - 设置页“上次运行”一直为空（读错了台账字段）。
  - 资源库只列出最近 14 篇每日笔记。
  - 点记忆/技能芯片卡在“正在读取产物…”；宿主 4xx 不再被当作连接失败重试。

## v0.8.0 (2026-12-03) — Milestone 2 封版

- **核心架构与插件底座**
  - 落地 `HEAD` 指针换窗、Rotate Handoff 与统一只读 `history_read`，以及 `no_reply()` 静默原语。
  - 收敛独立插件底座：`plugins/goal`（目标与归属定时任务管理/换窗重绑/暂停恢复/删除）、`plugins/memory`（CQRS 读写分离 + 后台 `捕获` / `整理` 例行作业）、`plugins/worker`（内置 Worker 独立「后台任务」工作区 + 4 动作接口）、`ctx.routines` 单心流调度与 `ctx.approval` 审批透传。
  - 统一上下文注入协议（`<system-reminder>` + 变更 diff 注入）、纯化系统提示词与 Skill 目录隔离；统一单出口路由与 SSE 按通道过滤，根治 `desktop` / `pet` 复读。
- **桌面端产品化与富交互体验**
  - 落地三栏主界面（对话 / 目标 / 设置 + L3 助手档案与记忆）、微信风格独立气泡下方引用与点击跳转、统一 64px 产物行高与外链系统浏览器打开。
  - 新增对话顶栏 **Worker 运行态活跃胶囊 + Popover**（实时耗时与一键停止，不跳开发者后台）。
  - 落地 **Rich Cards Phase 1 & 2**：统一 `CardRecord` / `CardStore`、Track A 原生结构化卡与 `artifact_deliver` 独立卡片化、Track B 严格沙箱 HTML Widget（`sandbox="allow-scripts"` + CSP + 亮/暗主题变量 + `window.whale` 双向桥 + 900px 展开浮层）。
- **发布 Pipeline 与版本对齐**
  - 统一 `host` / `app` / `tauri.conf.json` / `Cargo.toml` 四处版本号至 `0.8.0`，收口 `scripts/build-app.sh`（全量隔离测试 + SHA-256 强核验）与 `scripts/install-app.sh`（显式授权装机）。

## 产品化 0.7.x：Tauri app 接管整套运行栈（2026-11-23 实测）

- **形态**：「鲸鱼娘.app」 = React 前端 + `src-tauri` 编排层 + 内嵌 `whale-girl-bot.tgz`。
  首启自检 `dsh` → 建隔离 `DSH_HOME`（`~/Library/Application Support/whale-girl`，
  `WHALE_ROOT` 可覆盖）→ `dsh plugin` 装包 → spawn `dsh --profile whale-day` 与 gateway →
  work key 自动注入前端，用户从不手输。
- **实测坑位（编排必须处理）**：
  - 裸 `plugin add` 建的 profile 基座是 `dsh-base` 无 web UI；必须先
    `--from-default-profile web --dump-config` 建 profile。
  - 每次 `plugin remove/add` 会把 `dsh.profile.bundles` 重置回模板，把 `whale-girl-bot` 踢掉；
    装完要幂等写回 bundles，否则 whale 一行不挂、`ui.json` 永不出现。
  - `plugin add` 遇 `ERR_PNPM_IGNORED_BUILDS`（如 protobufjs）退出码 1 但包已装好；
    成功判据以 `node_modules/whale-girl-bot/package.json` 版本为准，不是退出码。
  - GUI 启动的 PATH 是 launchd 最小集（`/usr/bin:/bin:/usr/sbin:/sbin`），没有 node；
    dsh 是 `#!/usr/bin/env node` 脚本，`find_dsh` 的探活必败。app 自己探测
    `WHALE_NODE_BIN` / `~/.local/share/pi-node/*/bin` / homebrew 下的 node，
    增补 PATH 传给全部子进程（`augmented_path`，2026-11-23 真实 .app 首跑踩中）。
- **退役**：PyObjC 桌宠退出产品入口，`desktop/pet/` 留作素材档案不再分发；`deploy.sh`
  不再 kickstart launchd 桌宠。WebGL `pet` 窗口随 app 出现。
- **files 修复**：`lib/` 此前按文件名单列漏了 `doing-now.mjs`，bundle 装载即炸
  （ERR_MODULE_NOT_FOUND）；改为整目录 `"lib"`。
- **未做**：常驻（launchd opt-in）、自动更新、公证签名——分发时先按右键打开或 ad-hoc 签名。

## 私有会话：唤醒那一轮要能调工具（0.2.9；**已在 0.4.0 移除**，留作历史）

工具只挂在会话上，所以唤醒不再是一次直连模型调用，而是她自己的一个固定会话
`whale-inner`（她的 workspace、whale preset）：

- **平时归档**（`workspaceRegistry.archiveSession`）：不出现在任何分组；`archived-session-gate`
  在 `agent/pre-step` 上拒绝它的模型步。这两条正是"存在但隐形"，没有新造隐藏层。
- **唤醒**：`unarchiveSession` → `sessionController.prompt` → 等 `agent/status` 变 idle
  → `flushSession` 把这一轮的话送进 outbox → 再归档。
- **负控（实测）**：把 unarchive 那行去掉 → 会话日志 `turn/end {"reason":{"kind":"blocked"}}`，
  outbox 5→5、memory 没有"她说"，进程不报错。gate 是真的，unarchive 是唯一放行。
- **归档会被拒**：turn 还在收尾时报 `WorkspaceActiveSessionError`（"the session is active (turn)"）。
  重试序列 600ms / 2s / 5s / 12s，实测 600ms 那次就成功；四次都失败就留一行 `inner.log`，
  不再重试。
- **崩溃恢复**：启动时若 `whale-inner` 没归档 → 先 `cancel`（重启后没有活 agent，报错就忽略）
  → 重试归档。已归档时不写任何日志（重启只留旧行，不会被当成事件）。
- **一轮的上限 180s**：超时先 cancel、再归档；prompt 之后 20s 没出现 `running` 记 `never-started`。
  超时那次实测：`turn timeout; cancelling` → `recloaked=true` → 归档集合恢复。
- **可见窗口**：unarchive 到归档之间，侧边栏会出现 `whale-inner` 这一行。本轮实测：读文件的
  回合约 1–5 秒；卡在审批的回合最长到 180s 上限。归档后只剩 `whale-room`。
- **这台机器（macOS 27.0.1）的沙盒后端不可用**：`workspace-write` 下 `bash` 直接报
  "no sandbox backend is usable on this host; refusing to run the command unconfined"，
  升级到 `danger-full-access` 会发 `approval/asked`，无人应答 → 回合挂到上限才被取消。
  `read`/`write`/`grep` 这类文件工具不受影响。唤醒回合里没人能点审批。

**同版本重装的更正**：`pnpm remove <包>` + `pnpm add <同版本 tarball>` **会**替换代码
（0.2.9 实测：装完 `grep never-started` 能命中新代码）。no-op 只发生在直接对已装版本再 `add`。

## 0.3.0（dsh rc.4，2026-10-31 实测；0.4.0 已删掉其中的侧边栏规则）

- **侧边栏藏 `whale-inner`**（client half）：一行 CSS
  `[data-row-key="session:whale-inner"] { display: none !important; }`，和房间去痕的规则塞在同一个
  `<style id="whale-girl:room-clean">` 里。侧边栏的会话行自己带 `data-row-key="session:<id>"`
  （`dsh-client-ui-workspace`），属性一旦改名规则匹配不到 → 什么都不藏，失败方向是"露出"。
  实测：唤醒期间该行在 DOM 里（标题「进行中读取 NOTES.」）但 `display: none`、高 0；把插件的
  `<style>` 摘掉，同一行立刻 `display: flex` 高 32px —— 藏它的就是这条规则。`whale-room` 行不受影响。
- **审批兜底**（life）：监听 `session/event` 的 `approval/asked`，`session.header.id === inner` 且
  有唤醒在跑 → 写 `inner.log` 一行 `需要审批，已放弃（<tool>）` → `sessionController.cancel`。
  实测（`approval: ask` + 本机沙盒不可用，让她写 `/Users/vlln/Documents/...`）：
  `12:09:22.542 需要审批，已放弃（write）` → `12:09:22.547 turn idle` → `12:09:23.161 recloaked=true`
  （0.6 秒回到归档）；改之前同一个 ask 会挂到 180s 上限。
- **每次打开界面会在她的 workspace 里留一个空白草稿**（DSH 自己建的，不是插件）：页面加载即建、
  `cleanupBlankDrafts` 在进房间后把它归档。端到端跑一次浏览器会看到 `archivedSessionIds` 里多出
  `session-…` 条目——不是回归，归档后侧边栏不显示。测试 home 里我把这些草稿删干净了。

## 待做（**已在 0.4.0 做完**，留作规格记录）

**宿主侧删空白草稿**：每次打开界面，DSH 会在她 workspace 里建一个空白会话，现在的
`cleanupBlankDrafts`（client half）只归档它，于是 `archivedSessionIds` 一直涨（实测：两次打开
浏览器 → 多两个 `session-…`）。改成宿主启动时真删：

- **判据**：在她 workspace 里、真的空（0 条消息）、`agentPreset !== 'whale'`、不是 `whale-room` /
  `whale-inner`。有任何一条消息就跳过——用户可能正开着它准备说话。
- **用 API，不手改 JSON**（rc.4 没有 `session/delete` RPC；文件层要三处一起清）：
  1. `ctx.workspaceRegistry.unarchiveSession(id)` —— 从归档集合摘掉（不校验会话是否存在）；
  2. `ctx.workspaceRegistry.detachSession(id)` —— 摘掉 workspace 成员记录（幂等，不校验存在）；
  3. 删 `sessions/<workspace-dir>/<id>/` 和 `storages/session_projcache/sessions/<id>.json`。
- **实测留痕**：我手删过两个草稿的 session 目录，`storages/session_projcache/sessions/` 里那两个
  json 还在——只删目录不完整。
- **验收**：连续打开界面 5 次，她 workspace 的 `sessionIds` 和 `archivedSessionIds` 都不增长。

**不要做**：`whale-inner` 的隐藏就保持"原生存档 + 客户端 CSS 兜底"这一层，不要再叠第二层机制
（2026-10-31 用户明确要求）。

## 收件箱吞条目：查清与修法（**已在 0.4.0 修掉**）

**不是 boot 对齐，代码里没有"启动时把游标对到最新"这一步。** 真正的三处：

1. `flushSession` 处理 `user/message` 时**没有判会话游标**（assistant 消息有 `seq > cursor.seq`，
   user 这条没有），所以每次 flush 都会把会话里所有历史 user 消息再报一遍，只靠 `seen` 的
   sha256 去重。boot 后第一次 flush 就把房间最后一句「在吗」又报了一次。
2. `appendInbox(..., { consume: true })` 把 `lastSeq` 直接写成这条自己的 seq
   （`const next = { lastSeq: consume ? seq : seq - 1 }`）——只要中途来一条 user 消息，
   游标就跨过所有还没投递的 event。
3. 投递之后 `readNewInbox(state.lastSeq, 20)` 取的是**最后 20 条**（`entries.slice(-limit)`），
   积压超过 20 条时更早的会被跳过，游标同样越过它们。

**实测复现（隔离 home，2026-10-31 05:14）**：`inbox.state.json {lastSeq:0}` + 一条
`via:event` 的 seq 1（把通知窗口设成 05:00–06:30，保证不醒）→ 启动宿主，14 秒内
`lastSeq` 变成 2，`inbox.jsonl` 多出 `{"seq":2,"via":"user","raw":"在吗"}`（房间旧消息被重报、
被消费）→ 把窗口放开重启 → 日记 `05:16 收件箱空，没调用模型（跳过 1 次）`，outbox 12→12，
**seq 1 那条从来没被投递过**。

**修法（一起带）**：
- `lastSeq` 只表示"最高**已投递**的 seq"；被立刻消费的 user 条目不推它，另记一个
  `skipped`（或按 seq 记 consumed）集合，`readNewInbox` = `seq > lastSeq 且不在 skipped`。
- boot 时把积压收敛到最近 5 条（更老的丢掉），同时解决上面第 3 条。
- user 消息也按会话游标过滤，别在 boot 后重报历史。
- 验收：投一条窗口外的 event → 重启 → 窗口打开后她收到；投 20 条 → 重启 → 只投最近 5 条。

**`via: "user"` 的范围**：收窄到 `whale-room` 治不了这个 bug（房间的消息一样会推游标），所以
先修游标，范围另说。Chief 看到的日记行「05:04 她说：sandbox-ok」不是收件箱写的，是
`owns()`（任何 whale preset、delegationDepth 0 的会话都算她的声音）→ `say()` 写进当天日记；
要判断那是不是 bug，得先知道 `session-bashtest` 的 header 里 `agentPreset` 到底是什么。


## 0.4.0（dsh rc.4，2026-10-31 实测）：她只有一间房

**`whale-inner` 整套删掉**：不再创建、不再 unarchive/archive、没有崩溃恢复、没有审批兜底、
没有 `[data-row-key="session:whale-inner"]`。她的"执行"只对别人跑着的宿主说（`other_host`）。

唤醒 = 在 `whale-room` 里一次普通回合：

- `sessionController.prompt({sessionId: 'whale-room', mode:'queue', content:[{type:'text', text}]})`，
  text 以 `\u200b\u200b[wg] ` 开头，第一句写明「以下不是你发的，是收件箱」。
- 材料：上次之后新到的条目（最老的前 5 条，原样）+ NOTES.md 的变化（与 `notes.seen.md` 做行级
  diff，第一次给全文）。
- 等 `agent/status` 变 idle；180 秒没结束 → `cancel` + 日记一行。房间正在跟用户说话时这一轮不醒
  （`roomRunning`），条目留到下一个 tick。
- 她的话照旧由 `flushSession` → `say()` → outbox；`（无事）` 不进 outbox。
- 房间名：第一条消息往往是检查，标题会被它命名（实测「读取 NOTES.md 第一行」）。只要用户还没
  说过话，就把标题改回「鲸鱼娘」（`sessionController.rename`）；用户说过话就不动。

**客户端半**（同一个 `<style>` + 一个 MutationObserver）：

- 隐藏 `[data-chat-flow-kind="user"]` 里文本以 `[wg]` 开头的行（先剥掉零宽字符再判断）；
- 隐藏 `tool-call` / `turn-process` / `turn-tail` 行、`[data-variant="think"]`、以及原来的工具卡；
- 只藏"可读文本正好是 `（无事）`"的 assistant 行。
- 负控：把 `startsWith('[wg]')` 改成 `'[wq]'` → 那些行立刻 `display: block` 露出来。

**同时带上的两条**：

- 收件箱：`lastSeq` 只记"已投递"，被立刻消费的 user 条目记进 `skipped`、不再推游标；
  `readNewInbox` 按 `seq > lastSeq 且不在 skipped` 取最老的前 5 条；boot 时积压超过 5 条
  只留最近 5 条并在日记里写明丢了几条；`flushSession` 里 user 消息也按会话游标过滤。
- 空白草稿：宿主每 30 秒（以及 boot）用 `sessionController.list({})` 找 her workspace 里
  `blank && !agentAvailable && !running && cwd===workspace`、`updatedAt` 超过 30 秒、header 里
  `agentPreset !== 'whale'` 的会话，`unarchiveSession` + workspace 实体 `detachSession`
  + 删 `sessions/<dir>/<id>/` 与 `session_projcache/sessions/<id>.json`。
  实测：连开 5 次界面 → 多 6 个草稿 → 两分钟内全被删掉，成员与归档集合回到只有 `whale-room`。

**注意**：`ctx.sessionController.list()` 要传一个参数，返回 `{items}`；`detachSession` 在
**workspace 实体**上（`ctx.workspaceRegistry.resolveByPath(路径)`），不在 registry 上。

## 0.4.1（dsh rc.4，2026-10-31）：记忆在压缩后重建，不在每轮重算

用户否决了"每轮重新算"：上下文没被压缩时信息已经在对话里，重排系统提示只会破坏前缀缓存。
最终做法：

- `systemPrompt.section({ name:'whale-girl:workspace', order:100, text: renderBootstrap(workspace) })`
  —— **注册时算一次**，字符串。
- 只在 `compaction/end` 之后重建：`session/event` 里拿到事件 → 调 `section()` 返回的 disposer
  注销 → 用最新内容重新注册同一个 name/order。实测注册/注销都可用，同名不冲突
  （`bootstrap.log`：`remount whale-room` → `mount whale-room`，之后两轮不再有新 `system/message`）。
- 渲染内容：四个预算文件不变，另加 `NOTES.md` 全文 + 最近 3 天日记尾部（每天 ≤20 行、
  合计 ≤3000 字；先截日记再截 NOTES）。日记里调度器的纯噪声行（「收件箱空」「通知窗口外」
  「删掉 N 个空白对话」）不注入。
- 顺带修了 0.2.8 起就存在的回归：`commitmentsPath` 在 0.2.8 删掉后仍被记忆页引用，
  `GET /whale/memory/data` 一直 500。现在定义为 `notesPath`（承诺早就迁进 NOTES.md）。

**证据（home-040，真模型）**：

| 场景 | 结果 |
|---|---|
| 不压缩连发三轮 | session 日志没有新的 `system/message`（`project()` 文本相同就不追加）= 逐字节相同 |
| 改 NOTES.md 后再发一轮 | 仍然没有新 `system/message`，那一轮看不到改动（符合"不重算"） |
| `/compact` 之后 | `remount` → 下一个请求 seq 378 的 section 里有新行 `- 压缩前改的行 YY41` 和最新日记 |
| 压缩后再发一轮 | 没有新的 `system/message`，提示稳定 |

**机制要点**：`renderPrompt()` 用的 `section.text` 为函数时在本 rc **已支持**（`assemble()` 里
`typeof section.text === "function"` 才调用），但按用户决定不再用函数形式。
`system/message` 只在渲染结果与上一份不同时才追加（`SystemPromptProjection.project()`），
所以"没有新事件"就是"逐字节相同"的证据。

## 0.4.2（dsh rc.4，2026-10-31）

**读派生会话不再报错**（`lib/remote.mjs`）：`session/list` 的条目带 `origin` / `parentSessionId`
（`listFields(header)`）；子会话用 `{ kind:'subagent', parentSessionId, childSessionId, mode:'unknown' }`
做 `session/page` 的 address。`mode:'unknown'` 跳过 mode 校验（`validateAddress` 只在 mode 不是
unknown 时比对）。实测（home-040，真 subagent）：
- 负控：用老的 `{kind:'session'}` 地址 → `session/agent-busy` +「subagent Sessions require their
  durable parent address」（就是用户看到的那句）；
- 修复后 `read` 返回 2 条消息（子会话自己的 user/assistant），没有报错。
`say`/`stop` 对子会话直接回「那是派生会话，我只能读它，不能直接对它说话」，不再抛原生错误。

**她的自我描述会跟着版本走**：`seedWorkspace` 只补缺失文件，所以从 0.1.x 升上来的安装一直沿用
旧 `AGENTS.md`（她还在说"挂到承诺文件上、最多五条"）。新增 `refreshRules()`：boot 时如果
`workspace/AGENTS.md` 与包里的种子不同就替换，旧文件存 `AGENTS.md.bak-<时间戳>`，日记留一行。
`IDENTITY.md` / `SOUL.md` 不动（人格归用户）。实测：塞一份旧文本 → 重启 → 内容换成当前规则、
备份存在、日记有「换掉了过时的操作规则」。

**旧机制痕迹清理**：删掉 0.1.x 的 `migrateLegacy`（self.json / diary.jsonl 导入）和承诺文件迁移；
日记里的「醒来」改成「定时检查」；README / PRODUCT 的过时措辞一并改。
`grep -rn "COMMITMENTS\|36kr\|心跳\|醒来"`（排除 `DESIGN*.md`、`node_modules`、`dist`）= 0 行。

**代价（要知道）**：`AGENTS.md` 现在是插件拥有的文件，用户手改会在下次 boot 被覆盖（有备份）。
个人化写在 `IDENTITY.md` / `SOUL.md`。跳版升级（≤0.2.7 → 0.4.2）不再自动导入旧的 self.json /
diary.jsonl / 承诺文件——那几个文件留在磁盘上，只是不再读。

## 0.5.0（dsh rc.4，2026-10-31）：桌面是主界面，第一版

**事故先记下来**：验收时我用了 `pkill -f "pet.py"`，把用户桌面上那只一起杀了（它的进程名就是
`pet.py`）。**规则：禁止任何全局 pkill（pet.py / dsh）；只杀自己记下的 pid，或只匹配自己测试目录的
pattern（如 `pkill -f "/tmp/pet050/"`）；测试进程必须带自己的标识（独立 WHALE_LOG / 数据目录），
只在隔离 home 里起。** 另：宠物是**我用 shell 起的**，这不妥（更正：不是"每轮被 SIGTERM"——22:44 那次是我 pkill 误杀；
它作为后台进程能活十几个小时，用户 22:24 点过她、22:56 又被重新起过）。待办：用 LaunchAgent 或
双击启动的 app 起它，不依赖任何终端会话（0.5.0 之后单独排）。

**插件侧两个路由**（都在 `uiServer` 里，和其它 `/whale/*` 一样要 `k`）：

- `GET /whale/talk/recent` → `{messages:[{id,role,text,at}], running}`。只取 `user/message`
  且 `data.source.kind === 'user'`（子会话结算通知这类 `subagent-settled` 也是 user message，
  要挡掉）、`assistant/message` 的纯文本；再过掉 `[wg]` 哨兵、运行时上下文、空的、`（无事）`；
  最多 20 条、从旧到新。
- `POST /whale/talk/say` `{text}` → `{accepted:true}`；空字符串 400，没 k 403。走
  `sessionController.prompt(whale-room, mode:'queue')`，不新建会话、不碰收件箱。

**宠物侧**（`desktop/pet/pet.py`，826 行）：

- 点她 → `TalkPanel`（360×460，贴她上方；`NSTextView` 纯文本、`NSAttributedString` 逐条着色、
  你的话右对齐、每 2 秒拉 recent、`running` 时列表底部一个「…」）。输入框 `TalkInput`：
  回车 `sendTalk()`、Esc `closeTalk()`；打开时 `makeFirstResponder` 到输入框。
- 气泡：去掉 9 秒定时器；点气泡、回一句、或她说下一句才收。面板开着时气泡站在面板左侧，
  不挡面板输入框。
- 右键「打开对话」仍进网页房间。

**坑**：PyObjC 会把 `NSObject` 子类里的方法当 selector——`renderTalk(self, a, b)` 直接抛
`BadPrototypeError`（无冒号的方法不能带参数）。改名成 `renderTalkMessages_running_`。
`NSTextAlignmentRight` 是 1（2 是 center）。逐条 append 的 `NSAttributedString` 之间必须自己补
`\n`，段落间距不会换行。

### 0.5.1 待发（已进仓库，等下次改动一起发版）

- `recent` 过滤 `（第一次见面）` 开头的旧 user 消息（面板里会被当成用户的话）。
- 宠物显示层脱敏：`[?&]token=…` → `token=…`，面板和气泡共用 `redact()`；只改显示，不动数据。
  **未升版本、未打 tarball**——宠物从仓库跑，重启即生效；插件那半要等下次安装。

### 0.5.1（dsh rc.4，2026-11-01）：面板读起来像对话

- 面板重做：不再用一个 `NSTextView` 拼所有消息（那样必然连成一整块）。改成每条一个
  `ChatBlock`（自己的圆角底 + 内边距 12 + 换行），她的左、你的右（88% 宽上限），块间 10px；
  顶部「鲸鱼娘」+「×」，底部输入框；相邻两条隔超过 5 分钟才插一行小字时间。
- 只显示最近 8 条，剩下时顶部一行「更早的在网页里看」（`openRoom`）。
- `recent`：保留消息原有换行（只压水平空白）；过滤任何**以「（」开头的 user 消息**
  （机制消息），`（第一次见面）` 实测不再出现。
- 显示层 `redact()`：`[?&]token=…` → `token=…`（面板和气泡共用）。
- 老坑：`AppDelegate` 里带参数的方法名必须是 selector 形状，否则 `BadPrototypeError`——
  布局函数已挪到模块级（`add_talk_block` / `add_talk_meta`）。
- 截图环境限制：面板打开要抢焦点，用户正在用电脑时不一定能把它拍到前面；8 条+链接那条
  用无头方式验过：20 条输入 → doc 里 8 个块、链接可见；3 条 → 3 个块、链接隐藏。

### 房间里的「已完成/用时/用量 tok」是什么（2026-11-01 抓的 DOM）

- **状态行**：`<div class="EvIC1a_running" data-chat-running="true">深度求索中，用时 X秒 …</div>`，
  在 `[data-slot="conversation.chat.flow"]` 里，**不是** chat-flow 行，也不带 `data-chat-node-key`；
  回合结束后同一个元素换成「已完成，用时 X秒」，再消失。0.4.0 的三条规则都盖不到它。
  → 新规则：`[data-conversation-session="whale-room"] [data-chat-running]`（`display:none !important`）。
- **用量**：`<div data-chat-flow-kind="turn-tail" data-chat-node-key="9:turn-tail26" …>` 里
  （`用量 84.9K tok`），0.4.0 的 turn-tail 规则本来就能盖住；实测我这边 `display:none`。
  若某个版本上它还露着，多半是行 kind 改名了 —— 所以又补了一条**与 kind 名无关**的兜底：
  房间里凡带 `data-chat-node-key`、kind 不是 `user`/`assistant-step`、整行文本以
  「用量 / Usage / 已完成 / 深度求索中」开头的行，一律 `display:none`（失败方向是露出）。
- **负控**：把 `[data-chat-running]` 这条从已安装的 client 里摘掉 → 回合进行中立刻能看到
  「深度求索中，用时 1秒 ···」；加回去 → 全程（回合中 + 结束后 22 秒轮询）可见的
  「已完成/用量/用时/tok」= 0 条。
- **代价**：web 房间从此没有"正在跑"的指示（那条线整条藏掉，它自己就带"用时"字样）；
  桌宠面板底部仍有「…」。若以后要保留运行态，需要 DSH 给运行/完成两种不同属性（现在只有
  `data-chat-running="true"` 一种）。

### 0.5.2（2026-11-01）：桌面面板的六条 UI 修正 + 两条隐藏规则一起发

- 面板 360→420 宽；高度按内容 460→620 自适应，超过 620 内部滚动；`talk_frame(pet, screen, h)`
  纯函数算位置（右不越界、上不顶出），实测 1440×900 与 2560×1440 两种屏、460/620 两档都在屏内。
  头部（标题/×/「更早的」/滚动区）在换高度时重新摆位——原来按 460 写死，620 时会飘到中间。
- 长消息折叠：用 `chat_text_size` 量渲染后的高度，超过 6 行就截断 + 「全文」（**flipped 视图里
  y=4 是顶部**，链接要放 `bubble_h-20`），点开就地展开、再点收起；展开后重排并滚到底。
- `proactive`：`recent` 按事件顺序记「这条 assistant 前面的 user 提示是不是 `[wg]` 唤料」，
  面板对 proactive 消息**无条件插时间行**；回答用户的仍按 5 分钟规则。
- 段间距/行距：`setLineSpacing_(4)` + `setParagraphSpacing_(6)`。
- 输入框提示「说点什么」；标题「大肥鱼」。
- 一起带上：`[data-chat-running]` 隐藏 + kind 无关兜底（0.5.1 里挂仓库没发的两条）。
- 截图用 `bitmapImageRepForCachingDisplayInRect_` 离屏渲染（不碰用户桌面、不起第二个宠物）。

### 0.5.3（2026-11-01）：proactive 按回合判，不看 `[wg]`

用户实测：真实 whale-room 里 `user/message` 的 source.kind 只有 user / agent-instructions /
runtime-context / time-context / tool-jobs，**带 `[wg]` 的唤料 0 条**（他的宿主上唤醒不走那条路），
所以老的 `lastPromptWasWake` 永远是 false。

改法（`GET /whale/talk/recent`）：`turn/start` 复位 `turnHasUser=false`；回合里出现
`user/message` 且 `source.kind === 'user'` 且不是 `[wg]` 唤料 → `turnHasUser = true`；
每条 `assistant/message` 的 `proactive = !turnHasUser`。注入的 runtime-context / time-context /
agent-instructions 不算"他说话了"。

**实测（home-040，真模型）**：
```
user proactive=False | 让一个 subagent 去读 NOTES.md 和 SOUL.md，跑完再说，
her  proactive=False | 已经派它去读了，等它回话。
her  proactive=True  | 子会话读完了：NOTES.md 只剩续租合同一条，SOUL.md 定的是短句、
user proactive=False | 用 bash 在后台跑 sleep 25，跑完再告诉我结果
her  proactive=False | 后台任务已经启动，等它跑完再回你。
```
`agent-message` / `subagent-settled` 这种"没有 user 说话的回合"→ true，且不粘在上一回合。

**这台机器上没能复现的**：`source.kind = tool-jobs` 出现在**独立回合**的形态。本机 bash 起不来
（`workspace-write` 沙箱没有可用后端；即使带 `DSH_PERMISSION_MODE=danger-full-access` 启动，
会话仍跑在 workspace-write），job 当场失败 → notice 落在用户那一轮里（mid-turn），按规则是 false。
tool-jobs 与 agent-message/subagent-settled 走同一条 `source.kind !== 'user'` 分支，规则上等价。
待确认的产品问题：notice 落在一轮**中途**时她的追加回复会被判成 false，要不要也标成主动。

### 面板时间行：本地时区 + 日期上下文（2026-11-01，未发版）

原来 `stamp[11:16]` 直接切 ISO 串 → **UTC**，用户看到 12:36 而本地是 05:36（差 7 小时），
而且跨天的消息只显示 HH:MM，昨天/前天会被读成今天。改成 `clock_label()`：
`datetime.fromisoformat(...).astimezone()` 后按本地日期分段——今天 `HH:MM`、昨天 `昨天 HH:MM`、
更早 `MM-DD HH:MM`。5 分钟间隔的判据仍是 datetime 比较，不受影响。

实测（这台机 UTC-7，now=2026-11-01 01:40）：
```
2026-10-31T12:36:48.764Z -> 昨天 05:36
2026-11-01T08:30:00.000Z -> 01:30
2026-10-30T12:00:00.000Z -> 10-30 05:00
负控（不做时区换算）：12:36 / 08:30 / 12:00
```

### 面板视觉系统 v2（2026-11-01，只动 pet.py，未发版）

用户评价上一版"土和简陋到掉渣"——没有视觉系统。按给的表重做：

- 色板：面板 `#0D1119`→`#151C2B` 竖向渐变 alpha .98、外描边白 .08、圆角 16；她的气泡 `#1A2233`、
  文字 `#E8ECF5`；你的 `#2F5DA8` 纯白字；accent `#7FB0FF`；次要信息白 .38；分隔线白 .06。
- 字：正文 14 / lineSpacing 5 / paragraphSpacing 8；时间 11 白 .38；标题 12 + kern 0.6 白 .55；
  × 白 .45（hover .9，`HoverClose` 用 tracking area）；「全文」11 accent .8，右下。
- 身份：她的气泡左侧 3px 竖向渐变条（`#4E8BFF`→`#9CD2FF`，圆角端），文字再右移 10px。
- 节奏：同人 6 / 换人 18；气泡内边距 12×10；滚动区左右 14；顶栏 44 + hairline 白 .06；
  滚动区顶部 8。高度算式 `fit_panel_height(content, has_link)` 把顶栏/链接/输入区的 chrome 都算进去。
- 输入框：`InputBox` 自绘圆角 10 + 白 .06 底，`FocusField` 去掉 bezel/焦点环，聚焦只亮底部 1px
  accent 线（`becomeFirstResponder` 翻 `focused` 重绘）。
- 坑：`setAttributedPlaceholder_` 是 cell 的方法，不在 NSTextField 上；换 cell 会把内容显示成
  "Field"。用 `field.cell().setPlaceholderAttributedString_(...)`。
- 四张验收图用离屏渲染（`bitmapImageRepForCachingDisplayInRect_`），没在用户桌面开窗。

### 面板收尾两处（2026-11-01，未发版）

- 高度贴内容：`fit_panel_height` 的下限 460 → **300**（chrome 仍按顶栏/链接/输入区累加），
  最大仍 620；短对话不再空一大块。
- 身份竖条：高度 `min(气泡高, 72)`、顶部对齐、圆角不变——长气泡只标开头，不再像左边多了条边框。
- 两张验收图离屏渲染：300 高的短对话、620 高的展开态（竖条 72 封顶）。

### 崩溃事故：PyObjC 里不能用 Python 的 super()（2026-11-01）

`HoverClose.updateTrackingAreas()` 里写 `super().updateTrackingAreas()` → PyObjC 的 ObjC 子类里
`super()` 不是 `objc.super`，第一个 display cycle 就
`OC_PythonException: 'super' object has no attribute 'updateTrackingAreas'` → SIGABRT。
用户桌面上那只因此死了一次。

**规矩**：`desktop/pet/pet.py` 里所有 PyObjC 子类方法调父类，一律 `objc.super(类名, self)`；
`grep "super()\."` 必须是 0。已确认 3 处（`FocusField.becomeFirstResponder` /
`resignFirstResponder` / `HoverClose.updateTrackingAreas`）+ `import objc`。

**验收补一条（今天漏的就是这一步）**：宠物半改动**必须真开一次窗**。离屏渲染只走 `drawRect:`，
不跑 `updateTrackingAreas` / 首响应者链 / 鼠标进出，所以上面这类崩溃在离屏图里永远是绿的。
实测脚本 `/tmp/pet050/live-pet3.py`：open → close → reopen → 输入 → 发送，全部 OK、进程退出干净、
无 abort。**这次发版把 `desktop/pet/*` 打进了 tarball**（`files` 里加四条），0.5.4。

**待统一（用户已在我之外做的）**：宠物现在由 LaunchAgent `com.whalegirl.pet` 起（RunAtLoad +
KeepAlive 仅崩溃重启），而 `pet.py` 里 autostart 开关写的 plist 缺 KeepAlive 与 StandardErrorPath，
两处要统一。

## 动效引擎：槽位 + 片段（2026-11-01，阶段 1；只动宠物，未发版）

按 `DESIGN-UI.md` §5 落地：状态机只管"她是什么状态"，槽位是语义位置，片段是数据。
**加一个动效 = 放一份 JSON，重启，不碰代码。** 代码和数据分开放（DESIGN-FILES.md §1）：

```
desktop/pet/motion/            代码
  engine.py     状态机 + 槽位调度 + 优先级/打断 + 分层混合（纯标准库，无 AppKit，可无头跑）
  verify.py     校验脚本：片段 / pack / front-matter，任何一条不过退出码 1

personas/motions/whale-girl/   出厂动作库（只读）
  rig.json      身体分区（整身/尾巴/眼睛）的矩形与枢轴
  clips/*.json  15 个片段：idle_base/sway/blink(逐帧)/look×2/work/turn/finish/settle/wake/faint/twitch/nudge/peek/idle_fidget
  assets/       blink_open.png / blink_closed.png（从 idle.png 的 3 帧里切出来的）

$WHALE_DATA/workspace/motion/clips/   她自己长出来的动作（可能不存在）
```

**两层加载**：先出厂、后她家，**同 id 后者覆盖前者**（日志 `motion clip override: <id>`）。
用哪套动作由她家 `workspace/pack.json` 的 `motion` 字段决定，没有就退回 `whale-girl`；
`WHALE_MOTION` 只给测试用（指到哪套就哪套）。她家的坏片段**只丢那一条**：
`slot` 不在 17 个里、`id` 和文件名不一致、JSON 读不了 → 日志 `motion clip rejected <文件>: <原因>`，
其余照常，进程绝不为一个坏片段起不来。

**片段契约**（`verify.py` 与引擎共用 `engine.check_clip`）：`schema: "clip/1"` + `version`；
`id == 文件名`（正则 `^[a-z][a-z0-9_]{1,47}$`）；`slot` 必须在 17 个里；`layer` 与槽位一致；
`transform` 要有 tracks（`property ∈ dx/dy/rotate/scale/alpha`，每条有 from/to）；
`frames` 要有 frames 且文件存在。id 用槽位名（v1 一槽一片），所以覆盖一份摆尾就是放 `sway.json`。

**17 个槽位一个不多一个不少**（`engine.SLOTS`）。`ask` 的两个（`turn` / `fold_prop`）
里 `turn` 已有片段，但 `ask` 现在没有信号源，进不去。`show_prop` / `fold_prop` / `store_prop`
三个 prop 槽位**建好了、没有片段**——纸是阶段 2 的事，空槽位静默不报错。

**状态来源（定死）**：`down` = `host_alive()` 假；`quiet` = `mute.json` 的 `day==今天`
或 `until > now`（15 分钟那档将来直接写 `until`，不用改代码）；`busy` = `/whale/talk/recent`
的 `running`；`done` = `running` 由真变假后 30 秒；其余 `idle`。

**实现要点**

- 引擎内部一律毫秒，`Engine.update(dt, facts)` 的 `dt` 是**秒**（来自 `time.monotonic()`）。
  第一版把两者混用，动画全部停在 0 附近——改的时候只改 `Play.advance` 与两个 `Layer.advance`。
- 同一层最多两个片段（进场 + 退场）做混合；换基槽位（状态变了）**强制**换，不受优先级影响，
  否则 `idle_base`(10) 永远抢不回 `work`(30)。一次性动作则严格按优先级：高的打断低的，低的丢弃。
- `face` 层两个并行：`look`（保持）和 `blink`（一次），眨眼不打断看你。
- 帧来源：`kind: frames` 片段返回整张图路径，渲染层覆盖画；`kind: transform` 走 tracks。
- `requires` 是通用的：`{key: [allowed...]}` 对上下文 `{state, cursor, mood}` 匹配。
  `look` 因此是两份片段（`cursor: left/right`），换朝向不用写代码。

**渲染（pet.py）**：`PetView.drawRect_` 只照 `engine.frame()` 给的每层变换画，**没有任何
"某状态对应某动作"的 if**。整身一支 transform；尾巴单独裁一块绕根部转（`NSAffineTransform`）。
坑：第一版用 `NSColor/NSGraphicsContext` 的 `CGContext()` 取 CGContextRef，PyObjC 给的是
ObjCPointer，调用直接 `Trace/BPT trap`——改用 `NSGraphicsContext.saveGraphicsState()` +
`NSAffineTransform.concat()`。
尾巴是**不挖洞**画的（先整身、再单独重画尾巴那块）：挖洞时摆尾会在尾巴后面透出桌面。
另：PyObjC 把 `frame_image_` 解释成 `frame:image:`（内部下划线变冒号），只能叫 `frameImage_`。

**实测（隔离 home `/tmp/pet050/motion/run`，真窗口，不是离屏）**

- 截屏方式：`screencapture -l <windowid> -o` 只截她那个窗口（带 alpha，不含桌面背景），
  窗口 id 用 `CGWindowListCopyWindowInfo` 按 pid + 150×150 找。
- 状态日志：`motion state: idle/busy/done/quiet/down`；片段日志：`motion clip <slot> -> <clip id>`。
- 加片段不改代码（demo，`finish` 槽）：放进 `finish_wide.json`（尾 -30°、weight 200）→
  重启 → 日志 `motion clip finish -> finish_wide_swing`，画面上尾巴大幅甩下；拿掉 →
  重启 → `motion clip finish -> finish_tail_pat_soft` 回到原样。`grep finish_wide_swing
  pet.py motion/engine.py` = 0 行。
- 空槽位：拿掉 `settle.json` → 进 `quiet` 日志只有 `motion state: quiet`，没有片段行、
  没有异常、进程活着，画面保持待机姿势；`blink` 照常。
- CPU：150×150、20fps，30 秒 idle 实测 `user 0.976s + sys 0.219s` = **约 3.9% 单核**
  （`bash time` 包住整段，含启动与解图）。
- 摆尾 ±5°、看光标 6.5° + 4px、埋头 dy+7、蜷起 scale 0.88、没力气 alpha 0.55。

**没做到的**：`peek` 需要真点一下——这台机器的 shell 没有辅助功能权限，合成鼠标事件进不了
AppKit，所以它只有代码路径和日志证据，没有真点击截图。`turn` 同理（`ask` 无信号）。
`rig.json` 里眼睛那块量了但没有片段用它：眨眼走逐帧图，眼睛分块留给有美术素材时再开。

### 安静两档（2026-11-01，只动 pet.py 的右键菜单，未发版）

用户定了右键里只给两档：`十五分钟别说话` / `今天别说话`，选中的那档打勾。
**只加了这一项，菜单顺序没动**（收敛成四项是阶段 6 的事）：
`打开对话 / 她记得的 / 十五分钟别说话 / 今天别说话 / 开机自动出现 / --- / 退出`。

- 存储仍是 `<data>/mute.json`：`{day: "今天"|"", until: 秒级时间戳}`。两档互斥——
  `set_muted(True)` 写 `day` 并清 `until`；`set_muted_for(15)` 写 `until` 并清 `day`；
  再点一次取消写 `{"day":"","until":0}`。到期不用清理文件，`until > now` 自然为假。
- 判据：`muted_today()` / `muted_for_a_while()` / `muted_now()`（两者取或），
  菜单勾选走 `menu_checked(action)`；菜单本身由模块级 `MENU_ITEMS` + `build_menu(target)`
  生成，`petRightClicked_` 只剩一句 `popUpContextMenu`。
- 实测（隔离 home）：`menuMuteQuarter_(None)` → 日志 `mute: 15m` → `motion state: quiet` →
  她蜷起来；再点一次 → `mute: off` → `motion state: idle` → `wake_uncurl` 松开。
  `build_menu` 打出来的勾选：十五分钟档只有 `十五分钟别说话 ✓`，今天档只有 `今天别说话 ✓`，
  都不静音时两档都空。面板照常 open/close。

## 0.6.0（2026-11-01）：文件结构与 hash 合并（DESIGN-FILES.md 落地）

**出厂层**（包内，只读）：`personas/{characters,voices,motions,seeds,packs}/`。
她的家（`<data>/workspace/`）：`IDENTITY.md` `SOUL.md` `AGENTS.md` `USER.md` `MEMORY.md`
`NOTES.md` `DREAMS.md` `memory/` `motion/clips/` `pack.json` `pack.lock.json`。
出厂 `workspace/` 现在只剩 `AGENTS.md`（插件拥有的操作规则）；`IDENTITY.md` 的出厂正文是
`characters/whale-girl/CHARACTER.md`，`SOUL.md` 的是 `voices/childlike/VOICE.md`。

**`lib/pack.mjs`（纯文件操作，可单独 node 跑）**

- 没有 `pack.lock.json` → **baseline**：一个文件都不改（缺的除外：缺了从出厂拷），只把出厂
  hash 记成基线，然后写 `pack.json`。他的 SOUL/IDENTITY 是手工部署的，第一刀不能砍下去。
- 有 lock → 逐个文件三分支：缺 → 从出厂拷；她的 hash == lock 里的 sha → 换新版（旧版存
  `.bak-<ISO 时间戳>`）；不等于 → 保留她的，新版存 `<文件>.new`。
- lock 的 `sha` 记的是"上次同步的出厂版本"，所以她改过、出厂也更新时只会写一次 `.new`，
  下一轮 boot 不再重复写、也不再重复记日记。
- 坏掉的 `pack.json`（id 不合规 / 指向不存在的目录）只把那一项退回默认，**文件本身不动**。

**日志**：宿主的 `ctx.logger.info` 在这台机的启动方式下不进终端，所以同一份内容另写
`<data>/pack.log`（每次 boot 追加）：`baseline …`、`这次动了：SOUL.md`、
`换成新版 IDENTITY.md（旧版存为 …）`、`有新版但没换 SOUL.md（新版存为 SOUL.md.new）`、
`补上缺的 USER.md`。日记（`workspace/memory/<day>.md`）同时写一行，措辞是
「换上了新的说法：…」「有新的说法，我没换：…」「补上了缺的 …」。

**种子**：`personas/seeds/<id>/{USER,MEMORY,NOTES,DREAMS}.md` 只在 workspace 缺这个文件时播种；
`AGENTS.md` 仍由插件拥有（`refreshRules` 每 boot 覆盖 + `.bak`）。

**`verify.py` 的两个改动**：默认数据目录改成和 `pet.py`/插件一致
（`WHALE_DATA` → `$DSH_HOME/whale-girl` → `~/.dsh/whale-girl`），并且目录不存在时**直接 FAIL**
（以前会指着错的家报 PASS）；新增 `pack.lock` 检查：`from` 指向的出厂文件在不在、
sha 是否等于当前出厂版本（不等 = 出厂有新版，下次启动合并，不算错）。

**实测（隔离 `mason-verify/home-040`，0.6.0 tarball，4 次真 boot）**

| 场景 | 结果 |
|---|---|
| 首次（无 lock，她的 IDENTITY/SOUL 与出厂不同） | 两个文件 hash 一字未改；`pack.json`+`pack.lock.json` 写出；`pack.log` 只两行 baseline |
| 她改过 SOUL + 出厂换一版语气 | 她的 SOUL 保留；`SOUL.md.new`；日记「有新的说法，我没换」 |
| 她没动 IDENTITY + 出厂换一版来历 | `IDENTITY.md` 更新；`.bak-2026-11-01T09-48-59-750Z`；日记「换上了新的说法」 |
| 删掉 `USER.md` | 从种子补回（与 `personas/seeds/whale-girl/USER.md` 逐字节相同）；`pack.log` 与日记各一行 |
| 无变化的再启动 | `pack.log` 只有 `这次动了：（没有）`，不重复写 `.new`、不重复记日记 |

**发布**：`dist/whale-girl-bot-0.6.0.tgz`，`files` 里加了 `personas` 与 `lib/pack.mjs`。

## 0.6.1（2026-11-01）：无等待对话（插话 steer + 慢命令后台）

**一、面板发的话不排队**（`life.mjs` 的 `/whale/talk/say`）：她 `running` 时用
`sessionController.prompt({ mode: 'steer' })`，闲着时仍用 `queue`。返回体多了 `steered` 字段。
**SDK 侧核实**：`SessionPromptRequest.mode` 只有 `'queue' | 'steer'`；`steer` 在
`dsh-api-session-controller/lib/types/commands.js:325` 直接调 `agent.steer(message)`，
不需要自己拿 agent 实例。`AgentLoop.steer()` = `send(input,'next-step',true)`——插到下一步的收件箱，
空闲时开一轮，忙碌时在下一个 step 边界读到。

**二、插话要有回声**（`workspace/AGENTS.md`「他插话的时候」）：先回两三个字接住，
回完接着做；「停一下」「先说说你在干嘛」不是结束这一轮；并给了具体例子。
**这条最初没生效**：模型答完就收尾（turn/end completed）。写了更动作化的一句才管用——
"回完他那句，下一步我就要去调用工具接着做，不许直接给最终答复"。

**三、慢命令自己进后台**（`workspace/AGENTS.md`「慢的命令」）：超过五秒的事用
`bash(run_in_background: true)`，先回一句再往下走，跑完用 `job_output` 取；
给了 `pnpm install` 和 `sleep 120` 两条示例。

**实测（隔离 home-040，0.6.1 tarball，真模型）**：同一个 12 文件逐个读的任务（约 30 秒的回合），
第 4 秒插一句「停一下，先说说你在干嘛（nonce）」：

| | 插话被读进去 | 她第一次开口 | 回合 |
|---|---|---|---|
| `steer` | **+1.3s** | **+3.5s** | 继续做完 12 个文件，`turn/end {"kind":"completed"}` |
| `queue`（把已安装的 say 改回 queue 做负控） | +29.5s | +31.4s | 等整轮跑完才轮到这句话 |

慢命令：让她 `sleep 20` → 日志 `job/registered`、`tool/result started background job bash-…`，
5 秒内回「放到后台了」，回合结束；20 秒后 `job/settled` 开新回合报「sleep 20 跑完了，exit 0」。

**没做**：气泡那条路（`pet-replies.jsonl` → `mode: 'queue'`）没动，等产品确认要不要也 steer。
**发布**：`dist/whale-girl-bot-0.6.1.tgz`（`life.mjs` + `workspace/AGENTS.md`）。

## 0.6.2（2026-11-01）：内容层与应用层分开（WHALE_HOME）

**为什么**：`~/.whale-girl`（DSH_HOME）既是安装根（profiles / 插件）又装她的数据。
卸载重装会把她的记忆一起带走。现在拆成两层：

- 应用层 `DSH_HOME`：`profiles/`、插件、preset。
- 内容层 `WHALE_HOME`（默认 `~/WhaleGirl/home`）：`workspace/`（人设、记忆、动作、pack）+ `sessions/`。

**解析顺序**（`life.mjs` / `pet.py` / `verify.py` 三处一致）：
`WHALE_DATA`（旧名）→ `WHALE_HOME` → **老的 `<DSH_HOME>/whale-girl` 如果还在就用它** → 新默认。
第三条是升级安全的：插件先升上来、迁移脚本还没跑时，她不会突然"失忆"（实测：老位置有数据 →
boot 后 pack.log 写在老位置，`~/WhaleGirl/home` 没有被创建）。

**路径要先 canonical**：宿主认 realpath，macOS 的 `/tmp` 是 `/private/tmp` 的软链。
插件里 `canonicalPath()` 把她的家统一成 realpath；迁移脚本也一样。否则工作区记录（realpath 过）
和会话头（原样写）对不上，会话会被静默过滤掉（表现就是 `/whale/talk/recent` 返回 0 条）。

**会话怎么迁（不是"不迁"）**：会话目录是 `sessions/<从 cwd 算出来的键>/<会话 id>/`，
日志头里也带着 `cwd`。迁移做四件事：
1. 整棵 `sessions/` 搬进新家；
2. 她那个工作区的目录键换成新路径；
3. **只重写第一帧**（第一帧必须恰好是一行头；把整份合成一帧会被判
   "first frame is not exactly one header line"，整条会话报废——踩过）；
4. `storages/workspace.json` 里她那个工作区的 `path` 换成新路径；投影缓存删掉重建。
   `session-query-sqlite` 是 `:memory:`，不用管。

**`scripts/move-home.mjs`**
`--dry-run` 看计划；直接跑搬家；`--check` 在重启后自检（七个人设/记忆文件、pack.log 有新行、
`/whale/talk/recent` 返回历史）。它会：搬数据、搬会话并改键、改 workspace.json、
给装了鲸鱼娘的 profile 写 `session-persistence-jsonl.root = <新家>/sessions`、
把宠物 plist 的 `WHALE_DATA` 换成 `WHALE_HOME`（只改指向本次要搬的目录的那份 plist）。
宿主还在跑（ui.json 里的端口连得上）会拒绝，`--force` 可跳过。

**实测（隔离 home-040，0.6.2，真 boot）**
- 搬完重启：`pack.log` 新行、`/whale/talk/recent` 200 + **20 条历史**、七个人设/记忆文件都在。
- 应用层独立性：在 `DSH_HOME` 里放一个诱饵 `whale-girl/workspace/SOUL.md`（内容"诱饵…"）
  再重启 → 新家 pack.log 照写、历史照常、她的 SOUL 没变、诱饵没被读。
- `--check` 全绿；`verify.py` 28 项全绿。
- 升级安全：只拷 profiles/storages + 老位置数据、不设 WHALE_HOME 起宿主 → 数据仍在老位置，
  模拟的 `~/WhaleGirl/home` 没被创建。

**没做**：没有把 dsh-im 的 workspace（`$DSH_HOME/im`）搬进内容层；那是 IM 插件的目录，
等渠道那件事一起定。**发布**：`dist/whale-girl-bot-0.6.2.tgz`（`scripts/` 进了 files）。

## 0.6.3（2026-11-01）：IM 机器人默认就是她（伴生方案 + 一次改好）

**结论先说**：`dsh-im@5.9.0` 对外的口子只有三样，决定了这件事只能做到"半自动"：

1. **事件**：`dsh-im/session-pre-bind` / `dsh-im/session-unbind` 是真正的 cordis 事件
   （`lib/index.js` 里 `s9({channel, emit})` → `ctx.emit`），任何插件可以 `ctx.on` 订阅，
   载荷有 `channel/botId/sessionId/conversationKey/chatType/chatId/threadId/senderId/senderName`。
   **但它是"写完之后的通知"**（`setSession` 成功后、`session.create` 之前才 emit），不能否决、不能改指向。
2. **宿主服务** `dshIm`（`ctx.provide('dshIm', Object.freeze({...}))`）：`consumeInbound` /
   `historyChecked` / `replyChecked` / `sendChecked` / `send` / `describeConversation(Sync)` /
   `describeBot` / `listTargets` / `createTarget` / `listBots`。**没有** setSession / setWorkspace / setAgentPreset。
3. **每渠道 HTTP 端点**：DingTalk 的端点表（`var kD="/dingtalk", vA=...`）里有
   `bot.workspace.set`、`bot.agent-preset.set`、`bot.model.set` 等，**没有 `bot.session-binding.set`**；
   后者只出现在 email 渠道的端点表里（`gl`）。客户端 `lib/client.js` 也印证：会话绑定那三行注释就在 email 的扩展表里。

所以：**配置默认值可以用配置层做；已有机器人的工作区/preset 有端点；"私聊绑 whale-room"没有公开 API。**

**`scripts/bind-im.mjs`**（改文件，不是调接口）：停宿主 → 改
`<DSH_HOME>/integrations/dsh-<channel>/workspaces.json`（每机器人 workspace/preset）和
`bots/<botId>/state.json` 的 `sessions`（`p2p:*` → `whale-room`，默认不碰群聊，`--all` 才碰）→ 重启。
dsh-im 的状态是**启动时读进内存**的，所以必须停着改。脚本：`--dry-run`、`--channel`、`--session`、
`--preset`、`--no-config`、`--force`；改前自动 `.bak-<时间戳>`；workspaces.json 要求 version 2、
bot state 要求 version 1，版本不对就拒绝（形态变了别猜）。
另外它会往装了 `@xmanrui/dsh-im` 的 profile 的 `cordis.patch.yml` 追加
`- id: xmanrui-dsh-im` + `config.workspace/agentPreset`，之后新接入的机器人不用发指令。

**缺口（要知道）**：一次性改文件只覆盖**已存在的对话**。新配对一个新的机器人、或另一个钉钉号来私聊，
会得到一条新会话（preset/工作区是对的，但不在 whale-room 里）。
真正的自动绑需要上游加一个 `dshIm.setSessionBinding(botId, conversationKey, sessionId)`
——控制器里已经有这个方法，email 端点也在用，等于只差把它挂到公共面/其它渠道的端点表上。

**实测**：在 `~/.whale-girl/integrations/dsh-dingtalk` 的**副本**上跑：
`dry-run` 打出 `dt_b0f0…：工作区 /Users/vlln/.whale-girl/whale-girl/workspace → <新家>/workspace，preset whale`
`对话 p2p:20485232151259267：session-2630e977… → whale-room`；真跑后 workspaces/agentPresets/sessions
三处都对，`seenMessageIds` 等其它键原样保留，`.bak` 生成。**没有在他的宿主上跑**（要停宿主，得他来）。

### 0.6.3 增补：一个她，每个入口（客户端半，2026-11-01）

**问题**：钉钉私聊已经绑在 `whale-room`（`bots/<botId>/state.json` 的 `sessions["p2p:…"]`，实测
22:57 / 23:01 两条 `user/message` 的 `source.rpcId` 是 `dingtalk-…`，落在 whale-room 里）。
用户却说"钉钉走独立会话"——真正分叉的是**浏览器**：普通打开 `http://127.0.0.1:<port>/`
时客户端半只认 `#whale`（桌宠带进来的意图），没有它就直接 `return`，于是页面加载自己建的那个
空白会话成了对话现场（实测 `session-6b925a8e`，`agentPreset: standard`，runtime-context 写着
Web GUI URL）。用户 22:50 / 22:55 的两句就是落在那里，和 whale-room 自然是两段上下文。

**改法**（`lib/client.js`，只此一处）：不再"没有 `#whale` 就不管"，改成每个页面加载都判断
"现在这个会话是谁"：

- `hereSessionId()` 读 `[data-conversation-session]`（房间去痕 CSS 早就依赖这个属性）；
- 已经是 whale-room → 什么都不做（也不必有空白草稿）；
- 是别的会话且 `blank !== true`（里面有话）→ **留在原地**：那是后台，用户自己打开的；
- 空白会话 / 还没挂载出会话（给 2.4 秒宽限）→ 打开 whale-room，随后照旧 `cleanupBlankDrafts`。

`#whale` 那条路一个字没改（`window.__DSH_WHALE_REQUEST__` 有值就直接进房间）。

**验证**：宿主重启后取 `/plugins/??whale-girl-bot/client.js&rev=…`（rev 从 index 的 boot payload 里
读），返回 200 / 12539 字节，`grep -c hereSessionId` = 2、`applied:${requested ? "flag" : "auto"}` 在。
**没验到的**：真浏览器里的落点。headless Chrome 在这台机起不来
（`sandbox_extension_issue_file failed … Operation not permitted`），所以"打开就进房间"这一条
只有服务端证据 + 代码路径，等用户开一次页面确认。

**顺带**：`dsh plugin add` 在离线/代理不稳时会挂在 registry 重试上（`@img/sharp-*` 可选平台包，
`error (23)`），要先 `pnpm remove` 再 `add <tgz> --offline`（本次实测 428ms 装好）。

## 0.6.4（2026-11-02）：消息里的 markdown 与图片

面板和气泡不再只画纯文本。三件事：渲染 markdown、把她提到的本地图直接画出来、
把用户贴/拖进来的图送进她的会话。

**桌面半（`desktop/pet/rich.py`，新文件）**

- `split_images(text, base_dirs)` → `(去掉图片引用的 markdown, [绝对路径])`。认三种写法：
  `![](path)`、整行只有一条路径（可带反引号）、以及模型常用的 `![](</绝对路径>)` 尖括号形式与
  `![a](path "标题")` 标题形式。**只认本地存在的文件**；不存在的路径原样留在文字里，
  也不加载任何网络图片。
- `build/height/natural_width/fold_attr`：`**粗**`、`*斜*`、`` `码` ``、链接（带 NSLink）、
  标题（加粗）、列表（真悬挂缩进：`firstLineHeadIndent=SPACE_L`，`headIndent=SPACE_L+marker`）、
  任务列表、引用、分隔线、围栏代码块、管道表格。空行不再生成空段落（段间距就是间距），
  最后一个段落不带走 `paragraphSpacing`。代码行用等宽空格补齐到排版宽度，底色才是一整条。
- `load_image` 按框缩图并缓存（键里有 mtime）；`encode_attachment` 长边缩到 `ATTACH_MAX_EDGE`
  再 base64，有 alpha 走 PNG，否则 JPEG。
- `pet.py` 里 `import rich` 失败会退回 `_PlainRich`（只画文字），启动日志写明
  `message markup: rich|plain (<原因>)`。消息级渲染失败不影响其它消息。
- 样式仍然只来自 `theme.py`（新增 `mono()`、`CODE_BG`、`QUOTE_BAR`、`IMAGE_*`、`ATTACH_*`）；
  `motion/verify.py` 的 style 检查现在也扫 `rich.py`。
- 面板：文字仍是原生 `NSTextView`（可选、可 ⌘C/⌘A、右键复制整条＝原始 markdown）；
  图片是独立的 `ChatImage` 子视图（圆角、点击用系统应用打开）；图不受折叠行数限制，
  文字折叠时图照旧显示。
- 气泡：渲染同一份 markdown；只画第一条图（`BUBBLE_IMAGE_MAX_*`），**有图时不计时自动消失**，
  点图打开原图。
- 输入：⌘V 有图/文件时入草稿而不是粘贴文字；拖到输入框同理。草稿缩略图在输入框上方，
  带 × 可删；最多 `ATTACH_MAX` 张。发送时把 base64 一起 POST，`talk_say(text, images)`。
- 用户贴来的图在会话里是宿主附件：`recent` 给 `images:[{id,mediaType}]`，桌宠用
  `/whale/talk/image?id=` 取字节存到 `<data>/cache/talk/`（按 id 缓存；失败记 `""` 不再重试；
  启动时清掉 3 天前的草图和附件）。
- 已知代价：复制代码块会带上补齐用的尾随空格；比面板更宽的代码行会折行，底色只覆盖字形。

**宿主半（`life.mjs`）**

- `clean()` → `cleanTalkText()`：逐行只去**行尾**空白，保留行首缩进（嵌套列表与缩进代码块
  不再被压平）；哨兵判断改用 `trimStart()` 后的行首。
- `GET /whale/talk/recent`：每条消息都带 `images:[{id,mediaType}]`（没有就是 `[]`）。
  只有图片没有说话的消息也返回（`text:''`），并算作他说话了（`turnHasUser`）。
- `GET /whale/talk/image?id=<附件id>`：`sessionController.attachment({sessionId,attachmentId})` →
  返回字节；id 必须匹配 `^[A-Za-z0-9_.:-]{1,120}$`（否则 400），取不到 404，不记 id 与内容。
- `POST /whale/talk/say`：可带 `images:[{mediaType,data}]`（≤4、base64、四种类型），
  内容 = 有文字时的 text part + 图片 part；只有图没有字是合法的。`steer/queue` 逻辑不变。
- **产品决定（用户定）**：不把工具产出自动贴进对话。她要说给你看的图，就自己在回复里写路径；
  小窗是她的嘴，不是终端日志。

**发版事故两条（都别再踩）**

1. `dsh plugin add` 传**相对路径**的 tarball 会被 pnpm 当成 GitHub 仓库（`owner/repo`）去 resolve，
   报 git 错误并把插件从 profile 摘掉。**永远传绝对路径**。恢复方式：绝对路径 `add` 回来，
   `package.json` 的 `dsh.profile.bundles` 会一起补回。
2. 宿主端口：`webserver` 的默认是 `ctx.webStartup.port ?? 3080`。这台机器上 3080 被另一个
   harness（cwd `~/agent-space`）占着，所以重启她的计算机会 `EADDRINUSE` 起不来。
   **LaunchAgent 的 `WHALE_BOOT_CMD` 已固定 `--port 54379`**（她原来的地址），plist 已备份。

**验证**

- `python3 desktop/pet/test_rich.py` 18 项全 PASS（含 6000 字折叠 22–26ms）。
- `python3 desktop/pet/verify_chat.py`、`verify_interaction.py` 真窗口 PASS；
  `motion/verify.py --data ~/WhaleGirl/home` 28 项 PASS。
- 真机小窗：rich 断言（粗体/行内码/代码块/表格/链接/折叠）+ 两张真图 + 用户附件图，
  真窗口截图见交付；真对话里她自己写的 `![](<…/whale.png>)` 已能直接画出来。
- 宿主实测：`recent` 200 且每条都有 `images`；未知 id 404、路径穿越 400、空发送 400、
  非法 base64 400、超过 4 张 400。
- **没验到**：一次真实"贴图给她、她能看见并回答"的往返（需要用户自己贴一张；模型口径
  `deepseek-flash` 声明了 image 输入，她也有 `read_image` 工具）。

## 0.6.5（2026-11-02）：收尾，不加功能

第一版跑通之后的清理，行为不变：

- **git 基线**：仓库此前没有版本控制（桌面代码 3888 行、一天里改了十几处）。
  先按当时的真实状态建基线并打 `v0.6.4`，之后才动代码；`reference/`（外部克隆）不入库。
- **`./verify.sh`**：把语法检查、PyObjC 硬规矩、渲染单测、两个真窗口交互脚本、
  动作库与样式闸门合成一条命令，失败非零退出。以前要手敲四条，靠自觉。
- **删掉一条死通道**：宿主每 1.5 秒读一次 `pet-replies.jsonl`，桌宠写它的 `send_reply`
  只剩定义、没人调用（0.5.x 面板直连宿主后的遗留）。少一个常驻定时器、少一处会误导人的接线。
- **文档拆分**：`AGENTS.md` 769 行里大半是版本流水，拆成 `CHANGELOG.md`（历史与实测数据）+
  `AGENTS.md`（现在就成立的硬约束、纪律、路径与发版方式）。
- **发版链固化**：`scripts/release.sh`（验证 → 升版本 → 打包）与 `scripts/deploy.sh`
  （绝对路径安装 → 重启宿主与桌宠 → 探一次 `recent`）。今天两次翻车（相对路径被 pnpm 当
  GitHub 仓库、3080 端口被占）都出在这条手工链上。

## 0.6.6（2026-11-02）：小窗的六处打磨

- **「更早的在网页里看」原来是死 UI**：宿主 `recent` 固定切最近 20 条，面板却用"超过 20 条"判断要不
  要显示链接，两边永远对不上。宿主改回 `hasMore`，面板照它显示——现在点得进后台了。
- **多行输入**：输入框换成 `NSTextView`，一到四行自适应，`Shift+Enter` 换行、`Enter` 发送、
  发送后回到一行。以前多行草稿存得下、显示不出来。
- **她提问时不再是一片空白**：宿主从 `tool/call` 的 `ask_user_question` 参数里认出还没回答的问题，
  `recent` 带出 `pendingQuestion`；面板在输入框上方给一条蓝色提示条（问题 + 「点开回答」），
  点一下进后台用官方卡片回答。桌面只负责"让你知道她在等"，回答的链路仍归后台。
- **远程图片不再裸奔**：`![alt](https://…)` 降级成可点的链接；本地文件才画图。
- **时间行去重**：主动消息只在距上一条超过 10 分钟（用户消息 5 分钟）或跨天时才盖时间，
  她连着几条定时检查不会再被时间戳切碎。
- **图片右键**：打开原图 / 拷贝图片 / 在 Finder 中显示。
- 新增 `desktop/pet/verify_compose.py`（多行输入、Shift+回车、提问条、更早链接、时间行、图片右键），
  已接进 `./verify.sh`。

## 0.6.7（2026-11-02）：历史入口有样式了 + 她的自我认识

- **「更早的在网页里看」不再是裸文字**：换成自绘胶囊（`HistoryLink`），灰底、圆角、左对齐、
  悬停变亮、指针变化，点一下进后台。之前它是 `NSButton` 的默认居中文字，和面板排版不贴。
- **人设（数据层，不进包）**：`IDENTITY.md` 里她把"我是一条小鲸鱼"改成**"我是一条鱼，一条小鲸鱼"**，
  并写明"有人纠正说鲸鱼不算鱼，本鱼不听"；`SOUL.md` 的「我的名字」加了**自称"本鱼"**的用法
  （得意、嘴硬、宣布决定时用，平常还是"我"，句句本鱼就成演了），示例里补了三处。
  出厂默认 `personas/characters` 没动——她的 IDENTITY/SOUL 是她自己的文件，不该被出厂覆盖。

## 0.6.8（2026-11-02）：历史入口定稿

- 文案从「↑ 更早的在网页里看」改成「**完整对话**」，胶囊收窄到文字宽度并水平居中；
  `verify_compose.py` 加一条居中检查（偏离中心 ≤ 2px）。

## 0.6.9（2026-11-02）：对齐的细节

- **胶囊文字真正居中**：之前用段落对齐去画「完整对话」，实际渲染成右对齐——左边空 41px、右边 10px。
  改成按 `sizeWithAttributes_` 量出的文字尺寸用 `drawAtPoint` 定位，胶囊宽度也按文字收（68px），
  现在左右各 13px。`verify_compose.py` 加了像素级检查：真画一遍，量文字在胶囊里的左右留白。
- **右侧那 12px 隐形留白去掉**：`SCROLLBAR_PAD` 是滚动条还显示时留的余量，藏了滚动条之后
  用户消息右边比她的左边宽 12px（26 vs 14）。改成 0，现在两边都 14；加了"我的话贴右边、
  她的话贴左边"的布局检查。
- **回车判定不再读系统当前事件**：`doCommandBySelector_` 原来会回退去看 `NSApp.currentEvent()`，
  偶尔把上一次 Shift+Enter 的状态带进来，把发送当成换行（测试里偶发）。改成只认本次 `keyDown_`
  记下的修饰键，连跑三次稳定。

## 0.7.0（2026-11-13）：把长活交给普通 DSH Worker

她不再自己一个人扛着跑完长任务：交办给已经配对的另一台 DSH 上的普通 Session，自己继续陪人说话。

- **`worker_*` 工具**（`lib/worker-tools.mjs`）：`worker_hosts / start / send / read / track / update / stop`。
  交办和补充都是普通文本，宿主一接收就返回，不等 Worker 回话；只有她调用 `worker_update` 确认过的
  `endSeq` 才算处理完，中途被打断的结果会留着重新通知。
- **按 turn 读结果**（`lib/remote.mjs`）：只取已结束 turn 的最后一条回复。`final=false` 的中断、
  出错、取消都不当结果。会话列表里的游标是缓存、崩溃后可能很旧，读之前会往后探到真实日志末尾。
- **工作索引**（`lib/work.mjs`）：目标、自然语言说明、Session 与游标；宿主每轮只拉状态不调模型，
  有新结果才排队通知；重启和压缩后用快照恢复。
- **工具只挂在鲸鱼娘 preset**（`agent.mjs`）：装在宿主作用域会让普通 Worker 也看见 `worker_*`，
  现在由 `whale-girl-bot/agent` 单独注册。
- **配对页**：桌宠右键「连接 DSH」打开 `/whale/connections`，可配对、探测、移除；页面只显示公开字段。
- **实测**：隔离宿主 + 脚本化假模型跑通 34 项检查（配对、非阻塞、修改只到目标、提问转达、重启、
  崩溃续做、`/compact` 后快照重建）；单元测试 30 项。真实模型与真机点击未验。

### 0.7.0 附带：适配 DSH 0.2.2 与桌宠自启修复（2026-11-14 实测）

升级到 DSH 0.2.2-rc.2 后暴露了三处，都会让真实环境直接不可用：

- **`sessionController.inspect` 没了**：0.2.2 用 `events()` 分页读同一份日志。新增 `readSession()`，
  先用 `list()` 拿 header（preset、cwd、是否派生），再倒着翻完 `events()` 按 seq 归位；旧宿主仍走 `inspect`。
  不修就是对话面板 500。
- **preset 里的 `dsh-tool-subagent-control/list-agents` 子路径不存在了**：整条 preset 起不来
  （`tool-subagent-list-agents ... never started`），恢复她的会话直接失败——桌宠发消息 500。
  该子路径已删，`dsh-tool-subagent-control` 自己就提供 `list_agents`。
- **桌宠拉不起宿主**：launchd 的 PATH 没有 pi-node，`dsh` 的 `#!/usr/bin/env node` 直接
  `env: node: No such file or directory`。`boot_host()` 现在找到 node 所在目录并补进子进程 PATH。

另外把 `/whale` 路由的空 500 改成写宿主日志（之前只回 500、不留痕迹，排查全靠猜）。
隔离站 34 项端到端检查在 0.2.2 上全绿；真实宿主：`talk/recent` 200、`connections` 200、
`talk/say` 200 并收到她的回复。
