# Bloo（蓝莓鲸）· 项目路线图（Roadmap）

> 本文件只定义阶段目标、核心验收边界与防发散护栏，不记录逐日流水；版本变更见 [CHANGELOG](../CHANGELOG.md)，术语口径见 [术语表](GLOSSARY.md)，产品定位见 [产品基准](product-baseline.md)。

## 指导原则

1. **薄底座 + 强自由度（Bitter Lesson）**：系统底座只提供干净的原子能力（Trigger、Memory/Notes、Delegation、Surface）；整理策略、主动关联、通道回执与委派决策交由提示词与强模型判断，不在代码里堆砌重型状态机与自动反应。
2. **对抗层级意图偏离**：通过**委派前一句意图对齐**、**委派传 Why + 反例**与**过程轻透明可随时打断**压住偏离，而非增加重型验收沙盒。
3. **可用先于扩张、约束优于自觉**：先修平日常硬伤与边界违例；能机检的工程规则（架构边界、工具契约、COMPAT 到期、文档预算）一律收进 `npm run check`，不靠记忆与自觉维持。

---

## 已完成里程碑（M1 – M6）

| 里程碑 | 阶段目标 | 标志性产出 |
|---|---|---|
| **M1 · 可用性基线** | 消除日常阻塞硬伤，建立防 UI 漂移护栏 | 统一组件原语与 4px 网格、乐观更新防闪烁、静态 UI 守卫、`UiShowcase`、[术语表](GLOSSARY.md) |
| **M2 · 核心闭环与架构收敛** | 落地极简插件底座与单大脑运行闭环 | 单出口路由与 `AgentBridge`、`HEAD` 懒换窗与 `no_reply()`、`plugins/matter`（原 goal）与 `plugins/memory`（CQRS）、4 动作 `worker_*`、双轨富交互卡片 |
| **M3 · 日常协作与个性化** | 升级对象级对话协作与克制主动陪伴 | 后台活动四参数统一抽象、[`whale://` 资源定位协议](3-architecture/whale-uri.md)、`@` 对象引用与 `/` 只读命令、`heartbeat` 主动心跳 |
| **M4 · 看得见她在做什么** | 后台透明化与后端插件化扩展边界 | L1「后台」（以 Agent 为单位投影）、可扩展 `worker-*` preset、`plugins/vault` 本地笔记库挂载、一级导航拆分为 `文件 / 笔记 / 记忆` |
| **M5 · 她在自己成长** | 落地「交付快环 + 进化慢环」 | L1「动态」（`plugins/feed` 异步时间线）、主对话草稿审批制持续学习（`plugins/learning`）、2 阶异步深度推断与自身记忆物理隔离（`plugins/dream` / `self/`） |
| **M6 · 3D 桌宠、品牌化与体验/AX 基线** | 品牌升级为 **Bloo（蓝莓鲸）**，完成视觉、通知、Prompt 与工程防腐全端收口 | 3D VRM 桌宠单一 Body Surface 协议；[System Manifest](3-architecture/system-manifest.md) 自述底座与 [Channel/MCP](3-architecture/extensions.md) 扩展底座；四层通知与静默体系；全局 UI 原语收口（`<Sheet>`、Apple HIG 4 级字阶、语义化按钮与图标、骨架/模糊加载）；Prompt 两层五文件物理切割（只读 `SAFETY/RUNTIME` + 可编辑 `IDENTITY/VALUES/SOUL`）、机器面纯结构化事实与单一内置 `worker-general`；全套架构/UI/AX 机检守卫与集成/E2E 测试 |

> **发布前资产清零（独立于功能里程碑）**：替换 10 张同源 3D 蓝莓鲸贴纸包；为 `feishu-setup` 配置公网静态托管的 3D 预设头像 URL。

---

## Milestone 7：日常高频体验闭环（下一阶段）

**目标**：围绕「每天高频自用」补齐个人身份、随时呼出、富媒体动态与新 Prompt 实测调优，把单机日常体验打磨到顺手自然。

1. **新 Prompt 体系实测与 Eval 调优（✅）**：已完成进程内 M7 Eval 翻新（12 条高信噪比用例 + `--ax-probe` 摩擦自报），统一全第一人称视角并固化 `m7-baseline.json`（91.7%），同步落地 `matter_list(query)` 与可选 `deliver.summary`。
2. **个人信息设置（称呼、头像，✅）**：落地独立 `plugins/user-profile` 插件（`<WHALE_HOME>/profile.json` + 本地头像 + `whale:user-profile` 结构化注入）与「设置 → 通用 → 个人信息」，同步反映到动态评论头像与称呼。
3. **全 App 快捷面板（`⌘K`）与 macOS 全局快捷呼出（✅）**：应用内任意页面 `⌘K` 唤起搜索/跳转/动作面板（复用 `<Sheet>` 与 LIFO Escape 栈）；macOS 原生 Carbon `RegisterEventHotKey` 全局热键（默认 `⌥Space`，支持设置页开关与自定义录制）呼出跨 Space 独立浮窗（`?surface=quick`），`Enter` 后台速记并归还焦点、`⌘Enter` 发并打开主窗口。
4. **动态富内容发布（图文与卡片，✅）**：支持双人朋友圈图文发布（本机路径/剪贴板截图自动归档至 `<WHALE_HOME>/feed/media/` 并经 `/gateway/feed-media/` 持久化提供）、1/2/4/9 图自适应九宫格与 `<ImageLightbox>` 大图预览，以及动态内 `<RichCard>` 交互回传与 `card_update` 原地更新闭环。

---

## Milestone 8：多模型、分发与自扩展闭环

**目标**：打通多模型路由、自动发版更新、本地轨迹反思与受控扩展，达到可长期演进、可稳定交付他人使用的工程水准。

1. **多模型 / 多 Provider 配置与 Preset 独立选模**：支持在设置中维护多个 Provider 与模型清单，并允许主助手、执行器与各后台 Agent 按需独立选模。
2. **应用内更新与自动发版闭环**：复用 Tauri `tauri-plugin-updater` + GitHub Releases 签名清单（`latest.json` + `.app.tar.gz`），`build-app.sh` 联动生成签名产物，「设置 → 通用 → 关于」提供静默检查与一键重启更新。
3. **轨迹感知反馈地基与本地反思闭环（[feedback.md](3-architecture/feedback.md)）**：落地 `plugins/feedback` 三级诊断与脱敏切片；挂接本地反思作业分析根因并产出最小复现与 Eval 种子，经确认卡外发。
4. **内容级自扩展闭环与权限收敛**：为 Skill / MCP / Webhook 及自定义 `worker-*` 模板补齐按需可读的配置 schema 与审批流；评估从 `danger-full-access` 迁往更细粒度写入控制（如 `workspace-write` + 越界审批卡）。

---

## 远期槽位（体验打磨 / 多端 / 生态 / 元能力）

> 以下方向已预留清晰扩展槽位，按真实使用痛点触发，**不提前开工、不预埋重型代码**。

- **体验细节与事项深化**：Dock 图标点击微动效（4–6 帧 PNG wink / 呆毛轻晃）；每个 `Matter` 的默认工作目录与执行器实时轨迹/中间产物视图；外部通道完整表情回应、引用回复与卡片降级；基于 `System Manifest` 的白名单受控改设置。
- **「今天」聚合视图与云端 Connector**：薄复用 MCP / 标准插件接入 Google Calendar / Gmail / GitHub 等，配合可定制的一级导航。
- **外部执行器与后台活动演进**：外部编码工具驱动（Codex / Claude Code 等）登记接口、`HEAD` 之外的有名固定会话指针、例行活动间接力与声明式加载。
- **元学习与受控代码级自演化**：在 `ctx.routines` 挂载元认知作业，消费运行台账与成败记录提出 Prompt / Skill 改进提案；仅在用户显式授权时委派执行器在隔离分支改代码并交用户审查。
- **独立设备与手机端**：`<WHALE_HOME>` 主大脑运行在专属常驻设备，桌面 `desktop` / `pet` 与手机端 `mobile`（作为标准 `ChannelAdapter`）经解耦的 `AgentBridge` / `Gateway` 共享同一个 `HEAD`。

---

> **持续护栏**：不做自研重型多 Worker 编排平台、双向笔记同步引擎、容器化验收沙盒或第三方前端界面代码插件系统（重型工程任务优先薄委派给外部现成 Harness）；界面文案保持轻量双语对照字典与对齐测试，不引入重型 i18n 框架。
