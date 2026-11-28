# 测试体系规范（Testing Strategy）

> 本文件是 `whale-girl-bot` 自动化测试分层的唯一权威规范。重点定义各层的**覆盖边界**与**严禁反模式**，不预先硬约束运行耗时。

---

## 1. 核心原则

1. **测行为与契约，不测实现字面量**：测试验证的是系统对外契约与真实协作结果，而非源码/配置文件的文本正则。
2. **零“已知失败”**：主门禁套件（`test:unit`、`test:integration`、`test:e2e` 及 `app` SSR 测试）必须 100% 绿色通过；禁止长期保留依赖本机时区、写死当前日期或已废弃 0.x 功能的坏用例。
3. **数据与环境完全隔离**：所有测试必须使用临时目录（`mkdtempSync`），严禁读写用户真实 `~/.whale-girl` 或 `~/.dsh`。

---

## 2. 四层测试职责与禁止边界

| 层级 | 目录与命令 | 应该覆盖什么（测什么） | 严禁覆盖什么（反模式） |
|---|---|---|---|
| **1. 单元测试（Unit）** | `tests/unit/`<br>`npm run test:unit` | **纯逻辑、状态机与不变量**：`head` 换窗判定与串行锁、`routines` 单飞/并发/超时、`goal` 2 态/1 层嵌套/级联清理、`memory` 行数上限与原子读写、`gateway` 单出口路由真值表与 SSE 过滤、内置 `Worker` 状态流转、前端纯状态逻辑（`app/*.test.mjs`）。 | - **严禁用 Mock 伪造 `dsh` SDK 去测插件能否在宿主挂载/调用**<br>- 严禁正则匹配源码或 YAML 配置文件字面量<br>- 严禁依赖真实当前日期（未注入 `now`）、本机时区或本机路径 |
| **2. 真宿主集成测试（Integration）** | `tests/integration/`<br>`npm run test:integration` | **插件与真实 `dsh` Cordis 底座及跨插件协作**（必须跑真 `dsh` 容器，禁 Mock SDK）：<br>- 插件真实激活（0 pending、0 strict `inject`、0 `dsh-tools` schema / `sp.context` 报错）<br>- `preset-whale` 真实实例化：默认预设为 `whale`、工具集合精确匹配、用户覆盖 `IDENTITY.md` / `SOUL.md` / `MEMORY.md` 真实进入提示词<br>- 跨插件真闭环（时间压缩或直接触发）：`head/rotated` 重绑 `dsh-schedule`、`goal done` 删定时、内置 `Worker` 完成发 `worker/completed`、`approval/request` 回调决议 | - 不重复穷举 Unit 已测过的纯算法/参数校验分支<br>- 不起 Tauri GUI 窗口，不测视觉样式 |
| **3. 真全栈 E2E（E2E）** | `tests/e2e/`<br>`npm run test:e2e` | **用户视角的三进程真实链路**（隔离 `Whale Girl.app`：Tauri + `dsh` + `Gateway`）：<br>- 冷启动就绪 → `HEAD` 会话自动创建、挂载工作区并置顶，且 `agentPreset === 'whale'`<br>- `/gateway/history` 从 `dsh_head` 单一数据源投影，无 `.gateway-timeline.jsonl`<br>- 桌宠轻交互（`pet` / `poke`）唤醒 Agent 且对话历史零污染<br>- 跨进程 `channel_*`、`/gateway/status`、`/gateway/approval/:id` 与单出口零复读<br>- `host.log` 与 `gateway.log` 零错误、零 pending 插件警告 | - **严禁在 E2E 中做静态配置文件文本 grep/正则检查**<br>- 无 API Key 的 E2E 不测模型自然语言输出质量 |
| **4. LLM 行为评测（Eval，按需）** | `tests/eval/`<br>`npm run test:eval` | **依赖真实模型推理的质量行为**（固定对话样本 Golden Fixtures）：<br>- `memory:capture` / `memory:semantic`：提取关键偏好、过滤临时噪音、冲突合并且 `< 300` 行<br>- `no_reply()` 防打扰收口<br>- 复杂任务合理委派 `worker_spawn` / `goal_*` / `schedule_*` | - 不测底层基础设施（端口/鉴权/文件锁）<br>- 不做脆弱的逐字精确匹配，只做结构化行为断言 |

---

## 3. 验收口径

- **日常代码改动**：`npm run test:unit` + `npm run test:integration` + 前端改动加跑 `(cd app && npm run build && node --test *.test.mjs)`。
- **涉及挂载契约、Gateway 路由、Tauri 编排或发版前**：额外必跑 `npm run test:e2e`。
- **调整 Memory / Persona Prompt 时**：按需运行 `npm run test:eval`（需配置模型 API Key）。
