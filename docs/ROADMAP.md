# Bloo（蓝莓鲸）· 项目路线图（Roadmap）

> 本文件只定义阶段目标、核心验收边界与防发散护栏，不记录逐日流水；版本变更见 [CHANGELOG](../CHANGELOG.md)，术语口径见 [术语表](GLOSSARY.md)，产品定位见 [产品基准](product-baseline.md)。

## 指导原则

1. **薄底座 + 强自由度（Bitter Lesson）**：系统底座只提供干净的原子能力（Trigger、Memory/Notes、Delegation、Surface）；整理策略、主动关联、通道回执与委派决策交由提示词与强模型判断，不在代码里堆砌重型状态机与自动反应。
2. **对抗层级意图偏离**：通过**委派前一句意图对齐**、**委派传 Why + 反例**与**过程轻透明可随时打断**压住偏离，而非增加重型验收沙盒。
3. **可用先于扩张、约束优于自觉**：先修平日常硬伤与边界违例；能机检的工程规则（架构边界、工具契约、COMPAT 到期、文档预算）一律收进 `npm run check`，不靠记忆与自觉维持。

---

## 已完成里程碑（M1 – M5）

| 里程碑 | 阶段目标 | 标志性产出 |
|---|---|---|
| **M1 · 可用性基线** | 消除日常阻塞硬伤，建立防 UI 漂移护栏 | 统一组件原语与 4px 网格、乐观更新防闪烁、静态 UI 守卫、`UiShowcase`、[术语表](GLOSSARY.md) |
| **M2 · 核心闭环与架构收敛** | 落地极简插件底座与单大脑运行闭环 | 单出口路由与 `AgentBridge`、`HEAD` 懒换窗与 `no_reply()`、`plugins/matter`（原 goal）与 `plugins/memory`（CQRS）、4 动作 `worker_*`、双轨富交互卡片 |
| **M3 · 日常协作与个性化** | 升级对象级对话协作与克制主动陪伴 | 后台活动四参数统一抽象、[`whale://` 资源定位协议](3-architecture/whale-uri.md)、`@` 对象引用与 `/` 只读命令、`heartbeat` 主动心跳 |
| **M4 · 看得见她在做什么** | 后台透明化与后端插件化扩展边界 | L1「后台」（以 Agent 为单位投影）、可扩展 `worker-*` preset、`plugins/vault` 本地笔记库挂载、一级导航拆分为 `文件 / 笔记 / 记忆` |
| **M5 · 她在自己成长** | 落地「交付快环 + 进化慢环」 | L1「动态」（`plugins/feed` 异步时间线）、主对话草稿审批制持续学习（`plugins/learning`）、2 阶异步深度推断与自身记忆物理隔离（`plugins/dream` / `self/`） |

---

## Milestone 6：3D 桌宠、Bloo 品牌化与体验/工程基线（收尾中）

**目标**：完成 3D VRM 桌宠单一协议统一、品牌升级为 **Bloo（蓝莓鲸）**、建立系统自述底座，并将全端视觉/错误态体验与工程防腐体系收口到可长期自用的稳定基线。

### 已完成 ✅
1. **3D VRM 桌宠与单一 Body Surface 协议**：以 `Blueberry.vrm` 3D 引擎取代 2.5D rig，5 路正交 cue 通道、12 个动作、按屏幕工作区自动算尺寸（18% 高度、3:4）、6 区 3D 触摸反馈，以及经 `self_inspect("pet")` 透出的精确屏幕/脚底物理坐标（`point_at`）；支持 `$WHALE_HOME/stickers/` 贴纸按 mtime 热加载覆盖。
2. **Bloo（蓝莓鲸）品牌与全端体验收口**：应用更名为 `Bloo.app`（底层 `~/.whale` / `whale://` / `whale-girl-bot` 不变），分离扁平品牌符号与 3D 定妆照头像；落地 macOS 三档响应式断点、深层导航返回栈、8 套独立 Light/Dark 经典主题、CoreText 原生字体平滑、L2 切页零闪烁（`<KeepAliveSwitch>`）与 5 态互斥错误/离线/空态流转（`<ViewStateGate>` + `<AppErrorBoundary>` + TopBar 一键重连）。
3. **系统自述底座（[System Manifest](3-architecture/system-manifest.md)）**：代码就近 `__doc__` + `app-map.mjs` 单源真相，三端投影到 Agent `self_inspect`、自动生成参考文档与 `/whale-manifest` 运行态直读，完成工具双向契约、设置深链滚动脉冲高亮与 `skills` 实时状态兜底。
4. **自扩展底座（[Channel & MCP](3-architecture/extensions.md)）**：统一 `extensions-state` 审批与防篡改哈希、`secrets.json` 本机凭据注入、Channel 热注册（`feishu` / `webhook`）与 `mcp_propose` 接入流程。
5. **工程防腐与可机检守卫**：落地 Dumb Renderer 边界守卫（`[C-Boundary]`）、`COMPAT(remove-by: X.Y.Z)` 到期阻断、`cordis.patch.yml` 导出校验、`dsh 0.3` 工具契约单测、全套 `dsh 0.3` 集成/E2E 自动化测试、`AGENTS.md` / `LESSONS.md` 行数预算与统一沙盒工作流（[dev-workflow.md](4-operations/dev-workflow.md) / `scripts/dev-sandbox.sh`）。

### 收尾待办（封版 M6 前完成）
- **蓝莓鲸 3D 贴纸包（10 张）**：将 `host/gateway/assets/stickers/` 旧画风贴纸替换为同源 3D 蓝莓鲸贴纸。
- **公网静态资源托管与飞书预设头像**：选定免费静态托管（如 Cloudflare R2 或 GitHub Pages/jsDelivr）托管品牌静态资产，并将 3D 头像公网 URL 填入 `feishu-setup` 的 `appPreset.avatar`。

---

## Milestone 7+ / 后续演进方向

> 以下方向已在架构上预留干净的插件/扩展槽位，但在 M6 封版并稳定自用前**不提前开工、不预埋重型代码**。

### 近期待立项（按真实使用痛点触发）
- **轨迹感知反馈地基与本地反思闭环（[feedback.md](3-architecture/feedback.md)）**：先落地确定性 `plugins/feedback` 地基（Tier 0 运行态诊断 / Tier 1 结构化轨迹骨架 / Tier 2 脱敏预览切片 + 标准化导出/投递）；再挂接内置反思 Skill / 后台作业，在本地对完整轨迹做根因分析与脱敏压缩（产出最小复现与 Eval 种子），经确认卡外发。
- **内容级自扩展闭环（槽位说明书 + 统一审批）**：为 Skill / MCP / Webhook 及自定义 `worker-*` 模板补齐按需可读的配置 schema 与内置指导，让主助手能自主起草配置并经统一审批卡生效。
- **Agent 受控修改设置**：在 `System Manifest` 之上开放白名单设置写工具，允许她应用户要求直接调整安全范围内的设置项（无需只靠指引点击）。
- **权限模型收敛**：评估从当前 `danger-full-access` 迁往更细粒度写入控制（如全局 `workspace-write` + 越界走审批卡，或仅主助手受限），使笔记库可写子目录与事项工作目录由软约定升级为真约束。
- **事项过程文件与执行轨迹**：为每个 `Matter` 提供默认工作目录与 `matter:<id>` 数据源，并在「后台」补齐执行器的实时执行轨迹与中间产物视图。
- **动态富内容发布（图片、文本、卡片）**：支持在「动态」直接发布和展示图文混排、图片附件与富交互卡片，补齐「动态」作为异步信息流的完整表达能力。
- **多模型 / 多 Provider 配置与 Agent Preset 选模**：支持在设置中配置多个模型 Provider 与模型列表，并允许不同 Agent preset（主助手、`worker-*`、后台例行/梦境等）按需独立选择模型。
- **应用内更新与自动发版闭环**：复用 Tauri 官方 `tauri-plugin-updater` + GitHub Releases 签名清单（`latest.json` + `.app.tar.gz`），`build-app.sh` 封版联动生成签名产物；「设置 → 通用 → 关于」提供静默检查更新与一键重启安装。
- **Dock 图标点击微动效**：在 macOS `applicationShouldHandleReopen` 激活时通过 4–6 帧 PNG 序列播放一次 320–400ms 的 wink / 呆毛轻晃微反应，播完复原静态图标、零常驻开销。
- **个人信息设置（称呼、头像等）**：支持用户在设置中配置希望被 Agent 称呼的名字、个人头像等基础信息，并统一反映到对话、动态评论与人设上下文中。
- **全 App 快捷弹窗与全系统快捷呼出**：应用内任意页面支持统一快捷键唤起快捷命令/跳转面板；并支持 macOS 全局快捷键随时呼出轻量浮窗（如在任意软件中一句话让 Agent 速记事项或灵感）。
- **通道表达能力完备**：让各外部通道具备完整的表情回应、引用回复、卡片渐进降级能力（是否使用由她自主判断）。

### 远期槽位（多端 / 生态 / 元能力）
- **「今天」视图与云端 Connector**：薄复用 MCP / 标准插件接入 Google Calendar / Gmail / GitHub 等，配合聚合「今天」L1 视图；支持可定制的一级导航（顺序与显隐）。
- **后台活动与外部执行器演进**：出现真实需求时，再补齐外部编码工具驱动登记接口、`HEAD` 之外的有名固定会话指针、例行活动间接力与声明式加载。
- **元思维与元学习**：在 `ctx.routines` 挂载元认知作业，消费运行台账、`Worker` 成败记录与 `Matter` 卡点，提出 Prompt / Skill / 策略改进提案（经草稿审批闭环生效）。
- **受控代码级自演化（显式授权）**：不把源码架构塞进常驻 Manifest、严禁主助手直接修改生产代码；仅在用户显式指向仓库并授权时，委派 `worker-code` 在隔离分支读取 `AGENTS.md` / `docs/3-architecture/` 与真实源码完成修改，跑通 `npm run check` 与测试后交由用户审查合入。
- **独立设备与手机端**：`<DSH_HOME>` 主大脑运行在专属常驻设备，桌面 `desktop` / `pet` 与手机端 `mobile`（作为标准 `ChannelAdapter`）经解耦的 `AgentBridge` / `Gateway` 共享同一个 `HEAD`。

---

> **持续护栏**：不做自研重型多 Worker 编排平台、双向笔记同步引擎、容器化验收沙盒或第三方前端界面代码插件系统（重型工程任务优先薄委派给外部现成 Harness）；界面文案保持轻量双语对照字典与对齐测试，不引入重型 i18n 框架。
