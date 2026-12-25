# 技术架构 · Client 与 Pet 桌面运行时

> 所属层：技术架构（`3-architecture/`）。本文档定义桌面壳进程、前端模块分层、状态同步机制、Gateway API 契约与 `BodySurface` 协议；不包含视觉令牌或排版细节。
> 产品信息架构见[界面信息架构与功能地图](../1-requirements/interface-and-experience.md)；视觉与组件规范见[UI 组件与交互设计系统](../2-design/ui-design-system.md)；Gateway 后端架构见[Gateway 与通道架构](gateway-and-channels.md)；移动端连接与配对见[移动端连接与配对架构](mobile-client.md)。

---

## 1. 前端技术栈与 Surface 路由分流

- **应用栈**：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + `@base-ui/react`（`app/`）。
- **单一入口分流（`src/main.tsx` 与 `src/App.tsx`）**：按 `?surface=` 与视口宽度路由：
  - `main`（默认）：主交互窗口（`App.tsx`，`< 640px` 自动切换底部 4 标签布局）；
  - `mobile`：显式移动主视图（`App.tsx` 以 `mobile` 表面身份运行）；
  - `pet`：透明 3D 桌宠窗口（`PetSurfaceApp.tsx` 懒加载，设置 `<html data-surface="pet">`）；
  - `showcase`（仅 `import.meta.env.DEV`）：标准原语与多主题核对页（`UiShowcase.tsx`）。

---

## 2. 模块分层与单向数据流

- **目录职责隔离**：
  - `src/components/ui/`：无业务原语（`button` / `input` / `switch` / `select` / `segmented-control` / `section-panel` / `status-banner` / `toast` / `badge` / `skeleton`），不导入 `gateway.ts`，不含产品文案字面量。
  - `src/components/{nav,chat,agent,goals,settings,setup,pet}/`：按业务域隔离（`work/` 仅保留过渡期复用的飞书配置与确认卡组件）；域之间不直接互相引用内部组件，共享逻辑下沉至 `src/lib/` 或 `src/components/ui/`。
  - `*-text.ts`：所有用户可见文案按域集中于 `*-text.ts`（`zh`/`en` 键一一配对）。
- **唯一数据入口（`src/shared/api/transport.ts`，经 `src/shared/api/*` 与 `src/lib/gateway.ts` 导出）**：
  - 集中管理全部 `/gateway/*` HTTP/SSE 请求、媒体 URL 解析、凭据读写（`workKey` / `deviceToken`）与 Gateway 地址解析（`?gateway=` → `localStorage` → Tauri `discover_gateway_url`）；Tauri 原生 `invoke` 集中在 `src/shared/api/client.ts`。
  - 业务与 API 模块禁止直接调用 `fetch(` 或 `new EventSource(`（由 `scripts/check-arch.mjs` 静态拦截）。
- **增量同步与乐观更新**：
  - 主窗口启动先拉取 `GET /gateway/history` 建立本地消息基线与 `lastSeq`，再订阅 `GET /gateway/stream?after=<lastSeq>` 接收 `ready` / `presence` / `inbound` / `outbound` / `surface_focus` / `body_cue` / `approval` 实时事件并按 `id` 去重。
  - 开关与偏好类异步写操作通过 `src/lib/use-optimistic.ts` 立即更新本地视图，仅在服务端失败时回滚并触发错误反馈。

---

## 3. 前端 ↔ Gateway API 契约

### 3.1 M2 现行核心契约

| 领域 | 接口 | 用途 |
|---|---|---|
| **启动与健康** | `GET /gateway/health`、`GET /gateway/status` | 探活、在线通道、`Worker`、例行活动（`routines`）、已装配技能（`skills`）与宿主后台地址（`hostUrl`） |
| **对话与实时流** | `GET /gateway/history`、`GET /gateway/stream`、`POST /gateway/inbound` | 历史消息回填（含桌宠系统轻提示）、SSE 实时推送与用户输入投递 |
| **在场与勿扰** | `GET /gateway/state`、`POST /gateway/presence`、`POST /gateway/pause` | 读取运行态、同步勿扰/聚焦与暂停自主唤醒 |
| **操作审批** | `POST /gateway/approval/:approvalId` | 响应 `ctx.approval` 审批卡的允许/拒绝决策 |
| **人设与记忆** | `GET/POST /gateway/persona`、`GET /gateway/memory/cqrs`、`GET/POST /gateway/memory/cqrs/file` | 读写 `IDENTITY.md` / `SOUL.md` 人设与 CQRS 记忆（热缓存、`notes/`、`topics/` 原子读写） |
| **目标与定时** | `GET /gateway/goals?status=`、`GET /gateway/goals/detail?id=`、`POST /gateway/goals/status`、`GET /gateway/schedules` | 读写 M2 `Goal`（含详情/时间线/状态切换）与全局活跃定时总览 |
| **外部通道** | `GET/POST /gateway/channels/feishu/setup` | 飞书渠道连接、扫码配对与重连（`ownerOnly`） |
| **移动设备配对** | `POST /gateway/devices/pair-ticket`、`POST /gateway/devices/pair`、`GET /gateway/devices`、`POST /gateway/devices/revoke`、`POST /gateway/devices/lan` | 一次性配对码签发与兑换、设备列表、吊销与局域网监听开关 |
| **桌宠具身** | `POST /gateway/body/register`、`POST /gateway/body/cue`、`POST /gateway/body/interaction` | 注册 `BodySurface`、派发动作气泡与回传桌宠交互事件 |

### 3.2 待下线 0.x 遗留契约（过渡期兼容）

以下 `/gateway/work/*` 接口仍被当前未改造的 0.x 面板引用，随前端完成 M2 迁移后逐步清理：
- 工单旧链路：`/gateway/work`、`/gateway/work/actions`、`/gateway/work/receipts`、`/gateway/work/activity*`；
- 旧设置与扩展：`/gateway/work/settings`、`/gateway/work/confirmations`、`/gateway/work/usages`、`/gateway/work/connections`；
- 旧记忆账本与文件：`/gateway/work/memory`、`/gateway/work/files`。

---

## 4. Tauri v2 桌面壳与进程生命周期（`src-tauri/src/lib.rs`）

- **托管运行栈**：桌面壳启动时探测 `dsh`、初始化隔离运行根目录（`WHALE_ROOT` 或 `~/Library/Application Support/whale-girl`）、安装内嵌插件包 `whale-girl-bot.tgz`，并拉起独立 `gateway` 与 `dsh --profile whale-day` 子进程。
- **环境变量契约**：
  - GUI 启动缺少交互式 shell `PATH` 时，经 `augmented_path()` 探测 `WHALE_NODE_BIN`、`~/.local/share/pi-node/*/bin`、Homebrew 等路径并显式注入所有子进程 `.env("PATH", ...)`。
  - 通过 `scrub_env` 清洗 `WHALE_*` / `WGB_*` 环境变量泄漏。
- **窗口、托盘与外链生命周期**：
  - `main` 窗口拦截 `CloseRequested` 改为 `hide()` 驻留后台；macOS `RunEvent::Reopen`（点击 Dock 图标）无视 `has_visible_windows`（因 `pet` 常驻可见），直接调用 `focus_main_window` 恢复并聚焦主窗。
  - **两层统一持久化（防重启失忆）**：
    1. **壳层状态（`<WHALE_ROOT>/app-state.json`，Tauri Rust 独占防抖原子读写）**：持久化主窗尺寸与位置（`mainWindow: { x, y, width, height }`）、桌宠显隐与位置（`pet: { visible, x, y }`）及全局勿扰态（`dnd`）。恢复坐标时校验目标点是否在当前任一已连接显示器可见范围内；越界或首次启动时，桌宠默认落在主屏右下角并保留屏幕比例安全边距（不贴边、不压 Dock，适配不同分辨率）。
    2. **前端 UI 偏好（`app/src/lib/ui-prefs.ts`）**：统一收拢 `colorMode`、`palette`、`inspectorOpen`、`inspectorWidth` 与 `petGaze`，避免散落零碎键名。
  - Dock 图标由 `app/src-tauri/icons/` 提供全套多尺寸 PNG 与 `icon.icns`；托盘图标独立加载 `icons/trayTemplate.png`（22×22 / 44×44@2x）并开启 `icon_as_template(true)`，菜单项与前端勿扰态通过事件同步。
  - 拖拽区域使用 `data-tauri-drag-region="deep"` 确保子元素区域可拖拽，同时不吞掉可点击控件事件。
  - 外部链接与本地产物统一经 Tauri `open_path`（`openPathWithSystem` / `openExternalTarget`）交由系统默认程序打开。

---

## 5. `BodySurface` 具身协议与桌宠运行时

- **Surface 注册**：桌宠向 Gateway 注册为 `BodySurface`（`desktop:pet`），声明 5 条正交轨道上的标准动作（详见 [pet/docs/protocol.md](../../pet/docs/protocol.md)）。
- **单一 3D 引擎驱动**：
  - 渲染、弹簧惯性、6 分区触摸、打瞌睡与分层动作叠加全部由 `app/src/components/pet/engine/`（Three.js + `@pixiv/three-vrm`）驱动，资源位于 `app/public/pet-vrm/`；
  - 持续状态（`presence`）、一次性动作（`body_cue`）与 `pet` 通道文本回复（`outbound`）经 Gateway SSE 推送至 `PetSurfaceApp.tsx`，驱动动作与头顶耳语气泡。
- **窗口与交互路由（`pet_window.rs`）**：
  1. 像素级点击穿透与 6 分区触控：Rust `CGEventTap`（无权限时轮询回退）下发窗口本地光标 `(lx, ly)`，前端经 WebGL2 PBO 像素 Alpha 检测 + 气泡/输入条 DOM 命中调用 `pet_set_hit` 切换穿透；
  2. 窗口尺寸与移动：启动及跨屏拖动时按显示器逻辑可用高度的 18% 自动缩放（3:4，176~224pt），拖拽跟随与 `walk_to` 走位统一经 `pet_move_window`；
  3. 气泡点击 / 右键菜单（`openPetContextMenu`）→ 聚焦主窗或切换勿扰/注视；快捷输入 / 文件拖入（`pet://file-drop`）与摸头/连戳 → 经 `POST /gateway/body/interaction` 上报宿主。

---

## 6. 静态与 SSR 验证架构

- **静态门禁**：`npm run build`（`tsc -b && vite build` + `npm run lint:ui`）零错误。
- **SSR 渲染测试**：`node --test *.test.mjs` 结合 `vite.ssrLoadModule` 验证文案配对、确认流、状态提示、归档视图与设置结构。
- **冷启动首启验收清单**：全新空 `WHALE_ROOT`（无凭据）拉起真实 `.app` → 进入 `SetupScreen` 引导 → 写入凭据并重试就绪 → 首聊收发正常 → 关闭主窗驻留后台 → Dock / 托盘重新唤醒 → 退出应用后 `dsh` / `gateway` 零残留子进程。
