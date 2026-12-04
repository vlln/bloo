<h1 align="center">鲸鱼娘</h1>

<p align="center">建立在 DeepSeek Harness（dsh）上、带稳定人格与桌面身体的常驻个人助手。</p>

你始终面对同一个她：她接收你的请求，记住关于你的事，推进你交给她的目标，把耗时的活交给后台执行器，在需要你或值得汇报时出现。人格是表达层，桌宠是前台；产品主体是持续工作的个人助手，而不是加了工具的宠物。产品方向以[产品基准](docs/product-baseline.md)为准。

当前版本 **v0.9.0**（Milestone 3）。每个版本的变化见 [CHANGELOG](CHANGELOG.md)，阶段目标见[路线图](docs/ROADMAP.md)。

## 安装

产品形态是 macOS 桌面应用「鲸鱼娘.app」。前提：已装 Node.js 和 dsh CLI（`npm install -g @deepseek-ai/dsh`）；没装时首次启动界面会给出指引。

首次打开时，应用会：
- 在 `~/Library/Application Support/whale-girl` 建一个独立的 `DSH_HOME`，不动你日常用的 `~/.dsh`；
- 建 `whale-day` profile，装入内嵌的插件包，拉起宿主与 gateway；
- 自动注入连接密钥，不需要手输。

之后每次启动，只要内嵌插件的版本或 SHA-256 变了，就会自动重装插件。

从源码构建与安装：

```sh
./scripts/build-app.sh      # 隔离测试 + 打包 + 核验，产物在 app/src-tauri/target/release/bundle/macos/
./scripts/install-app.sh    # 替换 /Applications/Whale Girl.app
```

版本规则和完整发布流程见[版本协定与发布流程](docs/4-operations/release.md)。应用未签名，分发给别人时需要「右键 → 打开」或先做公证。

## 用起来是什么样

**主窗口**分三栏：左边 L1 导航，中间当前视图，右边是她的信息栏。

| 视图 | 快捷键 | 内容 |
|---|---|---|
| 对话 | `⌘1` | 和她的连续对话。回复里的目标、执行器、文件、产物都能一跳打开 |
| 目标 | `⌘2` | 你交给她的长期目标，以及挂在目标下的定时任务 |
| 资源库 | `⌘3` | 她记住的关于你的事（核心记忆、每日笔记、专题），以及她交付的产物；记忆可以直接改 |
| 设置 | `⌘,` | 通用与外观、通道（飞书等）、能力与安全（后台活动开关、技能库、权限） |

**输入框**
- `@` 引用一个具体对象（目标、执行器、技能、记忆、产物），她会按需去看。
- `/` 只读查看她自己的运行信息：`/activity` 后台活动、`/usage` 用量、`/context` 上下文、`/memory` 记忆整理、`/skills` 技能。结果只显示在你这边，不发给她。

**后台活动**：执行器、定时任务与例行活动统一叫「后台活动」，都能在设置里看到、开关。其中：
- 「记忆整理」把聊天中值得记住的事沉淀进记忆；
- 「心跳」在她空闲 30 分钟后给她一次自主响应的机会，她可以开口、推进事情，或者保持安静。

**桌宠**：桌角的透明小窗是她的身体，随应用出现，可在托盘菜单显示或隐藏。她想在桌面上轻声说一句时，头顶会冒气泡（勿扰时不冒）；点她打开对话。桌宠的素材、协议与开发方式见 [pet/README.md](pet/README.md)。

**飞书**：在「设置 → 通道」里扫码新建机器人，或绑定已有的企业自建应用。飞书私聊和桌面是同一个她、同一段上下文：她知道每条消息从哪来，自己决定回到飞书还是留在主窗口；在飞书里她可以贴表情、发可点选的原生卡片，卡片在飞书或桌面任一端点过，两边会同步成已处理。规则见 [Gateway 与通道架构](docs/3-architecture/gateway-and-channels.md)。

**dsh 网页后台**：dsh 自带的网页后台保留全部原生信息（工具、思考、时间、用量、权限），面向开发和排障，不是日常入口。

## 仓库结构

| 目录 | 内容 |
|---|---|
| `host/` | 宿主插件包 `whale-girl-bot`：主助手的全部后端能力与 gateway |
| `app/` | Tauri 产品壳：React 前端 + Rust 进程编排 |
| `pet/` | 桌宠素材唯一可信源、协议与表现规格、退役的 PyObjC 版 |
| `docs/` | 需求、设计、架构、运维文档 |
| `tests/` `evals/` `scripts/` | 测试、评测用例、构建与运维脚本 |

每个目录的职责、改什么去哪里、哪些脚本有副作用，见[工程职责地图](docs/project-layout.md)。

## 开发

```sh
npm test                                  # 宿主单元 + 真 dsh 集成测试
cd app && npm run build && node --test *.test.mjs   # 前端构建 + SSR 测试
cd app && npm run dev                     # 前端开发服务器（桌宠调试：?surface=pet-studio）
```

- 测试依赖 dsh SDK 的开发链接，配置方法见[工程规则](AGENTS.md#开发-sdk-配方仅说明不自动执行)。
- 测试分层与必补测试见[测试体系规范](docs/4-operations/testing.md)；所有测试都只写临时目录。
- 工程约束：仓库总规则在 [AGENTS.md](AGENTS.md)，前端在 [app/AGENTS.md](app/AGENTS.md)，宿主在 [host/AGENTS.md](host/AGENTS.md)，文档在 [docs/AGENTS.md](docs/AGENTS.md)。
- 文档总入口：[文档导航](docs/README.md)。

## 已知限制

- 只在 macOS 上验证过；dsh 的 shell 工具行在 Windows 上需要换成 `tool-pwsh`。
- 应用未签名，没有自动更新。
- `whale://` 链接只在应用内可点；从 dsh 网页后台或飞书点不开。
- 人设的身份由 preset 的 `config.id` 决定，改它等于换身份，已有会话会拒绝恢复。

## 许可

[GNU AGPL v3.0](https://www.gnu.org/licenses/agpl-3.0.html)（`AGPL-3.0-only`），作者 vlln。
