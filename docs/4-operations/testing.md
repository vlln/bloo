# 测试体系规范（Testing Strategy）

> 本文件是 `whale-girl-bot` 自动化测试分层的唯一权威规范。重点定义各层的**覆盖边界**与**严禁反模式**，不预先硬约束运行耗时。

---

## 1. 核心原则

1. **测行为与契约，不测实现字面量**：测试验证的是系统对外契约与真实协作结果，而非源码/配置文件的文本正则。
2. **两类测试资产显式分层（反 Mock、防重构绑死）**：
   - **第一类 · Spec 契约与不变量（定海神针）**：从需求/架构 Spec 推导公开接口契约与核心不变量（如状态机真值表、可逆性、出站只投递到点名通道、零单向门），由人验收、与内部实现彻底解耦；只要 Spec 不变，重构实现时一字不改。
   - **第二类 · 边界与防粗心探针（表格驱动）**：覆盖空值、越界、跨日、并发竞态、路径穿越等边界；**强制收拢为紧凑的表格驱动数据表（`for (const tc of cases)`）**，禁止每修一个 Bug 就堆一个孤立的 `test_bug_xxx()` 导致测试腐烂。
   - **静态类型优先吃掉低级边界**：能靠 TypeScript 严格模式、联合类型或 Schema 校验在编译期让非法状态无法表达的，不写运行时单测重复兜底。
3. **零“已知失败”**：主门禁套件（`test:unit`、`test:integration`、`test:e2e` 及 `app` SSR 测试）必须 100% 绿色通过；禁止长期保留依赖本机时区、写死当前日期或已废弃 0.x 功能的坏用例。
4. **数据与环境完全隔离**：所有测试必须使用临时目录（`mkdtempSync`），严禁读写用户真实 `~/.whale-girl` 或 `~/.dsh`。
5. **胶水层禁止静默吞错**：跨模块或调用 DSH SDK 时，严禁用 `svc?.wrongMethod ? ... : []` 或无日志 `.catch(() => null)` 掩盖方法名/参数/锁契约错误；异常必须记录日志或显式上抛，确保测试阶段立刻暴露红灯。
6. **奥卡姆剃刀（每条测试必须有存在理由）**：对设计上没有出错可能性的代码、Mock 内部实现的同义重复测试、纯静态源码字面量扫描、或已被真实集成/E2E 链路覆盖的重复校验，不写也不保留；废弃业务模块必须连同旧代码与旧测试一起删除。

7. **观测通道权限（契约测试与守卫归属 L2）**：实现代码（L3）允许低成本推倒重写，但 **Spec 契约测试断言与静态架构守卫（`npm run check`）视同 L2 机制层**——严禁为了换取测试变绿而静默放宽断言、调高水位上限或删除边界检查。
8. **红转绿铁律与故障/长尾优先**：修复任何真实 Bug 或边缘缺陷时，**必须先写出能稳定复现失败的红灯测试并亲眼确认其失败（Red），再修改实现使其通过（Green）**；停止为新代码堆砌与实现同构的 mock 单元测试，新增测试预算优先投向**故障注入（损坏/截断状态文件）、断线重连幂等、并发竞态与长尾边界**。

---

## 2. 标准测试分层与禁止边界

| 层级 | 目录与命令 | 应该覆盖什么（测什么） | 严禁反模式（写错 / 无意义测试） |
|---|---|---|---|
| **0. 静态架构守卫（Arch Guardrails）** | `scripts/check-arch.mjs`<br>`npm run check` | **机器 100% 可判定的工程与架构不变量**（目标 `< 2s`）：四处版本号锁步、`host/package.json` 打包白名单与静态 `exports`、`host/life.mjs` 只减不增水位线、全仓文档相对链接、`app/` UI 静态守卫（`check-ui-guardrails.mjs`）。 | - 严禁为了绕过报错临时调高水位线或跳过检查<br>- 规则只靠自然语言提醒而不下沉到守卫脚本 |
| **1. 单元测试（Unit）** | `tests/unit/`<br>`npm run test:unit` | **单个模块内部逻辑、状态机、不变量与故障容错**：`head` 换窗判定、`routines` 单飞/并发/超时、`matter` 状态机与损坏恢复、`memory` 行数上限与原子读写、`gateway` 出站投递与幂等、`extensions-state` 篡改拦截、前端纯状态逻辑（`app/*.test.mjs`）。 | - **严禁用 Mock 伪造 `dsh` SDK 去测插件能否在宿主挂载/调用**<br>- **严禁先写实现再堆同义重复的 mock 假绿单测**<br>- 严禁正则匹配源码或 YAML 字面量<br>- 严禁依赖真实当前日期（未注入 `now`）、本机时区或本机路径 |
| **2. 集成测试（Integration）** | `tests/integration/`<br>`npm run test:integration` | **相互协作的真实模块之间的契约与交互**（加载真实 `dsh` Cordis 底座与已安装 SDK）：<br>- 插件真实激活（0 pending、0 strict `inject`、0 schema 报错）<br>- `memory ↔ 真实 sessionPersistence`（在写锁被持有状态下走只读 `open(id, 'read')` 读盘）<br>- `debug-http ↔ 真实 routines / goals / memory / head`（验证真实方法名、返回字段与账本更新）<br>- 跨插件真闭环：`head/rotated` 重绑 `dsh-schedule`、`goal done` 可逆暂停定时、`Goal.paths` 授权 `sandboxPolicy`、内置 `Worker` 完成发 `worker/completed`、`approval/request` 双向决议 | - **严禁手写假替身替代本可加载的真实 DSH SDK**<br>- **严禁通过测试专用传参走捷径绕过真实读写链路**（如传内存 `visibleContext` 绕过 `readVisibleContext`）<br>- 不重复穷举 Unit 已测过的纯算法分支 |
| **3. 端到端测试（E2E）** | `tests/e2e/`<br>`npm run test:e2e` | **用户视角的完整产品主流程**（隔离 `Whale Girl.app`：Tauri + `dsh` + `Gateway`）：<br>- 冷启动就绪 → `HEAD` 自动创建/置顶且 `agentPreset === 'whale'`<br>- 核心用户动作闭环与真实副作用：写入笔记/触发 Routine 验证账本增量、创建/完成 Goal 验证 `grantedPaths` 放行、发送/决断测试审批验证跨进程 `source === 'gateway'` 事件到达<br>- `/gateway/history` 从 `dsh_head` 投影、桌宠轻交互零污染、冷重启恢复同一 `HEAD` 且会话不锁死<br>- `host.log` 与 `gateway.log` 零错误、零 pending 插件警告 | - **严禁只做 HTTP 200 / `ok: true` 探活而不断言真实副作用与用户可见产物**<br>- 严禁做静态配置文件文本 grep 检查<br>- 无 API Key 的 E2E 不测模型自然语言质量；需要真实工具循环时（如主助手派出执行器）可接入按脚本应答的 OpenAI 兼容模型端点（`tests/e2e/scripted-model.mjs`）：只替换网络边界，`dsh`、SDK 与工具循环保持真实，脚本按请求内容而非调用次数应答<br>- **被测 `.app` 必须是仓库外的副本**（放在 `tmpdir()` 的真实路径下）：从 `target/` 启动时 Node 会从仓库的开发链接里找到缺失的运行时依赖，掩盖打包缺陷；路径经过符号链接（macOS `/var` → `/private/var`）时 Tauri 拒绝解析资源目录 |
| **4. 真实模型评测（Eval，按需）** | `tests/eval/`<br>`npm run test:eval` | **依赖真实模型推理的质量与格式契约**（需 API Key）：`memory:capture` / `memory:semantic` 的真实 JSON 输出与 `maxTokens` 预算、`no_reply()` 防打扰收口、复杂任务合理委派。 | - 不测底层基础设施（端口/鉴权/文件锁）<br>- 不做脆弱的逐字精确匹配，只做结构化行为断言 |

---

## 3. 改动 → 必补测试映射（防漏写）

每次提交代码前，按改动类型逐项核对，缺一不可：

| 改动类型 | 必须同步补齐/更新的测试 |
|---|---|
| 新增或修改纯逻辑 / 算法 / 状态机 | **Unit**（覆盖边界条件与异常分支） |
| 新增或修改跨模块胶水、DSH SDK 调用、HTTP 控制面动作 | **Integration**（连接真实协作模块，覆盖方法名、参数与返回结构） |
| 新增或修改跨进程路由、启动编排、用户可见主流程 | **E2E**（按用户动作走完闭环并断言最终状态/文件/事件） |
| 修复任意真实 Bug（含用户手工发现的缺陷） | **回归探针**：在对应最低有效层级（通常是 Integration / E2E 或同类边界数据表）新增一行**未修复前必红、修复后必绿**的用例；同类边界统一收拢进表格驱动数据表，不堆砌孤立 `test_bug_*` |
| 故障注入与长尾边界（损坏文件 / 断线重连 / 并发竞态） | **Fault / Integration**：注入真实截断/损坏 JSON、进程/SSE 断线重连、跨模块并发事件，验证不崩溃、不丢数据、幂等恢复 |
| 调整 Headless LLM Prompt / `maxTokens` / JSON 解析 | **Eval**（或真模型冒烟跑通一次真实调用） |

---

## 4. 有效测试自检清单（防写错、防无意义）

交付前对新增/修改的测试逐条确认：
1. **去掉本次修复代码，这条测试会失败吗？**（如果不会失败，说明测试是无效的或走捷径绕过了被测路径。）
2. **协作方是真实模块吗？**（Integration 中凡是 `node_modules/@deepseek-ai/` 已安装的包，必须加载真实包，不手写假对象。）
3. **断言验证的是最终副作用，还是只验了 HTTP 200？**（必须检查真实落盘、账本条数、跨进程事件 `source`、状态流转。）
4. **运行日志零报错吗？**（检查 `host.log`、`gateway.log` 及事件流中无未预期的 `error`。）

---

## 5. 验收命令

- **日常代码改动**：`npm run check` + `npm run test:unit` + `npm run test:integration`（前端改动加跑 `(cd app && npm run build && node --test *.test.mjs)`）。
- **涉及挂载契约、Gateway 路由、Debug 控制台、Tauri 编排或发版前**：额外必跑 `npm run test:e2e`。
- **移动端与加密中继双层 E2E**：
  - 无头移动视口 E2E（常驻 `npm run test:e2e`）：`tests/e2e/mobile-web.test.mjs`（配对、跨 Tab 分享、指纹、溢出与离线队列）与 `tests/e2e/mobile-adversarial.test.mjs`（坏口令恢复、加密媒体 `blob:` 解密、刷新持久化、在线 `4403` 吊销踢出）；故障注入探针见 `tests/unit/mobile-fault-metrology.test.mjs`。
  - 真机 Android WebView 全链路 E2E（连接 USB 真机时）：`npm run test:e2e:android`（`scripts/test-android-e2e.mjs`），通过 `adb reverse` + 真机 WebView CDP 驱动本地 `app/dist` 与临时 Relay/Gateway，端到端校验 `WindowInsets` 安全区、`bloo://pair` 深链、`ACTION_SEND` / `ACTION_PROCESS_TEXT` Intent、加密图片解密、公钥指纹、`BlooKeepaliveService` 前台服务、系统返回键与在线吊销（不依赖线上服务器）。
- **调整 Memory / Persona Prompt 或模型参数时**：运行 `npm run test:eval` 或真模型冒烟验证。
