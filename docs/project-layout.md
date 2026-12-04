# 工程职责地图

这是一份现有结构说明，不是目录重组计划；不搬业务代码、不改包入口或安装渠道。
产品定位见[产品基准](product-baseline.md)，文档角色见[文档导航](README.md)。本地图不证明任务闭环或目标架构已实现；桌面是呈现层，不能根据现有文件布局反推产品仅是宠物或聊天助手。
工程约束见 `../AGENTS.md`，本机路径与部署参数见 `../AGENTS.local.md`；产品说明见 `../README.md`。

## 顶层结构（两个域）

| 位置 | 域 | 职责 |
|---|---|---|
| `host/` | 宿主插件包 | 装进 dsh profile 的 npm 包：`index.mjs` 宿主入口、`agent.mjs` Agent 入口、`life.mjs` 生命周期、`plugins/` 子能力、`protocol/` 信封、`gateway/` 独立进程、`lib/` 宿主模块、`personas/` `workspace/` `skills/` `locale/` 出厂内容、`cordis.patch.yml` 装配清单 |
| `app/` | Tauri 产品壳 | `src/` React 前端 + `src-tauri/` Rust 编排壳；构建出「鲸鱼娘.app」，不打进 npm 包 |
| `desktop/` | 桌宠档案 | PyObjC 版已退役；`pet/rig/` 分层资产 + `pet/archive/` 代码与素材 |
| `docs/` | 工程文档 | 本文件、产品基准、架构对照等 |
| `tests/` `evals/` `scripts/` | 质量与运维 | 测试、评测、发布/部署/迁移脚本 |

## 入口与职责（host/ 内）

| 位置 | 职责 | 边界 |
|---|---|---|
| `host/package.json` | 包入口、exports、分发白名单与 dsh 能力声明 | 是打包契约，不是部署状态表 |
| `host/index.mjs` | Cordis 宿主入口，启动生命周期并在 Agent 作用域注册工具 | 同包也被 preset 引用，不把每次挂载都当一次新的生命周期 |
| `host/life.mjs` | 生命周期、定时检查、工作区与记忆、对话及桌面接口 | 运行时数据写内容家，不写回源码模板；计时器保持单例 |
| `host/cordis.patch.yml` | 组合宿主行与鲸鱼娘 preset，声明工具、人设及自引用 | preset 决定 Agent 看见什么；不在宿主全局泄漏人格 |
| `host/lib/` | Web 客户端与宿主辅助模块 | 不是另一个应用家，不存 profile 或用户数据 |
| `host/personas/` | 出厂角色、语言、动作、种子与 pack 选择素材 | 是可分发内容，不是用户的实时记忆 |
| `host/workspace/` | 随包分发的工作区操作规则模板 | 仓库规则与这里的 Agent 运行规则不是同一层；真实工作区在内容家 |
| `host/skills/` | 随产品提供的技能材料 | 不等于宿主插件实现 |
| `host/locale/` | 包元数据的语言文案 | 与客户端 UI 行为分开 |
| `host/gateway/` | 独立 gateway 进程 | 由宿主或 Tauri 编排拉起，不是 web 后台 |
| `host/protocol/` | 信封、schema、channel 契约 | gateway/host/app 三方共享 |
| `host/plugins/` | 宿主子能力包 | `plugins/*/index.mjs` 宿主入口，`plugins/*/agent.mjs` Agent 入口 |

## app/ 与桌面

- `app/src/`：React 产品前端（IM 主态 + 工作模式）；`app/src-tauri/`：Rust 进程编排。
- `app/lib/` 不存在——前端直接复用 `host/protocol/`（经 `src/lib/gateway.ts` 桥接）。
- `pet/`：桌宠的一切——`assets/`（运行时素材唯一可信源，经 `scripts/sync-pet-assets.mjs`
  单向同步进 `app/public/pet-assets/`）、`rig/`（分层生成物档案）、`archive/`（已退役的
  PyObjC 版代码与素材）。产品桌宠前台是 `app/` 的 Tauri `pet` 窗口（WebGL 身体），
  渲染数据在 `app/src/components/pet/rig-data.ts`，状态与 cue 到表现的映射在同目录
  `performance.ts`。详见 pet/README.md。
- `host/lib/client.js`：DSH 的 `dsh.client` web half（插件语境的「客户端」），与 `app/` 是两个不同的客户端概念，别混。

## 操作入口与副作用

| 入口 | 做什么 | 执行前的限制 |
|---|---|---|
| `verify.sh` | 语法、渲染、真窗口交互、动作与内容校验 | 默认读取真实内容家；窗口子项隔离不等于整套隔离，需逐项核对数据入口 |
| `scripts/release.sh` | 默认先验证，然后改版本并打包到 `dist/` | 不是只读检查；迁移阶段禁止直接执行 |
| `scripts/deploy.sh` | 将包安装进应用 profile，并重启宿主、探测接口 | 会读连接凭据并触及真实服务；迁移阶段禁止直接执行 |
| `scripts/build-app.sh` | 打「鲸鱼娘.app」：release.sh 产包 → 嵌进 Tauri resources → vite build + tauri build | 产物在 `app/src-tauri/target/release/bundle/`；不签名时分发要过 Gatekeeper |
| `scripts/move-home.mjs` | 迁移内容家、会话及工作区路径关联 | 属于数据迁移，不由代码检出搬迁隐式触发 |
| `scripts/bind-im.mjs` | 修改渠道的工作区、preset 与会话绑定 | 会写应用状态，不作为普通文档或代码验证步骤 |

迁移阶段只允许经授权的隔离数据测试，不启动真实服务；
本次仅整理文档，不运行以上入口、不执行 SDK link 配方、不修改版本或数据。
