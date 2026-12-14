# 开发与 Agent 协作工作流（唯一权威）

> 本文档面向所有人类开发者与后续 AI Agent，统一规定本地运行、端口与进程管理、热更新、测试分层、提交与发版习惯，避免跨会话重复踩坑。

## 1. 三套运行边界（严禁混用）

| 环境 | 启动入口 | 数据目录 | 用途 |
|---|---|---|---|
| **前端开发态** | `npm --prefix app run dev` | 复用指定测试 Gateway（`?gateway=...`） | 纯 UI 样式 / 交互快速 HMR 迭代 |
| **隔离体验态（沙盒）** | `./scripts/dev-sandbox.sh refresh\|reset` | `/private/tmp/bloo-fresh-ux/{root,home,logs}` | 全栈联调、新用户首启体验、飞书/桌宠真链路验证 |
| **真实实例** | `/Applications/Bloo.app`（`./scripts/install-app.sh`） | `~/.whale` + `~/Library/Application Support/whale-girl` | 所有者日常使用；**开发期禁止从 `app/src-tauri/target/` 直接启动** |

### 硬约束
- **路径不走 `/tmp` 软链**：macOS 上 `/tmp` 是 `/private/tmp` 的符号链接，Tauri / DSH 文件监控与路径比对必须显式使用 `/private/tmp/...`。
- **剥离终端代理变量**：沙盒终端常注入 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NODE_EXTRA_CA_CERTS` 等变量，会直接导致飞书长连接与外部模型报 `ECONNREFUSED`。启动隔离 `.app` 一律经 `./scripts/dev-sandbox.sh`（自动 `env -u` 清洗）。
- **禁止全局 `pkill`**：停进程只认目标 `runtime/endpoints.json` 记录的 PID 或沙盒完整可执行路径，绝不误杀真实实例。

## 2. 进程、端口与热更新纪律

### 推荐日常迭代循环
- **只改前端 CSS / React 组件**：
  - 本地验证跑 `npm --prefix app run build && (cd app && node --test *.test.mjs)`；如需实时看页面，用 Vite HMR 指向隔离 Gateway。
- **改了 `host/` 插件、协议、人设或 `src-tauri/`**：
  1. 跑快检：`npm run check && npm run test:unit && npm --prefix app run build && (cd app && node --test *.test.mjs)`
  2. 打包安装：`./scripts/build-app.sh --skip-tests && ./scripts/install-app.sh`
  3. 刷新沙盒：`./scripts/dev-sandbox.sh refresh`（保留你在沙盒里已配好的模型密钥和飞书连接，只替换 `.app` 并重启）
  4. **生效核验**：不要只看命令返回 0——确认 `endpoints.json` 有新 PID、Host URL 带 `?token=`、且 `profiles/whale-day/node_modules/whale-girl-bot/` 下对应文件已按新 SHA-256 更新。
- **需要彻底重测新用户首启流程**：
  - 运行 `./scripts/dev-sandbox.sh reset`（清空 `/private/tmp/bloo-fresh-ux/{root,home,logs}` 后冷启）。

### 沙盒脚本命令速查
```sh
./scripts/dev-sandbox.sh status   # 查看沙盒进程与 endpoints.json
./scripts/dev-sandbox.sh refresh  # 保留数据，同步 /Applications/Bloo.app 并重启
./scripts/dev-sandbox.sh reset    # 清空数据，模拟全新用户首启
./scripts/dev-sandbox.sh stop     # 仅停止沙盒进程（不碰真实实例）
```

### 防 HTTP 431 纪律
- 浏览器访问 `127.0.0.1` 调试控制台时，每次换端口会累积 `dsh-auth-*` Cookie；长期手工调试固定 `WHALE_HOST_PORT` / `WHALE_GATEWAY_PORT`，重启后提供 `endpoints.json` 中带最新 `?token=` 的完整链接。

## 3. 测试分层与验收线

详细测试矩阵见 [测试体系规范](testing.md)，日常按改动域跑对应快线：

| 改动域 | 必跑命令 |
|---|---|
| 任意改动 | `npm run check`（版本号锁步、`life.mjs` 水位、文档断链、UI 守卫、Manifest 同步） |
| `host/` | `npm run test:unit` |
| `app/` | `npm --prefix app run build && (cd app && node --test *.test.mjs)` |
| Manifest / `app-map.mjs` | 先跑 `node scripts/gen-self-docs.mjs`，再跑 `npm run check` |
| 网关 / 启动编排 / 发版前 | 补跑 `npm run test:e2e` + 真实 `.app` 沙盒首启验证 |

## 4. Commit 与发版纪律

- **Commit 粒度**：一个提交只做一件事，使用 Conventional Commits（`feat` / `fix` / `refactor` / `style` / `docs` / `chore`），标题写清「改动对象与目的」。
- **绝不静默放宽守卫**：遇到 `npm run check` 或测试红灯，修根因，严禁调高水位、删断言或加无理由 ignore。
- **版本号与发版**：
  - 日常修复**不升版本号**；
  - 经所有者确认发版时，统一走 `./scripts/build-app.sh --bump patch|minor`（同步四处版本号并写 `CHANGELOG.md`）→ `./scripts/install-app.sh`，详流程见 [发布运维指南](release.md)。
