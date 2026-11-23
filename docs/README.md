# 文档导航

## 先读什么

1. [项目 README](../README.md)：产品入口与使用说明；能力描述需结合源码和验收证据。
2. [产品基准](product-baseline.md)：唯一的产品定位来源；连续主助手、内部委派、事实与记忆、工作闭环及权限边界。
3. [工程职责地图](project-layout.md)：现有入口、源码职责与操作副作用，不是目标能力验收表。
4. [仓库规则](../AGENTS.md)：修改与验证约束；本机部署事实另见仓库本机覆盖。

## 文档角色

按状态分组。**现行契约与操作手册描述现状；目标设计（蓝图）不随实现进度同步，
现状以代码 + `AGENTS.md` + 契约文档为准，蓝图只回答「当时想做成什么样」。**

### 现行契约与事实

| 文档 | 角色 | 阅读边界 |
|---|---|---|
| [文档契约规范](AGENTS.md) | 写 docs/ 的纪律：分层、事实归属、写作规则 | 约束不写愿景；与根 AGENTS.md 的工程规则分工 |
| [产品基准](product-baseline.md) | 产品方向 | 目标不是实现声明；不冻结具体接口或数据结构 |
| [工程职责地图](project-layout.md) | 现有结构与职责 | 描述现状不证明任务闭环；目录不等于能力验收表 |
| [运行时地图](runtime-map.md) | .app 数据根、boot 顺序、进程形态、凭据生命周期、排障索引 | 排障索引不是目标设计；lib.rs 是唯一真相 |
| [用法原语](usage-primitives.md) | 实现契约与验证入口 | 笔记库、用法文件、触发器调度、文件断言四个原语，用法记录与内置的夜间清理、找值得自动化的事 |
| [记忆账本](memory-ledger.md) | `.facts.json` 统一账本契约 | 实现文档；字段与写入路径随代码更新 |
| [Worker 闭环契约](worker-contract.md) | Worker 交办、交付前检查、游标与通知机制的不变量 | 契约写机制不写实现快照；验收记录见 history/ |
| [host 包契约](../host/AGENTS.md) | 挂载契约、内部目录边界、依赖解析、打包面单 | 现行约束；`npm pack` 不进包（files 白名单外） |
| [app UI 约束](../app/AGENTS.md) | surface 模型、tokens 唯一来源、组件分层、前端验收口径 | 现行约束，随代码更新；写约束不写愿景 |

### 操作手册

| 文档 | 角色 | 阅读边界 |
|---|---|---|
| [主助手回放评测](evals.md) | 评测站运行方法 | 用真实 `cordis.patch.yml` 的 whale preset；需真实 DeepSeek key，隔离实例 |
| [Real DSH soak](soak.md) | 长程压测方法 | Linux + 付费真实模型调用；环境变量 `WGB_DELIVERY_*_IMAGE` 启用 Docker 复跑 |

### 目标设计（蓝图）

| 文档 | 角色 | 阅读边界 |
|---|---|---|
| [HyperAgent 架构设计](hyperagent-architecture.md) | 目标架构提案 | 定义 Gateway 独立进程与基于 Cordis 的 HyperAgent / 多 Worker 插件契约；属演进蓝图，不代表已实现或已验收 |
| [主 Client 设计与重构规划](client-design.md) | 目标设计与规范 | 定义主 Client（IM 主态 + 工作模式）的功能边界、Design Language、UX/微动效、线框原型与技术选型；属演进蓝图，不代表已实现或已验收 |
| [Pet 具身表面设计](pet-embodiment.md) | 目标设计与契约 | 定义桌宠作为 `BodySurface` 接入 `gateway/` 的双层动作模型（自主基准态 + 有意 `body_cue`）及与主 Client 的联动边界 |
| [架构对照表](architecture-comparison.md) | 与外部架构（HyperAgent / openJiuwen AgentOS）的分层对照 | 只描述差异，不构成目标、非目标或排期；判定随实现变化 |

### 档案

| 文档 | 角色 | 阅读边界 |
|---|---|---|
| [桌面体验方案](history/PRODUCT.md) | 局部交互设计 | 桌面是前台，不是整个系统；不做列表页不等于不做工作状态 |
| [第二版产品方案](history/PRODUCT-v2.md) | 历史方案 | 保留任务视图探索，不沿用数量限制作为不变量 |
| [v0.4 架构](history/DESIGN.md) | 历史方案 | 保留设计背景，不定义当前非目标或实现状态 |
| [v0.3 设计](history/DESIGN-v0.3.md) | 历史方案 | 不以旧执行边界排除内部 Worker 与任务闭环 |
| [记忆草案](history/DESIGN-MEMORY.md) | 历史方案 | 记忆不是唯一状态层，不能代替工作状态与历史证据 |
| [桌面形态](history/DESIGN-UI.md) | 局部交互设计 | 物件数量是呈现限制，不是执行并发限制 |
| [通道设计](history/DESIGN-CHANNELS.md) | 局部投递设计 | 不代表多渠道已交付，不扩大信息可见范围 |
| [内容布局](history/DESIGN-FILES.md) | 局部内容设计 | 不等于完整任务数据模型，不授予自修改权限 |
| [样式标准](history/STYLE.md) | 局部视觉约束 | 不承担产品定位或调度职责 |
| [Worker 验收记录](history/worker-loop-acceptance.md) | 2026-11 隔离验收测试覆盖与版本兼容记录 | 时点快照，不随实现进度同步；契约见 `worker-contract.md` |
| [桌面档案](../desktop/pet/README.md) | PyObjC 版档案索引与机制说明 | 已退役；产品桌宠在 `app/`，不作为运行结论 |
| [变更记录](../CHANGELOG.md) | 历史记录 | 不重写历史，不从某次发布说明推定当前兼容性 |

## 冲突时如何判断

- 产品定位以产品基准为准；局部和历史方案不反向收缩产品。
- 权限、数据边界和操作安全以仓库规则为准；产品愿景不授予执行权限。
- 当前行为以源码和对应验收证据为准；“有设计”“有工具入口”“曾经通过”不能替代完整链路验收。
- 新设计应说明是目标、提案还是实现证据；不再新增一个缺少适用范围的“最新版产品全貌”。

本文是阅读索引，不引入新的开发状态机、发布流程或实现排期。
