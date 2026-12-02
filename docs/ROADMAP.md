# 鲸鱼娘 · 项目路线图（Roadmap）

> 本文件只定义阶段目标、核心验收场景与明确边界（防发散护栏），不记录逐日进度。
> 术语口径见 [术语表](GLOSSARY.md)；产品定位见 [产品基准](product-baseline.md)。

## 指导原则

1. **薄底座 + 强自由度（Bitter Lesson）**：系统底座只提供干净的原子能力（Trigger、Memory/Notes、Delegation、Surface）；整理策略、主动关联、委派决策交由提示词与强模型判断，不在代码里堆砌重型状态机与防御性编排。
2. **对抗层级意图偏离**：层级结构天然会放大“意图偏离”（非指令偏离）。优先通过**委派前一句意图对齐**、**委派传 Why + 反例**与**过程轻透明可随时打断**压住偏离，而非增加重型验收沙盒。
3. **可用先于扩张**：先修平阻塞日常使用的硬伤与 UI 错位，再进入真实场景打磨。

---

## Milestone 1：可用性基线（已完成）

**目标**：消除阻塞日常打开与使用的硬伤，建立防 UI 漂移的硬护栏。

- **硬伤修复**
  - 聊天历史加载完整呈现用户与主助手的双向消息。
  - Pet 与 Workspace 共用统一的主助手表达与上下文，不出现独立割裂话术。
  - 切换任意开关零卡片抖动与闪烁（乐观更新 + 失败回滚协议）。
- **界面规范与防复发护栏**
  - 落地统一组件原语（按钮、输入、开关、选择菜单、分段控件、可折叠分区面板）与 4px 间距标尺，见 [UI 组件与交互设计系统](2-design/ui-design-system.md)。
  - 修复颜色模式按钮遮挡、左上角标题栏与 macOS 交通灯协调性（含两级状态表达）、飞书及设置页统一可折叠分区面板、Memory 控制区统一与全局间距。
  - 建立静态 UI 守卫检查（Lint）与开发态 UI Showcase 页面，防止后续改动再次引入低级 UI 问题。
- **术语收敛**：建立并执行 [术语表](GLOSSARY.md)。

---

## Milestone 2：核心场景闭环与架构收敛（当前阶段）

**目标**：落地定稿的极简架构与独立插件底座，围绕核心个人场景跑通端到端体验并进入长期自用打磨。

- **核心场景 A · 归属目标与定时唤醒（`Goal` + `schedule_*` → `HEAD`）**
  - 定时与事件触发统一唤醒主大脑当前 `HEAD`，由她结合个人记忆自主决定直接处理、委派 `Worker` 或静默收口。
- **核心场景 B · 随手“记一下”与长期记忆闭环（`plugins/memory`）**
  - 用户随口交代或转发信息，由独立无身份的 `memory:consolidate` 整理进无推测的 `notes/<DATE>.md` 与 `< 300` 行 `MEMORY.md`（Hot Cache + Index），`HyperAgent` 零写负担、0 跳/1 跳直达。
- **核心能力落地（按演进顺序）**
  1. **状态提示收口**：让主窗口状态严格且仅绑定真实活跃态（主助手推理或 `status === 'running'` 的 `Worker`），消除历史误报。
  2. **极简单出口路由与 SSE 过滤**：统一通道命名（`desktop` / `pet` / `feishu`），落地单出口真值表与 SSE 按目标过滤，彻底根治 `desktop` / `pet` 复读；代码层通过 `AgentBridge` 解耦 `Gateway`。
  3. **`HEAD` 指针换窗、Rotate Handoff 与精炼历史**：落地 `ctx.head` 服务（`HEAD -> current_session_id`、`head/rotated` 与交接摘要）、统一只读 `history_read`、纯粹 `user` 消息与 `no_reply()` 静默原语，详见 [HyperAgent 内部运行时架构](3-architecture/hyperagent-runtime.md) 与 [Gateway 与通道架构](3-architecture/gateway-and-channels.md)。
  4. **独立插件底座收敛**：落地 `plugins/goal`（`goal_*` + 归属 `schedule_*` 换窗重绑）、`plugins/memory`（CQRS 读写分离）+ `ctx.routines` 后台单心流底座、统一 4 动作 `worker_*`（`worker/completed` 事件解耦）、`ctx.approval` 审批透传，废弃旧碎片工具，详见 [工具底座与能力边界规格](3-architecture/tools-spec.md)。
  5. **三栏主界面与产品化收口**：落地「从左到右三栏树」与页面内部层级语法（`对话 / 目标 / 设置` + L3 助手档案与记忆）；精炼人格提示词并内化行为铁律；补齐应用图标（Dock）与 macOS 菜单栏单色托盘图标。

---

## Milestone 3+ / 远期演进方向（架构已预留槽位，M2 完成前不立项）

以下方向具有明确长期价值，当前架构已预留干净的插件/接口槽位，但在 M2 稳定自用前**不提前开工、不预埋重型代码**：

- **「今天」简报视图（L1 独立首页）**：汇总常驻助手在你离开期间完成了什么、有哪些待确认/待验收事项在等你、以及接下来要运行的例行日程与进行中目标；作为 L1 独立入口，待当前核心自用阶段跑稳后再立项。
- **动态（Agent 朋友圈 · 异步低打扰拉取通道）**：作为主对话与 `no_reply()` 之间的中间态通道，承接 Agent 完成后台工作后的轻感想、空闲巡检发现与做梦反思点子；用户按需浏览、感兴趣时一键带入主对话深聊（天然落在 L1 左侧导航，多 Bot 时汇成统一动态流）。
- **系统性富交互卡片（统一 `CardRecord` 双轨体系）**：架构已定稿于 [富交互卡片系统架构](3-architecture/rich-cards.md)，按 Phase 1（底座 + 原生结构化卡 + `artifact_deliver` 独立卡片化）→ Phase 2（沙箱 HTML Widget）→ Phase 3（飞书原生交互卡对齐）分期落地。

- **持续学习（经验与技能沉淀）**：在 `ctx.routines` 挂载独立学习作业，从已结案 `Goal` 与 `notes/` 中提炼高频流程为 `SKILL.md` 草稿（复用 `dsh-skill-filesystem` 与回滚机制）。
- **做梦反思（Dreaming · 有推测的跨事实判断）**：与无推测的 `memory:consolidate` 物理隔离；夜间或深度闲置时跨 `notes/`、`topics/`、`Goal` 做有推测的联想与判断，写入独立反思区或轻声向 `HEAD` 提议，绝不污染无推测事实底座。
- **元思维与元学习（系统级自我反思与改进）**：在 `ctx.routines` 挂载元认知作业，消费运行台账、`Worker` 成败记录与 `Goal` 卡点，提出 Prompt、Skill 或策略改进提案（经草稿与确认闭环生效）。
- **主动性（Proactivity / 心跳巡检与克制推送）**：基于 `ctx.routines` 定时心跳 + 安静时段/冷却时间约束，周期性全局巡检活跃 `Goal`、`MEMORY.md` 与外部关注源；无实质变化时调用 `no_reply()` 零打扰收口，仅在有高价值变化或合适时机经 `Gateway` 单出口主动轻声推送。
- **独立设备（HyperAgent 专属计算机）**：`<DSH_HOME>` 主大脑与插件部署在独立设备，日常电脑的 `desktop` / `pet` 通过解耦的 `AgentBridge` / `Gateway` 远程直连同一个 `HEAD`。
- **手机端**：作为 `Gateway` 的标准 `ChannelAdapter`（`mobile`）平等接入同一个 `HEAD`，共享单出口路由与 `ctx.approval` 审批透传。

> **持续护栏**：不做自研重型多 Worker 编排平台或容器化验收沙盒（重型工程任务优先薄委派给外部现成 Harness）；M2 阶段暂不做多语言完整国际化。
