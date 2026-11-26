# 鲸鱼娘 · 文档导航

> 本体系严格分离四类内容：
> 1. **功能与行为需求（`1-requirements/`）**：零技术、零视觉细节，描述产品应有的用户可见行为与边界；
> 2. **界面与交互设计（`2-design/`）**：视觉语言、配色、卡片/抽屉/桌宠交互形态与提示三出口；
> 3. **技术架构（`3-architecture/`）**：纯技术结构、数据账本、协议机制与桌面壳运行时架构（共 4 篇，粒度对齐、互不重叠）；
> 4. **运维与验证手册（`4-operations/`）**：运行时地图、评测与压测操作手册。
> 历史档案完整备份在 [docs.bak/](../docs.bak/)。

## 0. 入口与工程约束

| 文档 | 定位 |
|---|---|
| [项目 README](../README.md) | 产品入口、安装与使用说明 |
| [产品基准](product-baseline.md) | 唯一产品定位：常驻个人助手、唯一主助手与权限底线 |
| [项目路线图](ROADMAP.md) | 阶段目标、真实核心场景与明确暂不做边界（防发散护栏） |
| [统一术语表](GLOSSARY.md) | 产品、文档与新代码的核心术语口径与废弃旧词对照 |
| [工程职责地图](project-layout.md) | 仓库目录职责与边界 |
| [仓库规则](../AGENTS.md) · [文档纪律](AGENTS.md) | 工程约束与四层文档隔离纪律 |

## 1. 功能与行为需求（`1-requirements/` · 零技术、零视觉细节）

| 文档 | 覆盖范围 |
|---|---|
| [对话与外部通道行为](1-requirements/conversations-and-channels.md) | 连续对话、双向引用、桌宠轻陪伴、外部渠道行为与默认单出口 |
| [任务推进与委派闭环](1-requirements/tasks-and-delegation.md) | 交办并行、中途改要求、阻塞追问、交付核验与完成归档 |
| [记忆、偏好与自我成长](1-requirements/memory-and-growth.md) | 三类信息、语气偏好 vs 办事流程边界、升级保留与一键撤回 |
| [自动化、权限与安全](1-requirements/automation-and-safety.md) | 定时/事件触发、安静时段、敏感操作确认与本地脱敏 |
| [界面组织与交互准则](1-requirements/interface-and-experience.md) | 主窗口与工作抽屉、设置三栏严格归属、用户提示三出口 |

## 2. 界面与交互设计（`2-design/` · 纯视觉与交互规范）

| 文档 | 覆盖范围 |
|---|---|
| [Porcelain Glass 与主界面规范](2-design/design-language.md) | 视觉令牌与正交配色、对话流与 3 类交互卡片、完成视图、macOS HIG 与提示三出口 |
| [UI 组件与交互设计系统](2-design/ui-design-system.md) | 六类标准基础组件、4px 间距标尺、按钮极简文案、可折叠分区面板与两级状态表达 |
| [桌宠具身交互规范](2-design/pet-interaction.md) | 桌宠定位、双层动作表达、透明穿透热区与右键快捷交互 |

## 3. 技术架构（`3-architecture/` · 6 篇正交技术架构）

| 文档 | 覆盖范围 |
|---|---|
| [HyperAgent 技术架构](3-architecture/hyperagent-architecture.md) | Gateway、Path A/B 双路由、PersistentAgent、Cordis 装配、通道知识化与双向引用 |
| [上下文协议与通道路由](3-architecture/context-and-channels.md) | Jarvis 单一主大脑、双层上下文注入、单出口路由真值表、SSE 过滤与端到端时序 |
| [工具底座与能力边界规格](3-architecture/tools-spec.md) | `dsh` 原生复用三层边界、3 组独有工具与唯一 `worker` 统一抽象精确规格、旧工具废弃清单 |
| [Worker 调度与交付门禁](3-architecture/worker-architecture.md) | 多驱动抽象、作用域隔离、双游标与 `queue` 唤醒、交付前轻量评审 |
| [记忆、人格与自动化机制](3-architecture/memory-and-automation.md) | `.facts.json` 账本、双层工作区与 `pack.lock.json` 合并、受控笔记、版本化 `Skill` 与触发器调度 |
| [Client 与 Pet 桌面运行时](3-architecture/client-and-pet-runtime.md) | 前端分层与唯一数据入口、Tauri 进程托管与生命周期、`BodySurface` 协议与 SSR 验证 |

## 4. 运维与验证手册（`4-operations/`）

| 文档 | 覆盖范围 |
|---|---|
| [运行时地图](4-operations/runtime-map.md) | `.app` 数据根、boot 顺序、进程形态、凭据生命周期与排障索引 |
| [主助手回放评测](4-operations/evals.md) | 隔离实例回放评测操作手册 |
| [Real DSH 长程压测](4-operations/soak.md) | 长程压测运行条件、参数与判定手册 |
