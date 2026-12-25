# Bloo（蓝莓鲸）· 文档导航

> 本体系严格分离四类内容：
> 1. **功能与行为需求（`1-requirements/`）**：零技术、零视觉细节，描述产品应有的用户可见行为与边界；
> 2. **界面与交互设计（`2-design/`）**：视觉语言、配色、卡片/抽屉/桌宠交互形态与四层通知体验；
> 3. **技术架构（`3-architecture/`）**：纯技术结构、数据账本、协议机制与桌面壳运行时架构（一文一域、互不重叠）；
> 4. **运维与验证手册（`4-operations/`）**：运行时地图、评测与压测操作手册。
> 本文档目录严格按**意图与现状分离**维护，不堆放阶段汇报或过期草稿。

## 0. 入口与工程约束

| 文档 | 定位 |
|---|---|
| [项目 README](../README.md) | 产品入口、安装与使用说明 |
| [产品基准](product-baseline.md) | 唯一产品定位：常驻个人助手、唯一主助手与权限底线 |
| [项目路线图](ROADMAP.md) | 阶段目标、真实核心场景与明确暂不做边界（防发散护栏） |
| [统一术语表](GLOSSARY.md) | 产品、文档与新代码的核心术语口径与废弃旧词对照 |
| [工程职责地图](project-layout.md) | 仓库目录职责、改什么去哪里、脚本副作用 |
| [桌宠目录说明](../pet/README.md) | 桌宠素材、协议（`pet/docs/protocol.md`）与 3D VRM 架构说明 |
| [仓库规则](../AGENTS.md) · [文档纪律](AGENTS.md) | 工程约束与四层文档隔离纪律 |

## 1. 功能与行为需求（`1-requirements/` · 零技术、零视觉细节）

| 文档 | 覆盖范围 |
|---|---|
| [对话与外部通道行为](1-requirements/conversations-and-channels.md) | 连续对话、双向引用、桌宠轻陪伴、外部渠道行为与回复去向 |
| [任务推进与委派闭环](1-requirements/tasks-and-delegation.md) | 交办并行、中途改要求、阻塞追问、交付核验与完成归档 |
| [记忆、偏好与自我成长](1-requirements/memory-and-growth.md) | 三类信息、语气偏好 vs 办事流程边界、升级保留与一键撤回 |
| [自动化、权限与安全](1-requirements/automation-and-safety.md) | 定时/事件触发、安静时段、敏感操作确认与本地脱敏 |
| [界面信息架构与功能地图](1-requirements/interface-and-experience.md) | 从左到右三栏树形布局、用户级/Agent级/系统级归属原则、UI 时序与连续性准则、四层通知与静默体系 |

## 2. 界面与交互设计（`2-design/` · 纯视觉与交互规范）

| 文档 | 覆盖范围 |
|---|---|
| [视觉系统、基础组件与窗口骨架](2-design/ui-design-system.md) | Matte Elevated Panel 视觉令牌与 4 配色、4px 网格、三栏窗口骨架与缩窄退化、全局快捷键、六类组件与托盘规格 |
| [角色设定与外皮规范](2-design/character-and-skin.md) | 蓝莓鲸（Bloo）品牌与角色视觉规范、触点浓度梯度与符号/头像分层 |
| [全页面交互契约与状态流转](2-design/conversation-and-views.md) | 全局页面跳转图、全部画面（启动引导/对话/右栏 L3/目标/文件/笔记/记忆/后台/设置）的区块显隐规则、控件契约表与边界态 |
| [桌宠具身交互规范](2-design/pet-interaction.md) | 桌宠定位、双层动作表达、气泡时序与主窗同步、透明穿透热区、文件拖入与右键快捷菜单 |

## 3. 技术架构（`3-architecture/` · 正交技术架构，一文一域）

| 文档 | 覆盖范围 |
|---|---|
| [面向 Agent 开发准则（AX）](3-architecture/agent-experience.md) | Prompt 正向表达、KV Cache 静态/动态分层、工具零冗余参数名、前缀匹配与纯事实返回规范 |
| [系统自述底座（System Manifest）](3-architecture/system-manifest.md) | 代码就近 `__doc__` + `app-map.mjs` 单源真相，三端投影（Agent `self_inspect` / 投影文档 / 前端深链）与契约守卫 |
| [工具底座与能力边界总览](3-architecture/tools-spec.md) | 纯全局索引：三层能力边界、`HyperAgent` 全部工具速查总表、旧工具废弃清单与顶层原则 |
| [Agent 身份与人设规格](3-architecture/persona.md) | 独立 `plugins/persona-whale`（`IDENTITY / WORLD / VALUES / SOUL` 四文件正交分层）、覆盖策略与 KV Cache 静态前缀注入 |
| [HyperAgent 内部运行时架构](3-architecture/hyperagent-runtime.md) | 单大脑 `HEAD` 懒换窗、后台活动四参数统一模型与实现对照、心跳、纯粹 `user` 上下文注入与 `no_reply` |
| [Gateway 与通道架构](3-architecture/gateway-and-channels.md) | `Gateway / AgentBridge` 解耦、`ChannelAdapter`、入站来源标记与出站规则、SSE、`ctx.approval` 与 `channel_*` 规格 |
| [富交互卡片系统架构](3-architecture/rich-cards.md) | 统一 `CardRecord` 双轨架构（原生结构化卡 + 沙箱 HTML Widget）、`card_send / card_update`、5 态机双向回传与跨通道渐进降级 |
| [事项系统架构规格](3-architecture/matters.md) | 独立插件 `plugins/matter`：三层信息定位、唯一原子 `Matter` × `assignee(user/agent)` × 可选 `schedule` × 1 层子事项与 `matter_*`（4 动作） |
| [个人记忆架构规格](3-architecture/memory.md) | 独立插件 `plugins/memory`：`<WHALE_HOME>/memory/`、CQRS 读写分离、`MEMORY.md` Hot Cache + `notes/` + `topics/` + 快/慢整理 |
| [统一执行层规格](3-architecture/worker.md) | 统一 `Worker` 抽象：多驱动平等接入、`worker_*`（4 动作）、`WorkerSummary`、`worker/completed` 自动回传 |
| [Client 与 Pet 桌面运行时](3-architecture/client-and-pet-runtime.md) | Surface 路由分流、前端模块与单向状态流、Gateway API 契约（含 M2 与过渡期清单）、Tauri 托管与 `BodySurface` 协议 |
| [移动端连接与配对架构](3-architecture/mobile-client.md) | `GatewayTransport` 传输接口、一次性配对码与设备令牌权限边界、`clientMsgId` 写入去重及局域网静态托管 |
| [DSH 后台调试面架构](3-architecture/debug-console.md) | DSH 原生双槽位（右侧 `Event Stream` + 左侧 `Whale Runtime`）、跨端统一事件总线与 `/whale-debug/*` 契约 |
| [资源库数据源：文件与笔记](3-architecture/library-sources.md) | `ctx.librarySources` 只读数据源扩展点（`files` / `notes`）、交付产物与附件投影、目录型数据源的越界与上限、`plugins/vault` 挂载与可写目录约定 |
| [`whale://` 应用内资源定位协议](3-architecture/whale-uri.md) | 统一资源地址语法、类型清单、路径越界禁止、`app://` 兼容别名与 `@` 引用书写形式 |
| [慢环成长与动态架构规格](3-architecture/growth-and-feed.md) | `plugins/feed`（L1「动态」）、`plugins/learning`（草稿确认制持续学习）、`plugins/dream`（2 阶异步深度推断）与 `self/` 物理隔离 |
| [运行时扩展架构：MCP 与 Channel 插槽](3-architecture/extensions.md) | `<WHALE_HOME>/{mcps,channels}` 纯标准配置、`<WHALE_RUNTIME>/extensions-state.json` 独立信任状态账本、`dsh-mcp-manager` 复用与 `feishu`/`webhook` 热插拔 |
| [轨迹感知反馈地基架构（Feedback Foundation）](3-architecture/feedback.md) | `plugins/feedback`：三层证据模型（运行态诊断 / 结构化轨迹骨架 / 脱敏轨迹切片）、纯函数脱敏、可替换投递与未来本地反思压缩槽位 |

## 4. 运维与验证手册（`4-operations/`）

| 文档 | 覆盖范围 |
|---|---|
| [开发与 Agent 协作工作流](4-operations/dev-workflow.md) | 三套运行边界、端口与代理剥离、`dev-sandbox.sh` 热更新、测试快线、Commit 与发版纪律 |
| [测试体系规范](4-operations/testing.md) | 单元测试、真宿主集成测试、真全栈 E2E 与 LLM 评测四层边界与反模式清单 |
| [版本协定与发布流程](4-operations/release.md) | Lockstep SemVer 版本规则、Changelog/Tag 约定与 `build-app.sh` / `install-app.sh` 强核验发布链路 |
| [运行时地图](4-operations/runtime-map.md) | `.app` 数据根、boot 顺序、进程形态、凭据生命周期与排障索引 |
| [主助手回放评测](4-operations/evals.md) | 隔离实例回放评测操作手册 |
| [Real DSH 长程压测](4-operations/soak.md) | 长程压测运行条件、参数与判定手册 |
