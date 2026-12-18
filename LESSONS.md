# 错题本（Lessons Learned）

> 本文件是进化慢环的轻量缓冲层，**只记「踩坑现象 → 根因陷阱 → 可迁移原理」**，严禁写具体色号、像素/百分比参数或编号规范清单（具体做法归代码与设计文档）。
> - **格式**：`- **一句话原理**：踩坑根因 · commit · Seen N× (日期)`（单条 ≤ 240 字）
> - **三振晋升**：同一类教训在 **3 个及以上不同日期** 复发（`Seen 3×`），必须下沉进 `scripts/check-arch.mjs`（`npm run check`）或自动化契约测试，然后从本文件划掉。
> - **定期消融**：每个 Milestone 收尾运行 `npm run review:churn` 复盘返工热点，并审计本表——连续两个 Milestone 未再触发或基座模型已不再犯的软规则直接删除。

---

- **禁止往 `host/package.json` 的 `optionalDependencies` 塞重型/需编译传递依赖**：飞书 SDK 已走 `vendor-lark-sdk.mjs`；若进 `optionalDependencies`，`dsh plugin add` 在离线/pnpm 10 环境下会卡死启动。 · `7aaa143` · `Seen 1× (2026-12-08)`
- **新增静默原语或只读枚举工具时，同步核对 `host/cordis.patch.yml` 的 `repeat-tool-reminder` exclude 列表**：防止重复工具提醒中间件在 `no_reply()` 或只读列表调用后触发多余重试。 · `48b82a1` · `Seen 1× (2026-12-06)`
- **Flex 行内展示前缀图标 SVG 配可截断文字时，图标必须显式加 `shrink-0`**：否则长文本溢出时会把前缀图标压扁成 3–4px 圆点。 · `aa51c6f` · `Seen 1× (2026-12-08)`
- **新交互面必须直接复用统一通道契约（入站 `head.noteInbound(gw-<ch>:...)` + 纯用户原话，出站 `channel_send`）**：严禁自造 `<system-reminder>` 旁路、专用回复工具或正则剥离，否则会同时导致裸气泡泄露与历史折叠断裂。 · `3920f94` / `589b3a2` · `Seen 1× (2026-12-09)`
- **Context 注入只传纯事实增量、严禁混入指令句，且必用 `agent/pre-step` 集成测试锁住 `registerContextInjector` 签名（`kind` / `read`）**：传错参数名会静默退化为 no-op，混入指令句则会造成重复与难以维护。 · `d9cd554` / `080bc50` · `Seen 1× (2026-12-09)`
- **React 组件的所有 Hook（`useState`/`useEffect`/`useMemo`/`useRef`）必须写在任何提前 `return` 之前**：`App.tsx` 与 `RichCard.tsx` 均因在提前返回后挂 Hook 导致状态切换时 React #310 整页白屏（SSR 单次渲染测不出，须靠静态断言或状态切换测试守卫）。 · `6b71a6d` · `Seen 2× (2026-12-10)`
- **`dsh` 跨版本升级必须同批核对路由 `auth` 默认策略、`engines.dsh` 与 `webserver/entry-url` 签发时序**：`dsh 0.3` 将未声明路由收紧为 `auth: 'required'`，且 token 插件晚于首轮 `publish()` 挂载需补刷，否则新用户首启 401 或后台控制台要求重登。 · `7c2d074` / `0a3a1d9` / `63b101b` · `Seen 1× (2026-12-14)`
- **新视图接入数据流必须走 `<ViewStateGate>`，且悬浮 `TopBar` 下禁止在内容区顶部另画状态胶囊**：禁止写 `if (!connected) return` 导致断连时永久卡在「正在加载…」，并确保全局离线出口唯一、不与顶栏撞车。 · `2292df3` · `Seen 1× (2026-12-14)`
- **同一语义严禁留双轨变体**：系统里同时存在两套等价入口（如 `solid`/`primary`、手写表单/`SectionPanel`）必然导致后续改动随机漂移；治本是删掉多余变体，不靠自觉约定。 · `351be0d` · `Seen 2× (2026-12-15)`
- **视觉发闷或「挖空」先查相邻色阶撞车，不靠画边框补救**：暗色色偏吃掉明度差、浅色 hover 撞上画布灰、激活态与底槽同色，本质都是层级色阶重叠；先拉开阶梯再谈装饰。 · `8482fce` / `326c435` · `Seen 3× (2026-12-15)`
- **系统壳与表达层必须硬切分**：把拟人句、工程清单或内部多维汇总塞进系统壳（导航/设置/启动页），会同时毁掉工具清晰感与助手温度——壳层冷静克制，表达层才留人格。 · `f769ef3` / `59fe58d` · `Seen 3× (2026-12-15)`
- **边界单测绝不按猜测 mock 宿主契约**：将真实返回对象的 `readJsonBody` mock 成 JSON 字符串会制造假绿、导致线上全量 400；边界测试必须对齐真实签名或直连真实中间件。 · `351be0d` · `Seen 1× (2026-12-15)`
- **全局一致性必须「正查原语全集」，不能只按症状关键词反搜**：反搜 `active:scale-` 会漏掉隐式继承类的原语（如 `ChromePill` 复用 `liquid-glass-btn`），且不可把 `ui/` 整体豁免出守卫。 · `00588ce` · `Seen 3× (2026-12-15)`
- **含字容器与文本编辑区严禁非等比缩放或缩放文字层本身**：非等比 `scaleX/scaleY` 会触发 WebKit 位图重采样发糊，输入框拖选期间 `:active` 更会持续拉伸；玻璃按压只缩放独立背板伪元素，文字始终保持 1:1 锐利。 · `00588ce` · `Seen 3× (2026-12-15)`
- **切态交互绝不破坏视觉锚点或触发幽灵重播**：展开/折叠须钉死头部（滚动监听不追内部高度、弹窗顶对齐）；动态边框常驻 `border-transparent` 防闪黑；瞬态高亮须定时清除防 `KeepAlive` 重播。 · `326c435` / `351be0d` · `Seen 3× (2026-12-15)`
- **交互一致性必须按「动作去向矩阵」全量反查，而非按组件名或单一 API 局部 grep**：只搜 `openExternalTarget` 会漏 `pickFolder`，只查按钮会漏 `ListRow`/`PanelRow` 的隐式箭头，跨视图跳转也须统一带目标 ID 闭环滚动高亮。 · `154fb6f` / `ae11f7c` · `Seen 2× (2026-12-16)`
- **跨视图返回与页内下钻必须共用唯一顶栏槽位，严禁用 `fixed` 另起第二套返回钮**：独立悬浮返回钮会在子页叠加出双 `<` 并在侧栏收起时撞进 macOS 交通灯；须由 `TopBarChromeContext` 统一裁决 `leading ?? fallbackLeading` 与左侧安全区。 · `857f00b` · `Seen 1× (2026-12-16)`
- **内嵌横向滚动区（代码块/表格）禁止写双轴 `overscroll-behavior: contain`**：双轴 `contain` 会截断竖向滚轮冒泡，导致光标停在代码块内时整个弹窗看似卡死；须拆分为 `overscroll-behavior-x: contain` 与 `overscroll-behavior-y: auto`。 · `12fb161` · `Seen 1× (2026-12-16)`
- **判断列表「尾部新增」必须比对末条 ID，严禁只看 `length` 增长**：向上滚动加载历史消息同样会让 `length` 变大，误判会触发滚底把阅读中的用户拉回最新消息。 · `12fb161` · `Seen 1× (2026-12-16)`
- **`NSGlassEffectView` 透明圆角浮窗严禁叠加 `contentView.layer` 裁剪或 `NSWindow.hasShadow`**：双重裁剪会切掉抗锯齿高光产生毛刺，`NSWindow` 阴影在 resize 后会退化为四角黑框；改尺寸仅同步 `frame` 与 `cornerRadius`。 · `bd7dde0` / `ba0be00` · `Seen 2× (2026-12-18)`
- **macOS 原生拖窗区内的 `backdrop-filter` 玻璃层须锁独立 GPU 层并在拖窗期锁定可见态**：AppKit 拖窗会引发 WebKit `:hover` 抖动并重建模糊层导致闪烁，须加 `translateZ(0)` 并在 `mousedown` 至 `mouseup/buttons===0` 期间锁态。 · `bd7dde0` · `Seen 2× (2026-12-18)`
