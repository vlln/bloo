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
  pet 是 240×280、无装饰、透明、置顶、不可调大小。改窗口语义（尺寸、透明度、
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

## 界面规范与未指定约定（macOS HIG）

- 文档未显式规定的 UI 细节（间距、对齐、控件排布、交互反馈）一律遵循 **macOS UI 规范**（Apple HIG / macOS 系统设置）。
- 设置页（`components/settings/`）统一采用「外置标题 + 分组卡片」排版原语（`SettingsLayout.tsx`）：
  - `SettingsGroup`：卡片外置不可折叠的静音标题 + 单个 `list-row-surface rounded-[14px] overflow-hidden divide-y divide-[var(--border-hairline)]` 卡片容器；不在组内拆成多张零散小卡片。
  - `SettingsRow`：标准横向行（左：标题 + 可选简短说明；右：开关、下拉、状态或操作）。
  - `SettingsDisclosureRow`：只有单项内容较多（多步配置、详细元信息）时，在卡片内部提供可折叠行（如 `> 展开`），不把外层分组标题做成折叠。
- 用户提示统一收口为 **3 个不重叠的出口**，禁止新增第 4 种临时报错横幅：
  1. **持久状态条（`components/ui/status-banner.tsx`）**：仅用于连接/环境级持久状态（断连、宿主未响应、启动中、缺密钥）；同一视图/抽屉层级最多顶部出现 **1 条**，禁止在子分组或子卡片内重复渲染。
  2. **瞬时反馈（`Toast`）**：仅用于单次动作的即时结果（已复制、已保存、发送失败），自动消失、不占布局。
  3. **表单校验（Inline `role="alert"`）**：仅用于特定表单的输入校验或提交报错，紧贴该表单下方显示。

## 组件分层

- `components/ui/`：无业务原语（badge / button / skeleton / switch / toast），
  基于 @base-ui；不 import gateway、不含产品文案字面量。
- `components/{chat,work,settings,setup,pet}/`：按域放业务组件；域之间不互相复用组件，
  共享逻辑提到 `lib/` 或 `ui/`。
- 数据访问只在 `src/lib/gateway.ts`：所有 `/gateway/*` 调用、work key 存取、URL 解析
  集中在这；组件不直接 `fetch` / `EventSource`（WorkerActivityPanel 对**外部**证据
  URL 的直连是唯一例外，带 https/loopback 白名单）。
- 文案：用户可见字符串集中放域内的 `*-text.ts`，zh/en 键一一对应，locale 由
  `*Locale()` 助手（`navigator.language` 推导，SSR 默认 zh）给出；组件里不出现
  硬编码的中英文字面量。新增可见文案 = 加键，不是写死在 JSX。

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
- **静态守卫与 Dev Showcase**：`npm run lint:ui`（`scripts/check-ui-guardrails.mjs`，已接入 `npm run build`）自动拦截硬编码颜色、非 4px 网格间距与违规原生控件；开发态访问 `?surface=showcase` 可在常规/窄宽与 4 套主题下核对全部原语。

## 验收口径（本域「做完」= ）

- 静态：`npm run build`（`tsc -b` + `vite build`）零错误；
  `node --test *.test.mjs` 全过（node:test + vite `ssrLoadModule` 的 SSR 渲染断言，
  覆盖文案配对、确认流、doing 文案、完成视图、文件编辑、usage 摘要、设置面板）。
- 产物：改动 `src-tauri/` 或插件打包路径时，`npx tauri build --bundles app` 后核对
  `.app/Contents/Resources/` 里有 `gateway/`、`protocol/`、`plugins/whale-girl-bot.tgz`。
- 真实首启：编排层（spawn/profile/plugin 安装/PATH）改动必须真跑 `.app` 一次：
  隔离 `~/Library/Application Support/whale-girl/`（或 `WHALE_ROOT` 覆盖）下出现
  `home/ui.json`、`home/gateway.json`、`dsh/profiles/whale-day/`，`gateway.log` 报
  `{"ok":true}`，`/gateway/work` 用 work key 探活返回数据。终端跑通不算证据。
- 视觉验收靠截图对比 tokens 语义，不以「构建成功」代验收。
