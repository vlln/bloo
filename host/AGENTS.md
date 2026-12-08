# host/ · 插件包契约

> 上级规则见仓库根 `AGENTS.md`（宿主与预设契约、安装与依赖解析、分域验收口径仍适用）。
> 本文件只管 `host/` 这个 npm 包的内部边界；app 侧 UI 约束在 `app/AGENTS.md`。

## 这个目录是什么

`whale-girl-bot` npm 包本体（版本在 `package.json`）。仓库根不是包，
发布物 = `npm pack ./host` 的 tarball。`files` 白名单即发布面：
**新增顶层目录/文件不进 files 就不会进包**，加完跑 `npm pack ./host --dry-run` 核对。

## 挂载契约

- `dsh.bundle.patch` → `./cordis.patch.yml`：**必须在包根**，不动。
- `dsh.client.platform=web` 消费 `exports["./client"]` → `./lib/client.js`。
  `lib/client.js` 是给 dsh **web** 用的界面半包（读 `#whale` 片段）；
  `app/` 的 Tauri 前端是另一个东西，两边不共享代码、不靠对方跑。
- `cordis.patch.yml` 两行结构：host-scope 行挂基础设施（本包自引用 +
  `whale-girl-bot/plugins/*`），agent 行是 preset `whale`。
  **`name:` 字段是包名 specifier（`whale-girl-bot/plugins/X`），不改成相对路径**——
  相对路径在 profile 树内装不了。
- `index.mjs`（exports `.`）是宿主入口，`inject` 声明依赖的宿主服务；
  `agent.mjs`（exports `./agent`）只被 preset 挂载。
- `life.mjs` 是挂载核心：定时器与 store 进程级单例；`ctx.inject([...])` 拉各域服务。
  Agent 作用域另挂 `plugins/*/agent.mjs`，生命周期 no-op 不能吞掉 agent-scope 工具注册。

## 内部边界

| 目录 | 角色 | 约束 |
|---|---|---|
| `index.mjs` `agent.mjs` `life.mjs` | 包根入口 | `PACKAGE_ROOT = dirname(import.meta.url)`，引用包内资源一律相对 |
| `protocol/` | 纯协议逻辑（envelope、task、memory、triggers…） | 不 import cordis/宿主服务；宿主和 gateway 两边共用 |
| `plugins/` | cordis 挂载的功能行 | `index.mjs` host-scope；`*\/agent.mjs` agent-scope 二次挂载；跨插件不互相 import，协作走注入服务 |
| `gateway/` | **独立进程**入口（`--host --port --data-dir`） | 只 import `../protocol/*` 和本目录；app spawn 它，也可手动起 |
| `lib/` | 宿主侧助手 + `client.js` web half | 依赖宿主上下文；`client.js` 无 Node API |
| `personas/` `workspace/` `skills/` `locale/` | 随包分发内容 | persona 种子、workspace 种子、skill、i18n 文案 |
| `README.md` | npm 包页 | 只写包本身；仓库级文档链回根 |

## 依赖

- 插件包自身零外部 npm 运行时依赖（飞书 SDK 由 `scripts/vendor-lark-sdk.mjs` 独立 vendor 给 gateway，避免 `dsh plugin add` 联网拉取 52 个包或触发 pnpm 10 构建脚本拦截）；仓库根 `devDependencies` 为 `tests/` 与 vendor 脚本服务。
- 宿主 SDK（`@deepseek-ai/*`）树内解析：装好的包靠 profile `node_modules`，
  仓库内测试靠 `node_modules/@deepseek-ai` 的 SDK link（配方在根 AGENTS.md）。

## AX（面向 Agent 开发）契约

- 凡修改注入模型的 Prompt、人设（`personas/`）、上下文块或工具规格（`plugins/*/agent.mjs`、`plugins/*/index.mjs`、`gateway/channel-tools.mjs`），必须先核对 [AX 开发准则](../docs/3-architecture/agent-experience.md)：正向陈述、无未消费 frontmatter、静态前缀 KV Cache 友好、最简参数名、唯一前缀/slug 容错、可定位报错、纯事实返回值。

## 验收口径

改动后按根 `AGENTS.md`「分域验收口径」：`node --test tests/*.test.mjs` 过
（两个已知本机环境失败除外）+ `npm pack ./host --dry-run` 核对面单；
动挂载契约（patch 行、inject 列表、exports）另走「宿主与预设契约」的隔离核对。
