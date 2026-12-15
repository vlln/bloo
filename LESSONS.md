# 错题本（Lessons Learned）

> 本文件是进化慢环的轻量缓冲层，记录反复出现或高代价的跨会话教训。
> - **格式**：`规则一句话` · 事故 commit · `Seen N× (日期)`
> - **三振晋升**：同一类教训在 **3 个及以上不同日期** 复发（`Seen 3×`），必须下沉进 `scripts/check-arch.mjs`（`npm run check`）或自动化契约测试，然后从本文件划掉。
> - **定期消融**：每个 Milestone 收尾运行 `npm run review:churn` 复盘返工热点，并审计本表——连续两个 Milestone 未再触发或基座模型已不再犯的软规则直接删除。

---

- **禁止往 `host/package.json` 的 `optionalDependencies` 塞重型/需编译传递依赖（如 `@larksuiteoapi/node-sdk` / `protobufjs`）**：飞书 SDK 由 `scripts/vendor-lark-sdk.mjs` 打入 gateway vendor；若写入 `optionalDependencies`，`dsh plugin add` 在离线/pnpm 10 workspace 环境下会卡死启动。 · `7aaa143` · `Seen 1× (2026-12-08)`
- **新增静默原语或只读枚举工具时，同步核对 `host/cordis.patch.yml` 的 `repeat-tool-reminder` exclude 列表**：防止重复工具提醒中间件在 `no_reply()` 或只读列表调用后触发多余重试。 · `48b82a1` · `Seen 1× (2026-12-06)`
- **Flex 行内展示前缀图标 SVG 配可截断文字时，图标必须显式加 `shrink-0`**：否则长文本溢出时会把前缀图标压扁成 3–4px 圆点。 · `aa51c6f` · `Seen 1× (2026-12-08)`
- **新交互面必须直接复用统一通道契约（入站 `head.noteInbound(gw-<ch>:...)` + 纯用户原话，出站 `channel_send`）**：严禁自造 `<system-reminder>` 旁路、专用回复工具或正则剥离，否则会同时导致裸气泡泄露与历史折叠断裂。 · `3920f94` / `589b3a2` · `Seen 1× (2026-12-09)`
- **Context 注入只传纯事实增量、严禁混入指令句，且必用 `agent/pre-step` 集成测试锁住 `registerContextInjector` 签名（`kind` / `read`）**：传错参数名会静默退化为 no-op，混入指令句则会造成重复与难以维护。 · `d9cd554` / `080bc50` · `Seen 1× (2026-12-09)`
- **React 组件的所有 Hook（`useState`/`useEffect`/`useMemo`/`useRef`）必须写在任何提前 `return` 之前**：`App.tsx` 与 `RichCard.tsx` 均因在提前返回后挂 Hook 导致状态切换时 React #310 整页白屏（SSR 单次渲染测不出，须靠静态断言或状态切换测试守卫）。 · `6b71a6d` · `Seen 2× (2026-12-10)`
- **`dsh` 跨版本升级必须同批核对路由 `auth` 默认策略、`engines.dsh` 与 `webserver/entry-url` 签发时序**：`dsh 0.3` 将未声明路由收紧为 `auth: 'required'`，且 token 插件晚于首轮 `publish()` 挂载需补刷，否则新用户首启 401 或后台控制台要求重登。 · `7c2d074` / `0a3a1d9` / `63b101b` · `Seen 1× (2026-12-14)`
- **新视图接入数据流必须走 `<ViewStateGate>`，且悬浮 `TopBar` 下禁止在内容区顶部另画状态胶囊**：禁止写 `if (!connected) return` 导致断连时永久卡在「正在加载…」，并确保全局离线出口唯一、不与顶栏撞车。 · `2292df3` · `Seen 1× (2026-12-14)`
- **macOS Tauri WKWebView 禁止全局开启 `-webkit-font-smoothing: antialiased`**：会关掉 CoreText 对苹方中文的原生笔画加粗，导致正文汉字发虚偏细。 · `fa03226` · `Seen 1× (2026-12-14)`
- **新增或修改 UI 必过「壳层冷静、表达有温度」与「删词 + 色差优先」**：① 删词后无歧义就删；② 用三阶色差（panel < canvas < surface）自然分层，普通卡片不画外边框，暗色以中性炭黑为基准（`#171718` < `#1e1e1e` < `#2c2c2e`），浅色 hover 轻于画布灰（`2.2%`）防挖空；③ 系统壳用客观名词、数据槽位单槽单值，表达层保留人格温度；④ 同屏不重复标题/身份，图片出缩略图，源码默认折叠。 · `fa6db85` / `8482fce` · `Seen 3× (2026-12-15)`
- **交互与控件纪律（按钮唯一主轨 + 状态点语义唯一 + 展开头部钉死）**：① 全仓主提交按钮唯一用实心 `primary`，高频公认符号（`+`/`↗`/`×`/`↻`/登入）用 `IconAction`，破坏性操作用 `destructive` 文字胶囊；② 状态点只属实时连接/运行态且全态稳定显示，静态配置值不挂点；③ 动态显隐边框必常驻 `border` + `border-transparent` 防 `currentColor` 闪黑；④ 展开/折叠必须钉死头部（滚动 `ResizeObserver` 仅监听容器本身，含折叠区的弹窗顶对齐不垂直居中）。 · `326c435` / `351be0d` · `Seen 2× (2026-12-15)`
- **`ctx.whaleHttp` 传入的 `readBody` 实为 `readJsonBody`（直接返回已解析对象）**：严禁对返回值二次 `JSON.parse()`，且单测必须按真实对象契约构造 `readBody`，禁止 mock 成返回 JSON 字符串制造假绿。 · `351be0d` · `Seen 1× (2026-12-15)`
