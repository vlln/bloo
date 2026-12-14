# app/ · UI 与前端验收约束

> 上级规则见根 `AGENTS.md`；视觉令牌与组件细节见 [UI 设计系统](../docs/2-design/ui-design-system.md)；信息架构见 [界面与体验](../docs/1-requirements/interface-and-experience.md)。

## 1. Surface 与视觉唯一来源

- 单入口按 `?surface=` 分流（`src/main.tsx`）：`main`（主窗，960×700）、`pet`（3D 桌宠透明窗，`<html data-surface="pet">`）、`showcase`（仅 DEV 视觉对照页）。窗口定义在 `src-tauri/tauri.conf.json`。
- 颜色、圆角、阴影、动效时长统一走 `src/styles/tokens.css` 语义变量（明/暗双套 + 独立经典主题）；组件禁写字面量色值与非 4px 间距，类合并走 `cn()`。
- 排版角色集中在 `src/components/ui/typography.ts`；原语复用的 L2 保活走 `src/components/ui/keep-alive.tsx`。

## 2. 组件分层与 Dumb Renderer 契约

- `components/ui/`：无业务原语（基于 `@base-ui`），不 import gateway、不含产品文案字面量。
- `components/{chat,feed,matters,library,memory,agents,settings,setup,pet}/`：按域组织，域间不互相 import，共享逻辑提至 `lib/` 或 `ui/`。
- 所有 `/gateway/*` 访问集中在 `src/lib/gateway.ts` 与 `src/shared/api/`；可见文案集中在域内 `*-text.ts`（`copy.test.mjs` 校验 zh/en 对称）。
- **Dumb Renderer 铁律（UI 与内容解耦）**：UI 只做结构化 `Envelope -> View` 机械渲染，严禁对消息正文做协议级正则抽取/删改（如抠 `> ` 引用、删 `[图片]` 行、猜 `whale://` 标题）或静默吞掉上游错误。展示异常按顺序查上游：**① Producer → ② Protocol/Envelope → ③ Adapter**，不在 UI 打补丁。

## 3. 已知坑与静态守卫

- `data-tauri-drag-region="deep"` 才允许子元素区域拖拽，可点击控件须保留命中。
- `src-tauri/src/lib.rs` 新增 `Command::new` 必须带 `.env("PATH", augmented_path())`（GUI 启动无 node/dsh PATH）；`scrub_env` 清 `WHALE_*`/`WGB_*` 泄漏。
- 异步开关一律走乐观更新（`src/lib/use-optimistic.ts`），禁止全组灰化闪烁。
- `npm run lint:ui`（`scripts/check-ui-guardrails.mjs`，已接入 `build` 与 `npm run check`）自动拦截令牌违例、原生控件、硬编码中文、手写空态（`[B-Empty]`）、`PanelRow` 滥用 `control`（`[B-Panel]`）及内容越权补丁（`[C-Boundary]`）。

## 4. 验收口径

- 静态：`npm --prefix app run build` 零错误 + `(cd app && node --test *.test.mjs)` 全绿。
- 产物与首启：改 `src-tauri/` 或打包路径后，构建并经 `./scripts/dev-sandbox.sh refresh|reset` 核对 `runtime/endpoints.json`（含 `?token=`）与 `gateway.log` 正常。
