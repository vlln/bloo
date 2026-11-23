# whale-girl-bot（宿主插件）

鲸鱼娘装进 DeepSeek Harness 的那一半：宿主生命周期、Worker 编排、Gateway、协议层。
产品桌宠（Tauri `pet` 窗口）在仓库根的 `app/`，不在本包。

- `cordis.patch.yml`：bundle 补丁；`index.mjs` 宿主侧入口，`agent.mjs` Agent 侧入口
- `life.mjs`：宿主生命周期
- `plugins/`：子能力包；`protocol/`：信封与 schema
- `lib/`：宿主侧模块（含 `lib/client.js`，即 `dsh.client` 的 web half）
- `personas/`、`workspace/`、`skills/`、`locale/`：出厂内容

仓库结构、发布与验证见仓库根的 `README.md`、`AGENTS.md`、`docs/`。
