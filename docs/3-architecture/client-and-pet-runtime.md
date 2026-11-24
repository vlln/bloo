# 技术架构 · Client 与 Pet 桌面运行时

> 所属层：技术架构（`3-architecture/`）。本文档只定义桌面壳进程、前端技术分层、数据访问边界与 `BodySurface` 协议，不包含视觉颜色或排版细节。

## 1. 前端技术栈与单向数据边界

- **应用栈**：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + `@base-ui/react`（`app/`）。
- **Surface 分流**：单一 Vite 入口按 `?surface=` 查询参数分流为 `main`（主窗口）、`pet`（桌宠窗口，`<html data-surface="pet">`）与开发期调试视图。
- **唯一数据入口（`src/lib/gateway.ts`）**：所有 `/gateway/*` HTTP/SSE 调用、work key 存取、URL 解析（`?gateway=` → `localStorage` → `discover_gateway_url`）与 Tauri 原生 invoke 集中在此；组件严禁直接调用 `fetch` 或 `EventSource`。
- **域隔离与文案字典**：`components/ui/` 为无业务原语；`components/{chat,work,settings,setup,pet}/` 按域隔离；所有用户可见字符串集中于域内 `*-text.ts`（zh/en 一一配对）。

## 2. Tauri v2 桌面壳与进程生命周期（`src-tauri/src/lib.rs`）

- **托管运行栈**：桌面壳启动时检测 `dsh`、初始化隔离运行根目录（`WHALE_ROOT` / `~/Library/Application Support/whale-girl`）、安装内嵌插件包 `whale-girl-bot.tgz`，并拉起独立 `gateway` 与 `dsh --profile whale-day` 子进程。
- **环境变量契约**：
  - GUI 启动缺少交互式 shell `PATH` 时，通过 `augmented_path()` 探测 `WHALE_NODE_BIN`、`~/.local/share/pi-node/*/bin`、Homebrew 等路径并显式注入所有子进程 `.env("PATH", ...)`。
  - 通过 `scrub_env` 清洗 `WHALE_*` / `WGB_*` 环境变量泄漏。
- **窗口与唤醒生命周期**：
  - `main` 窗口拦截 `CloseRequested` 改为 `hide()` 驻留后台；macOS `RunEvent::Reopen`（点击 Dock 图标）无视 `has_visible_windows`（因 `pet` 常驻可见），直接调用 `focus_main_window` 恢复并聚焦主窗。
  - `data-tauri-drag-region` 需使用 `="deep"` 以保证子元素区域可拖拽。
  - 外部链接统一经 `open_path`（`openExternalTarget`）交由系统浏览器打开，不依赖 WebView 内 `<a target="_blank">`。

## 3. `BodySurface` 具身协议与桌宠运行时

- **Surface 注册**：桌宠通过 `gateway` 注册为 `BodySurface`（`desktop:pet`），声明支持的交互能力与 17 个标准动作槽位（支持 clip 缺失回退映射）。
- **双层驱动**：
  - 自主基准态（呼吸、眨眼、忙碌姿态）在前端 WebGL 层本地运行；
  - 有意信号（`body_cue`）由后端经 SSE 推送，驱动对应动作片段与气泡。
- **三层交互路由**：
  1. 轻触 / 拖拽 / 全局光标注视（Rust `rdev` 全局光标流 + 前端上报 `pet_hit_regions` 动态切换点击穿透）→ 本地即时处理；
  2. 气泡点击 / 右键菜单 → 触发 Tauri 原生命令或聚焦主窗；
  3. 快捷输入 / 文件拖入（`pet://file-drop`）→ 封装为标准 `InboundEnvelope` 送入 Gateway。

## 4. 静态与 SSR 验证架构

- 构建门禁：`tsc -b && vite build` 零错误。
- 前端测试：`node --test *.test.mjs` 结合 `vite.ssrLoadModule` 验证文案配对、确认流、状态提示、完成视图、文件编辑、Usage 状态流转与设置三栏结构。
