# app/ · UI 与验收约束

> 上级规则见仓库根 `AGENTS.md`（桌面与呈现、验证门禁仍适用）。本文件只管 `app/` 这个
> Tauri 产品壳的视觉、组件和前端验收口径；`host/` 包契约不在这里写。
> 写约束不写愿景：每条都应能在现有代码里指到执行点，执行点变了先改代码再改这里。

## Surface 模型

- 一个 Vite 入口按 `?surface=` 分流（`src/main.tsx`）：
  `main`（默认，主窗口）、`pet`（桌宠窗，`index.html?surface=pet`）、
  `pet-studio`（仅 `import.meta.env.DEV` 的分层调试工具）。
- `pet` surface 的文档级标记是 `<html data-surface="pet">`；`styles/index.css` 只经这个
  属性给透明窗清背景，不在 pet 组件里另铺样式开关。
- 窗口定义集中在 `src-tauri/tauri.conf.json`：main 是 960×700 overlay 标题栏；
  pet 是 240×320、无装饰、透明、置顶、不可调大小。改窗口语义（尺寸、透明度、
  装饰）属于产品决定，不在组件样式里绕。

## 视觉值唯一来源

- 颜色、圆角、阴影、缓动、时长只写 `src/styles/tokens.css` 的 CSS 变量
  （`--bg-*` `--text-*` `--accent-*` `--status-*` `--radius-*` `--shadow-*`
  `--border-*` `--duration-*` `--ease-*`），明/暗双主题各有一份。
- 组件和行内样式不写字面量颜色/圆角/阴影；要引用就用 `var(--…)` 或对应 token 的
  Tailwind 任意值（如 `text-[var(--status-danger)]`）。
- 字体栈集中在 `index.css`：正文 `-apple-system…PingFang SC`，等宽 `ui-monospace…`。
- Tailwind v4（`@import "tailwindcss"`）只做布局与间距；类合并走 `lib/utils.ts` 的
  `cn()`（clsx + tailwind-merge），不手拼字符串。

## 界面规范执行点

- 界面信息架构、功能归属与提示三出口以 [界面信息架构与功能地图](../docs/1-requirements/interface-and-experience.md) 为唯一权威；视觉令牌、组件交互与 macOS HIG 细则以 [UI 组件与交互设计系统](../docs/2-design/ui-design-system.md) 为唯一权威，本文件不再重复展开。
- 代码执行点对应关系：
  - 设置页分组卡片原语：`src/components/settings/SettingsLayout.tsx`（`SettingsGroup` / `SettingsRow` / `SettingsDisclosureRow`）。
  - 用户提示三出口：`components/ui/status-banner.tsx`（顶部唯一持久状态条）、`components/ui/toast.tsx`（瞬时反馈）、表单内联 `role="alert"`（表单校验）；禁止新增第 4 种临时报错横幅。

## 组件分层

- `components/ui/`：无业务原语（badge / button / skeleton / switch / toast），
  基于 @base-ui；不 import gateway、不含产品文案字面量。
- `components/{chat,work,settings,setup,pet}/`：按域放业务组件；域之间不互相复用组件，
  共享逻辑提到 `lib/` 或 `ui/`。
- 数据访问只在 `src/lib/gateway.ts`：所有 `/gateway/*` 调用、work key 存取、URL 解析
  集中在这；组件不直接 `fetch` / `EventSource`。
- 文案：用户可见字符串集中放域内的 `*-text.ts`，zh/en 键一一对应（`copy.test.mjs` 检查），
  locale 由 `*Locale()` 助手（`navigator.language` 推导）给出；组件里不出现
  硬编码的中英文字面量。新增可见文案 = 加键，不是写死在 JSX。
  SSR 测试跑在 Node 下，`navigator.language` 通常是英文：断言读文案表，不写死中文。

## 已知坑（改之前先看）

- `data-tauri-drag-region` 空值只让「直接命中区域」可拖；容器要让子元素区域也能拖
  必须写 `="deep"`（TopBar、PetSurfaceApp 用 `"deep"`；2026-11 修过拖不动问题）。
  区域内需要点击的控件自己要可命中，拖拽语义不能吞掉交互。
- GUI 启动的 PATH 没有 node/dsh：`src-tauri/src/lib.rs` 的 `augmented_path()` 探测
  `WHALE_NODE_BIN`、`~/.local/share/pi-node/*/bin`、homebrew 后增补 PATH 传给全部
  子进程。新增任何 `Command::new` 的 spawn 点都要带上 `.env("PATH", augmented_path())`，
  否则终端调试能跑、`.app` 首启就挂（2026-11-23 实踩）。
- 子进程 env 用 `scrub_env` 按前缀清 `WHALE_*`/`WGB_*` 泄漏；PATH 不在清洗范围，
  `.env()` 显式设置即可。
- 前端拿 gateway 地址的顺序：`?gateway=` 查询串 → `localStorage` → Tauri
  `discover_gateway_url` 返回值（含 work key 自动注入）。调试外部 gateway 用查询串，
  不要在组件里猜地址。
- `verify.sh` 里的桌宠检查项是 PyObjC 档案的，不归本 app 管；本 app 的验收见下节。

## UI 防复发护栏

- **六类标准原语**：业务界面（`settings/`、`chat/`、`work/`、`setup/`）统一复用 `src/components/ui/` 下的 `Button`（支持 `tooltip`，文案 1~2 词）、`Input`/`Textarea`、`Switch`、`Select`、`SegmentedControl`、`SectionPanel`/`PanelRow`/`CollapsibleSectionRow`，禁止手写裸开关与原生 `<select>`。
- **乐观更新协议**：所有开关类异步写操作必须走 `src/lib/use-optimistic.ts`（或同类乐观更新模式），点击瞬间切换状态，禁止全组 disabled 灰化闪烁或卡片高度抖动，仅失败时回滚并提示。
- **静态守卫与 Dev Showcase**：`npm run lint:ui`（`scripts/check-ui-guardrails.mjs`，已接入 `npm run build`）自动拦截硬编码颜色、非 4px 网格间距、违规原生控件、组件硬编码中文文案以及 `[C-Boundary]` 内容越权补丁（开发态工具在豁免名单里）；开发态访问 `?surface=showcase` 可在常规/窄宽与 4 套主题下核对全部原语。
- **Dumb Renderer 契约（UI 与内容解耦）**：UI 只做结构化 `Envelope -> View` 机械渲染，严禁对消息正文做协议级正则抽取/删改（如抠 `> ...` 引用、删 `[图片]` 行、猜 `whale://` 标题）或静默吞掉上游错误。遇到展示异常时按顺序排查上游：**① Producer 是否表达不清 → ② Protocol/Envelope 是否缺结构字段 → ③ Adapter 是否未降级**，不在 UI 层打补丁掩盖上游 bug。

## 验收口径（本域「做完」= ）

- 静态：`npm run build`（`tsc -b` + `vite build`）零错误；
  `node --test *.test.mjs` 全过（node:test + vite `ssrLoadModule` 的 SSR 渲染断言，
  覆盖文案配对、确认流、doing 文案、导航与视图、`@` 与 `/`、`whale://` 跳转、设置面板）。
- 产物：改动 `src-tauri/` 或插件打包路径时，`npx tauri build --bundles app` 后核对
  `.app/Contents/Resources/` 里有 `gateway/`、`protocol/`、`plugins/whale-girl-bot.tgz`。
- 真实首启：编排层（spawn/profile/plugin 安装/PATH）改动必须真跑 `.app` 一次：
  隔离 `~/Library/Application Support/whale-girl/`（或 `WHALE_ROOT` 覆盖）下出现
  `home/ui.json`、`home/gateway.json`、`dsh/profiles/whale-day/`，`gateway.log` 报
  `{"ok":true}`，`/gateway/work` 用 work key 探活返回数据。终端跑通不算证据。
- 视觉验收靠截图对比 tokens 语义，不以「构建成功」代验收。
