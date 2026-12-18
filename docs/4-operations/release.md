# 版本协定与发布流程（Release Pipeline）

> 本文件是 `whale-girl-bot` 版本号规则、Changelog 约定与桌面端打包/安装流程的**唯一权威操作文档**。
> 测试分层门禁见 [testing.md](testing.md)；项目里程碑见 [ROADMAP.md](../ROADMAP.md)。

---

## 1. 版本协定（Lockstep SemVer）

- **四处版本严格对齐**：`host/package.json`、`app/package.json`、`app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml` 始终保持同一版本号，统一由 `./scripts/build-app.sh --version <X.Y.Z>` 或 `--bump <patch|minor|major>` 同步，不手工零散修改。
- **0.x 语义规则**：
  - `0.X.0`（`minor`）：里程碑封版或成组核心能力落地（如 M2 封版为 `0.8.0`）。
  - `0.X.Y`（`patch`）：同里程碑内的 Bug 修复、体验打磨与局部优化。
- **为何发版必须升版本**：Tauri 壳在启动时通过比较内嵌 `whale-girl-bot.tgz` 与本机 `whale-day` profile 已安装包的 `version` 决定是否自动升级插件；同版本覆盖 `.app` 不会触发插件升级。
- **日常开发构建**：不带 `--bump` / `--version` 运行 `./scripts/build-app.sh`，保持工作区版本文件零污染。

---

## 2. Changelog 与 Git Tag 约定

- **Changelog**：维护在根目录 [CHANGELOG.md](../../CHANGELOG.md) 顶部，按版本倒序记录用户可见变化（`新增` / `改进` / `修复`），不堆砌内部实现细节。
- **Git Tag**：仅在完成隔离验收、确认封版发包时手动打轻量标签 `git tag vX.Y.Z`；日常构建脚本绝不自动改写 git history 或推 tag。

---

## 3. 标准发布 Pipeline

### 3.1 构建与强一致性核验（默认无副作用）

```sh
# 日常本地打包（跑全量隔离测试 + 打 tgz + vendor 飞书 SDK + 构建 .app + SHA-256 核验）
npm run build:app

# 正式升版本并构建（同步 4 处版本号；可加 --dmg 同时产出分发镜像）
./scripts/build-app.sh --version 0.8.0 --dmg
./scripts/build-app.sh --bump patch
```

Pipeline 执行步骤：
1. **隔离测试门禁**（绝不读写真实内容家）：`npm run test:unit` → `npm run test:integration` → `cd app && npm run build && node --test *.test.mjs`（调试可传 `--skip-tests`）。
2. **插件打包**：`npm pack ./host --pack-destination dist` 并生成固定名 `dist/whale-girl-bot.tgz`。
3. **飞书 SDK Vendor**：`node scripts/vendor-lark-sdk.mjs`。
4. **Tauri 打包**：`cd app && npx tauri build --bundles app`（加 `--dmg` 时产出 `.dmg`）。
5. **强一致性核验**：
   - `dist/whale-girl-bot.tgz` 内含 `package/cordis.patch.yml` 且版本号与 `host/package.json` 一致；
   - `.app/Contents/Resources/plugins/whale-girl-bot.tgz` 与 `dist/whale-girl-bot.tgz` **SHA-256 完全一致**；
   - `.app/Contents/Resources/gateway/index.mjs` 与 `host/gateway/index.mjs` **SHA-256 完全一致**；
   - `.app/Contents/Resources/gateway/vendor/@larksuiteoapi/node-sdk` 存在。

### 3.2 本地安装到 `/Applications`（需显式授权）

```sh
./scripts/install-app.sh
```

- 仅在人工明确授权时执行；检查 `.app` 存在且未在运行后，原子替换 `/Applications/Bloo.app`。
- 首次启动新版本时，Tauri 壳自动检测版本号变化并原地升级本机 `whale-day` profile。

---

## 4. GitHub Releases 说明规范

- **标题**：`vX.Y.Z`（预览版 `vX.Y.Z-preview.N`），不加重复前缀或括号废话。
- **双语切换与固定结构**（严禁大段散文，空块省略）：
  1. **顶部语言锚点**：`[中文](#中文) | [English](#english)`，点击即可同页跳转。
  2. **描述区**：一句话版本定位 + 固定精简安装/前置依赖说明（可跨版本复用）。
  3. **三块标准分类**：`新功能`（New）/ `优化`（Improved）/ `修复`（Fixed），每块内部仅用单行精炼 bullet。
  4. **变更记录**：末尾附 `CHANGELOG.md` 链接。
