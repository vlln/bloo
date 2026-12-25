# 工程职责地图

仓库里每个目录放什么、改什么去哪里、哪些入口有副作用。只描述结构，不证明某个功能已闭环；
产品定位见[产品基准](product-baseline.md)，文档分工见[文档导航](README.md)，工程约束见 `../AGENTS.md`，
本机路径与部署参数见不提交的 `../AGENTS.local.md`。

## 顶层

| 位置 | 是什么 | 产出 |
|---|---|---|
| `host/` | 宿主插件包 `whale-girl-bot`：装进 dsh `whale-day` profile 的 npm 包，含主助手的全部后端能力与独立 gateway 进程 | `npm pack ./host` → `dist/whale-girl-bot.tgz` |
| `app/` | Tauri 产品壳：React 前端 + Rust 进程编排，内嵌插件包与 gateway | 「鲸鱼娘.app」（`app/src-tauri/target/release/bundle/macos/`） |
| `relay/` | 零知识 E2EE 中继服务：转发密文帧并持有 7 天离线密文收件箱（兼容 Node 20/22/24，零第三方依赖） | systemd 服务 `bloo-relay` |
| `android/` | 原生 Android WebView 薄壳（支持分享/划词/深链/系统返回/可选前台保活，零 Gradle/NDK） | `dist/bloo-android.apk` |
| `pet/` | 桌宠 `BodySurface` 协议（`docs/protocol.md`）与退役的 PyObjC 档案（`archive/`） | 协议由 `app/` 与 `host/` 共同遵循 |
| `docs/` | 产品、需求、设计、架构、运维五类文档 | — |
| `tests/` | 单元、真宿主集成、真全栈 E2E、记忆金标四层测试 | — |
| `evals/` | 主助手回放评测的用例与评分细则 | `evals/results/` 存评测结果 |
| `scripts/` | 构建、安装、同步、评测、压测与数据迁移脚本 | 见下文「操作入口」 |
| `CHANGELOG.md` | 每个版本的用户可见变化 | — |
| `reference/` | 外部只读参考（gitignore），不是源码 | — |
| `dist/` | 构建产物（gitignore） | — |

## host/：宿主插件包

| 位置 | 职责 | 边界 |
|---|---|---|
| `package.json` | 包入口、exports、`files` 分发白名单与 dsh 能力声明 | 是打包契约，不是部署状态表 |
| `cordis.patch.yml` | 装配宿主行与鲸鱼娘 preset，声明工具、人设与自引用 | preset 决定 Agent 看见什么；不在宿主全局泄漏人格 |
| `index.mjs` | Cordis 宿主入口：启动生命周期，在 Agent 作用域注册工具 | 同包也被 preset 引用，不把每次挂载都当一次新的生命周期 |
| `life.mjs` | 进程级生命周期：`HEAD`、例行活动、心跳、出站、桌面接口的装配点 | 计时器与 store 保持单例；运行时数据写内容家，不写回源码 |
| `plugins/` | 子能力，每个一目录：`index.mjs` 宿主入口（自管 Store + `ctx.whaleHttp` 路由），`agent.mjs` Agent 工具 | 插件之间不互相 import，经注入的服务协作 |
| `lib/` | 宿主辅助模块：工作面 HTTP（`work-http`）、对话历史投影（`talk-history`，从 `HEAD` 会话链纯函数投影）、回合事实日志（`turn-facts`）、会话文本读取（`session-text`）、心跳、产物、调试总线、`dsh.client` web half（`client.js`） | `client.js` 是 dsh 网页后台的客户端，与 `app/` 是两个概念；`gateway/` 禁止 import `host/lib/` |
| `protocol/` | 纯协议：信封、卡片、确认、上下文注入、`whale://` 解析等 | 不 import Cordis 或宿主服务；gateway、宿主、App 三方共享 |
| `gateway/` | 独立 gateway 进程：通道适配器（`adapters/`）、按她点名的通道投递、SSE（`sse-egress` 是事件到流的唯一映射表）、outbox、宿主桥接 | 由 Tauri 编排拉起；`vendor/` 是构建时 vendor 的飞书 SDK |
| `personas/` | 出厂人设（`IDENTITY / WORLD / VALUES / SOUL`）与动作素材 | 可分发内容，不是用户的实时记忆 |
| `workspace/` | 随包分发的工作区操作规则模板 | 真实工作区在内容家 |
| `skills/` | 随产品提供的技能 | 安装后会被重装覆盖，不在安装目录里手改 |
| `locale/` | 包元数据文案 | 与 App 界面文案分开 |

`plugins/` 各子能力（依赖方向：`life.mjs → plugins → protocol`，`gateway → protocol`）：

| 插件 | 做什么 | 架构文档 |
|---|---|---|
| `head` | `HEAD` 指针、换窗交接、`no_reply()` 静默 | [HyperAgent 运行时](3-architecture/hyperagent-runtime.md) |
| `matter` | 统一事项、项目、日程与交付物（`matter_*`、`project_*`） | [事项规格](3-architecture/matters.md) |
| `worker` | 后台执行器（`worker_*`）与 `worker/completed` 回传 | [执行层](3-architecture/worker.md) |
| `memory` | 用户记忆 CQRS：读接口、HTTP 路由与后台捕获、整理 | [个人记忆](3-architecture/memory.md) |
| `feed` / `dream` / `learning` | 动态流、夜间做梦、偏好学习 | [成长与动态](3-architecture/growth-and-feed.md) |
| `library` / `vault` / `attachment-library` | 资料库数据源聚合、笔记库挂载与附件索引 | [工具规格](3-architecture/tools-spec.md) |
| `routines` | `ctx.routines` 例行活动底座（记忆整理、心跳）与开关 | [HyperAgent 运行时](3-architecture/hyperagent-runtime.md) |
| `history-read` | 只读历史查询 `history_read` | [工具规格](3-architecture/tools-spec.md) |
| `persona-whale` | 人设注入与 `/whale/persona` HTTP 路由 | [人设规格](3-architecture/persona.md) |
| `http-router` / `debug-registry` | Host HTTP 路由自注册（`ctx.whaleHttp`）与调试面板聚合 | [HyperAgent 运行时](3-architecture/hyperagent-runtime.md) |

## app/：Tauri 产品壳（前端四层 MVP 单向依赖：`App → 业务域(Presenter+View) → ui / shared`）

| 位置 | 职责 |
|---|---|
| `src-tauri/src/lib.rs` | 进程编排：找 dsh/node、建隔离 `DSH_HOME`、按版本与 SHA-256 装插件、拉起宿主与 gateway、托盘与窗口 |
| `src-tauri/tauri.conf.json` | 窗口定义（main 960×700、pet 自动按屏计算 3:4 尺寸）与打包资源（仅含 `host/gateway` 与 `host/protocol`） |
| `src/main.tsx`、`src/App.tsx` | 按 `?surface=` 分流（`main` / `pet` / 开发用 `showcase`），顶层 L1 导航、全局快捷键与浮层宿主 |
| `src/shared/api/` | 按域拆分的 Gateway HTTP/SSE 客户端（`client` / `chat` / `matters` / `memory` / `library` / `feed` / `system`），无 React 视图依赖 |
| `src/lib/` | 纯前端工具与运行态辅助（`gateway.ts` 兼容汇总出口、`pet-gateway.ts`、`turn-facts.ts`、`whale-nav.ts`、`open-target.ts`、`locale.ts`、`theme.ts`） |
| `src/components/ui/` | 纯设计系统原语（Button / ListRow / SectionHeader / ContextMenu / ReadingModal / ContentUnavailable / Toast / LiquidGlass）；**禁止 import API 或业务域** |
| `src/components/<域>/` | 业务域（按 MVP 组织：Presenter Hook 管理异步与状态，View 组件只负责渲染与交互）：`chat` 对话、`feed` 动态、`matters` 事项、`library` 资料与笔记、`memory` 记忆、`agents` 后台、`settings` 设置、`agent` 右栏、`work` 确认、`skills` 技能、`setup` 引导、`nav` 导航、`pet` 桌宠 |
| `src/styles/` | 视觉令牌（`tokens.css`）与全局样式 |
| `public/pet-vrm/` | 3D 桌宠运行时资源（`Blueberry.vrm` 与面部表情贴图） |
| `scripts/check-ui-guardrails.mjs` | UI 静态守卫，`npm run build` 自动执行 |
| `*.test.mjs` | SSR 渲染与纯逻辑测试 |

各域文案在同目录的 `*-text.ts`；视觉、组件与验收约束见 [app/AGENTS.md](../app/AGENTS.md)。

## pet/：桌宠

现役 3D VRM 桌宠代码与资源在 `app/src/components/pet/` 与 `app/public/pet-vrm/`；
宿主与桌宠的唯一接口契约见 [pet/docs/protocol.md](../pet/docs/protocol.md)，目录说明见 [pet/README.md](../pet/README.md)。

## tests/

| 位置 | 层级 |
|---|---|
| `tests/unit/` | 单元测试，文件按所测内容命名（如 `work-http`、`heartbeat`、`whale-uri`） |
| `tests/integration/` | 真 dsh 宿主装载插件的集成测试 |
| `tests/e2e/` | 启动真实 `.app` 的全栈 E2E（数据全在临时目录） |
| `tests/eval/` | 记忆整理金标测试 |

分层边界与反模式见[测试体系规范](4-operations/testing.md)。

## 操作入口与副作用

| 入口 | 做什么 | 副作用 |
|---|---|---|
| `npm run check` | 仓库级静态架构守卫（版本号锁步、`host/` 白名单、`life.mjs` 水位线、文档断链、前端 UI 守卫） | 只读 |
| `npm run review:churn` | 进化慢环返工热点扫描（扫描近期 revert 与反复 `fix:` 文件，辅助维护 `LESSONS.md`） | 只读 |
| `npm test` | 单元 + 集成测试（先跑 `scripts/dev-link.mjs`） | 只写临时目录 |
| `scripts/build-app.sh` | 静态架构守卫 → 全量隔离测试 → 打插件包 → vendor 飞书 SDK → Tauri 打包 → SHA-256 核验；`--version` / `--bump` 同步四处版本号 | 写 `dist/` 与 `app/src-tauri/target/`；带版本参数时改版本文件 |
| `scripts/build-android.sh` | 使用 Android SDK 35 命令行工具（`aapt2`/`javac`/`d8`/`zipalign`/`apksigner`）构建并签名 `dist/bloo-android.apk` | 写 `android/build/` 与 `dist/bloo-android.apk`；首次自动在 `~/.tauri/` 生成签名 keystore |
| `scripts/test-android-adb.sh` | 真机 `adb` 安装与原生 Intent E2E（启动、`ACTION_SEND`、`ACTION_PROCESS_TEXT`、`bloo://pair`、返回键与 `logcat` 零崩溃），支持 `--mirror`（`scrcpy` 投屏） | 装包并输出截图至 `dist/android-e2e/` |
| `scripts/install-app.sh` | 把构建好的 `.app` 原子替换到 `/Applications` | 改系统应用目录；需明确授权 |
| `scripts/vendor-lark-sdk.mjs` | 把飞书 SDK 及依赖拷进 `host/gateway/vendor/` | 写 vendor 目录 |
| `scripts/dev-link.mjs` | 把 `node_modules/whale-girl-bot` 链到 `host/` | 幂等 |
| `scripts/eval*.mjs` | 主助手回放评测与结果导入、导出、重评分 | 起隔离实例、调用真实模型，见[评测手册](4-operations/evals.md) |
| `scripts/soak*.mjs` | Real DSH 长程压测 | 见[压测手册](4-operations/soak.md) |
| `scripts/persona-gate.mjs` | 人工抽查她改过的人设 | 只读 |
| `scripts/move-home.mjs` | 迁移内容家、会话与工作区路径 | 数据迁移，需明确授权 |
| `scripts/bind-im.mjs` | 把已配好的 IM 机器人绑到她的工作区与 preset | 写应用状态，需明确授权 |
| `scripts/release.sh`、`scripts/deploy.sh` | `.app` 之前的旧链路：跑 `verify.sh`、升版本打 tgz，再装进 `~/.whale-girl` 并重启宿主 | 触及真实服务；`.app` 发布改用 `build-app.sh` + `install-app.sh` |

发布流程以[版本协定与发布流程](4-operations/release.md)为准。
