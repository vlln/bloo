# 工程职责地图

这是一份现有结构说明，不是目录重组计划；不搬业务代码、不改包入口或安装渠道。
产品定位见[产品基准](product-baseline.md)，文档角色见[文档导航](README.md)。本地图不证明任务闭环或目标架构已实现；桌面是呈现层，不能根据现有文件布局反推产品仅是宠物或聊天助手。
工程约束见 `../AGENTS.md`，本机路径与部署参数见 `../AGENTS.local.md`；产品说明见 `../README.md`。

## 入口与职责

| 位置 | 职责 | 边界 |
|---|---|---|
| `package.json` | 包入口、exports、分发白名单与 dsh 能力声明 | 是打包契约，不是部署状态表 |
| `index.mjs` | Cordis 宿主入口，启动生命周期并在 Agent 作用域注册工具 | 同包也被 preset 引用，不把每次挂载都当一次新的生命周期 |
| `life.mjs` | 生命周期、定时检查、工作区与记忆、对话及桌面接口 | 运行时数据写内容家，不写回源码模板；计时器保持单例 |
| `cordis.patch.yml` | 组合宿主行与鲸鱼娘 preset，声明工具、人设及自引用 | preset 决定 Agent 看见什么；不在宿主全局泄漏人格 |
| `lib/` | Web 客户端与宿主辅助模块 | 不是另一个应用家，不存 profile 或用户数据 |
| `desktop/` | 桌面前台 | 与宿主生命周期分开，详见下节 |
| `personas/` | 出厂角色、语言、动作、种子与 pack 选择素材 | 是可分发内容，不是用户的实时记忆 |
| `workspace/` | 随包分发的工作区操作规则模板 | 仓库规则与这里的 Agent 运行规则不是同一层；真实工作区在内容家 |
| `scripts/` | 发布、部署、数据迁移与渠道绑定操作入口 | 存在脚本不等于授权执行，先确认写入面与数据隔离 |
| `skills/` | 随产品提供的技能材料 | 不等于宿主插件实现 |
| `locale/` | 包元数据的语言文案 | 与客户端 UI 行为分开 |
| `reference/` | 外部克隆的只读参考 | 已忽略，不入包、不在此开发；复用须另行确认来源与许可 |
| `dist/` | 打包生成的 tarball 等构建物 | 已忽略，可重建；不是业务源码或回滚备份 |
| `docs/` | 工程说明 | 不承载本机路径表或凭据 |

## 客户端与桌面

- `lib/client.js`：Web client 入口，处理桌宠带来的房间导航意图与客户端交互。
- `lib/memory-page.mjs`：宿主提供的记忆页面；`lib/remote.mjs`：其他宿主的连接与配对辅助；
  `lib/pack.mjs`：出厂内容与内容家的合并，保留用户已修改的人格文件。
  因此 `lib/` 并非全是浏览器代码，不能仅凭目录名改构建归属。
- `desktop/pet/`：旧 PyObjC 桌宠，**已退役**为分层素材与动作档案，不再分发；产品桌宠前台是
  `client/` 的 Tauri `pet` 窗口（WebGL 身体）。
- `client/`：产品客户端 = Vite/React 前端 + `src-tauri` 原生壳。Rust 侧负责进程编排：
  首启建独立 `DSH_HOME`、装内嵌插件 tarball、spawn `dsh --profile whale-day` 宿主与
  `gateway/` 进程，管理 work key 注入与托盘生命周期。构建出「鲸鱼娘.app」。
- `personas/` 提供出厂素材，`workspace/` 提供运行规则模板；用户身份、记忆与会话留在内容家。
  搬仓库不复制、覆盖或重建这些运行数据。

## 操作入口与副作用

| 入口 | 做什么 | 执行前的限制 |
|---|---|---|
| `verify.sh` | 语法、渲染、真窗口交互、动作与内容校验 | 默认读取真实内容家；窗口子项隔离不等于整套隔离，需逐项核对数据入口 |
| `scripts/release.sh` | 默认先验证，然后改版本并打包到 `dist/` | 不是只读检查；迁移阶段禁止直接执行 |
| `scripts/deploy.sh` | 将包安装进应用 profile，并重启宿主、探测接口 | 会读连接凭据并触及真实服务；迁移阶段禁止直接执行 |
| `scripts/build-app.sh` | 打「鲸鱼娘.app」：release.sh 产包 → 嵌进 Tauri resources → vite build + tauri build | 产物在 `client/src-tauri/target/release/bundle/`；不签名时分发要过 Gatekeeper |
| `scripts/move-home.mjs` | 迁移内容家、会话及工作区路径关联 | 属于数据迁移，不由代码检出搬迁隐式触发 |
| `scripts/bind-im.mjs` | 修改渠道的工作区、preset 与会话绑定 | 会写应用状态，不作为普通文档或代码验证步骤 |

迁移阶段只允许经授权的隔离数据测试，不启动真实服务；
本次仅整理文档，不运行以上入口、不执行 SDK link 配方、不修改版本或数据。
