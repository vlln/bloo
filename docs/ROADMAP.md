# Bloo（蓝莓鲸）· 项目路线图（Roadmap）

> 本文件只定义阶段目标、核心验收边界与防发散护栏，不记录逐日流水；版本变更见 [CHANGELOG](../CHANGELOG.md)，术语口径见 [术语表](GLOSSARY.md)，产品定位见 [产品基准](product-baseline.md)。

## 指导原则

1. **薄底座 + 强自由度（Bitter Lesson）**：系统底座只提供干净的原子能力（Trigger、Memory/Notes、Delegation、Surface）；整理策略、主动关联、通道回执与委派决策交由提示词与强模型判断，不在代码里堆砌重型状态机与自动反应。
2. **对抗层级意图偏离**：通过**委派前一句意图对齐**、**委派传 Why + 反例**与**过程轻透明可随时打断**压住偏离，而非增加重型验收沙盒。
3. **可用先于扩张、约束优于自觉**：先修平日常硬伤与边界违例；能机检的工程规则（架构边界、工具契约、COMPAT 到期、文档预算）一律收进 `npm run check`，不靠记忆与自觉维持。

---

## 已完成里程碑（M1 – M7）

| 里程碑 | 阶段目标 | 标志性产出 |
|---|---|---|
| **M1 · 可用性基线** | 消除日常阻塞硬伤，建立防 UI 漂移护栏 | 统一组件原语与 4px 网格、乐观更新防闪烁、静态 UI 守卫、`UiShowcase`、[术语表](GLOSSARY.md) |
| **M2 · 核心闭环与架构收敛** | 落地极简插件底座与单大脑运行闭环 | 单出口路由与 `AgentBridge`、`HEAD` 懒换窗与 `no_reply()`、`plugins/matter`（原 goal）与 `plugins/memory`（CQRS）、4 动作 `worker_*`、双轨富交互卡片 |
| **M3 · 日常协作与个性化** | 升级对象级对话协作与克制主动陪伴 | 后台活动四参数统一抽象、[`whale://` 资源定位协议](3-architecture/whale-uri.md)、`@` 对象引用与 `/` 只读命令、`heartbeat` 主动心跳 |
| **M4 · 看得见她在做什么** | 后台透明化与后端插件化扩展边界 | L1「后台」（以 Agent 为单位投影）、可扩展 `worker-*` preset、`plugins/vault` 本地笔记库挂载、一级导航拆分为 `文件 / 笔记 / 记忆` |
| **M5 · 她在自己成长** | 落地「交付快环 + 进化慢环」 | L1「动态」（`plugins/feed` 异步时间线）、主对话草稿审批制持续学习（`plugins/learning`）、2 阶异步深度推断与自身记忆物理隔离（`plugins/dream` / `self/`） |
| **M6 · 3D 桌宠、品牌化与体验/AX 基线** | 品牌升级为 **Bloo（蓝莓鲸）**，完成视觉、通知、Prompt 与工程防腐全端收口 | 3D VRM 桌宠单一 Body Surface 协议；[System Manifest](3-architecture/system-manifest.md) 自述底座与 [Channel/MCP](3-architecture/extensions.md) 扩展底座；四层通知与静默体系；全局 UI 原语收口（`<Sheet>`、Apple HIG 4 级字阶、语义化按钮与图标、骨架/模糊加载）；Prompt 两层五文件物理切割（只读 `SAFETY/RUNTIME` + 可编辑 `IDENTITY/VALUES/SOUL`）、机器面纯结构化事实与单一内置 `worker-general`；全套架构/UI/AX 机检守卫与集成/E2E 测试 |
| **M7 · 日常高频体验闭环** | 围绕单机高频自用补齐个人身份、随时呼出、富媒体动态与 Prompt 实测调优 | M7 进程内 Eval 翻新与 `m7-baseline.json`（91.7%）+ 全第一人称视角；`plugins/user-profile` 个人称呼/头像设置；`⌘K` 全 App 快捷面板与 macOS 全局 `⌥Space` 液态玻璃浮窗（原位回复/后台通知兜底、`Tab` 快捷记事项、粘贴/拖拽/选文件附件）；富媒体动态（媒体归档九宫格、Lightbox、RichCard 原地更新、顶部内联发布与异步增量注入） |

> **发布前资产清零（已清零）**：10 张同源 3D 蓝莓鲸内置贴纸包（`host/gateway/assets/stickers/`）与 `feishu-setup` 公网静态托管 3D 预设头像 URL 均已就绪。

---

## Milestone 8：多模型、分发与自扩展闭环（下一阶段）

**目标**：打通多模型路由、自动发版更新、本地轨迹反思与受控扩展，达到可长期演进、可稳定交付他人使用的工程水准。

1. **多模型 / 多 Provider 配置与 Preset 独立选模（已落地）**：已支持多 Provider / 多模型维护，以及主助手（HEAD）、内置/外部 Worker 与各后台例行 Agent（记忆整理、持续学习、做梦反思与自定义例行）独立选模（默认跟随主助手）。
2. **应用内更新与自动发版闭环（已落地）**：已接入 Tauri `tauri-plugin-updater` + GitHub Releases 签名清单（`latest.json` + `.app.tar.gz`），`build-app.sh` 自动产出签名包，「设置 → 通用 → 关于」支持静默检查与一键重启更新（待统一发版实走线上更新）。
3. **轨迹感知反馈地基与本地反思闭环（已落地，[feedback.md](3-architecture/feedback.md)）**：`plugins/feedback` 三级诊断、纯函数硬脱敏、预览弹窗、默认 GitHub Issue 跳转，以及按需触发的本地反思闭环（`feedback_inspect` / `feedback_propose` + `feedback-reflect` 技能，经确认卡落盘脱敏草案与 Eval 种子）均已就绪。
4. **内容级自扩展闭环与权限收敛（已落地）**：Skill / MCP / 外部 Worker 审批卡、自定义例行与 `channels / mcps / workers / routines` 标准 schema 按需自述均已闭环；桌面启动默认权限已从 `danger-full-access` 收敛为 `workspace-write` + 越界审批卡（保留 `WHALE_PERMISSION_MODE` 覆写）。
5. **跨网手机中继与原生移动壳（Android 优先，已打通 MVP）**：已落地 `GatewayTransport`、零依赖 X25519/AES-GCM 中继（含主机休眠 7 天密文收件箱）、移动 4 Tab 壳、原生 Android WebView 壳（安全区、分享/划词、保活通知桥）、内置相机扫码配对与 64 位 SHA-256 公钥指纹核对（见 [mobile-client.md](3-architecture/mobile-client.md)）。

---

## 远期槽位（体验打磨 / 多端 / 生态 / 元能力）

> 以下方向已预留清晰扩展槽位，按真实使用痛点触发，**不提前开工、不预埋重型代码**。

- **体验细节与事项深化**：Dock 图标点击微动效（4–6 帧 PNG wink / 呆毛轻晃）；每个 `Matter` 的默认工作目录与执行器实时轨迹/中间产物视图；外部通道完整表情回应、引用回复与卡片降级；基于 `System Manifest` 的白名单受控改设置。
- **「今天」聚合视图与云端 Connector**：薄复用 MCP / 标准插件接入 Google Calendar / Gmail / GitHub 等，配合可定制的一级导航。
- **外部执行器与后台活动演进**：外部编码工具驱动（Codex / Claude Code 等）登记接口、**派生 Worker 时透传 Bloo 自身的 Skills 与已批准 MCP**、`HEAD` 之外的有名固定会话指针、例行活动间接力与声明式加载。
- **Computer Use（CUA）支持**：桌面级视觉观测与 GUI 操控能力，作为无 API / 无 CLI 应用的最后兜底（沿用确认卡与可随时接管打断边界）。
- **元学习与受控代码级自演化**：在 `ctx.routines` 挂载元认知作业，消费运行台账与成败记录提出 Prompt / Skill 改进提案；仅在用户显式授权时委派执行器在隔离分支改代码并交用户审查。
- **移动端本地手脚节点（Device Node）**：在现有 E2EE WSS 隧道之上，按需在 Android 原生壳暴露受控系统感知与无障碍操控接口，作为外设节点接入唯一 `HEAD`（无需在手机端复制第二套大脑运行时）。

---

> **持续护栏**：不做自研重型多 Worker 编排平台、双向笔记同步引擎、容器化验收沙盒或第三方前端界面代码插件系统（重型工程任务优先薄委派给外部现成 Harness）；界面文案保持轻量双语对照字典与对齐测试，不引入重型 i18n 框架。
