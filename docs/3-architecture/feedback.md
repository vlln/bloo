# 轨迹感知反馈地基架构（Feedback Foundation）

> **核心定位**：Agent Harness 的大多数缺陷（工具选错、参数理解偏、提示词失效、上下文丢失、死循环、沉默卡死）不抛崩溃堆栈，全部藏在执行轨迹中。本模块提供**确定性采集、三层证据分级、硬脱敏、标准信封与可替换投递**的稳定地基；未来接入的「反思 Harness Skill / 后台 Agent」在此地基之上负责**本地根因分析与脱敏压缩**，而非盲目代发原始日志。

## 1. 设计边界

- **插件化隔离**：落地为独立 Cordis 插件 `host/plugins/feedback/` 并经 `cordis.patch.yml` 装配，严禁向 `host/life.mjs` 新增代码。
- **地基零 LLM 依赖**：采集、轨迹抽取、脱敏、信封序列化与 Markdown 渲染全部为确定性代码，离线/模型不可用/网关报错时仍可工作。
- **用户知情权底线**：任何包含用户数据的包在离开本机前必须**可预览、可删改、需显式确认**；严禁后台静默向外部仓库提单。

## 2. 三层证据模型（`FeedbackBundle v1`）

反馈包统一采用 `schemaVersion: "feedback.v1"`，由调用方按需选择证据层级（向下包含）：

| 层级 | 名称 | 默认 | 采集内容 | 典型排查目标 |
|---|---|---|---|---|
| **Tier 0** | 运行态诊断 | 必带 | `appVersion`、`os`、`arch`、当前路由/错误码、脱敏 [System Manifest](system-manifest.md) 摘要、host/gateway 最近错误级日志 | 崩溃、白屏、离线、授权/连接失败 |
| **Tier 1** | 结构化轨迹骨架 | 默认勾选 | 最近 `N` 个 turn 的行为骨架：`turn/start → tool_call(name, argKeys, durationMs, ok/errorCode) → compaction/wakeup → turn/end` 与 token 水位；**不含对话正文**（正文仅保留 `<text len=…>` 占位） | 工具调用异常、死循环、超时、调度/状态机 bug |
| **Tier 2** | 完整轨迹切片 | 显式勾选 | 最近 `K` 轮或指定锚点消息前后窗口的完整对话、工具入参/出参及系统注入事件；经确定性脱敏后交用户预览与手工删改 | Prompt 失效、人设跑偏、工具描述歧义、语义理解缺陷 |

### 信封顶层结构

```ts
interface FeedbackBundleV1 {
  schemaVersion: 'feedback.v1'
  createdAt: string                 // ISO-8601
  tier: 0 | 1 | 2
  meta: {
    appVersion: string
    os: string
    arch: string
    route?: string
    errorCode?: string
  }
  userNote?: string                 // 用户补充现象或期望行为
  diagnostics: {
    manifestSummary: Record<string, unknown>
    recentErrors: Array<{ ts?: string; source: 'host' | 'gateway'; message: string }>
  }
  trajectory?: {
    mode: 'structural' | 'slice'
    sessionId?: string              // 哈希化标识，非原始绝对路径
    turns: Array<Record<string, unknown>>
  }
}
```

## 3. 确定性脱敏契约

脱敏器必须抽离为无副作用纯函数 `redactFeedbackBundle(raw)`，由单元测试强制守卫零泄露：

1. **路径脱敏**：所有 `$HOME` / `$WHALE_HOME` / 用户名绝对路径统一替换为 `~` 或 `<WHALE_HOME>`。
2. **凭据脱敏**：正则擦除常见 API Key、Bearer Token、Cookie、Feishu App Secret、Webhook Secret 与内联凭据字段，替换为 `<REDACTED>`。
3. **层级硬隔离**：当 `tier <= 1` 时，数据结构层绝不允许出现原始对话文本字段（不是事后正则替换，而是从源头不抽取正文）。

## 4. 接口与 System Manifest 集成

- **采集接口**：`POST /gateway/feedback/bundle`
  - 入参：`{ tier: 0 | 1 | 2, turns?: number, anchorMsgId?: string, route?: string, errorCode?: string, userNote?: string }`
  - 出参：`{ bundle: FeedbackBundleV1, markdown: string }`（`markdown` 为可直接粘贴到 Issue 的人类可读摘要，`bundle` 可导出为 `.json` 回流做回归/Eval 用例）。
- **System Manifest 自述**：在 `host/plugins/feedback/index.mjs` 注册 `feedback` topic，暴露地基能力与当前配置的投递目标，供未来的反思 Skill / Agent 通过 `self_inspect("feedback")` 发现。

## 5. 投递层与前端入口

- **可替换投递（默认零外部依赖）**：
  - 必选默认通道：**复制 Markdown 摘要** + **导出 `feedback-bundle.json`**；
  - 可选配置通道：当配置 `issueUrl`（如 GitHub / 内网 Issue 地址）时，支持一键打开预填摘要的 New Issue 页面。
- **UI 入口（克制、不打扰）**：
  1. 设置页底部：「反馈问题」入口；
  2. `<ViewStateGate>` 异常错误卡片：次级按钮「反馈 / 复制诊断」；
  3. （可选）对话消息更多操作：「反馈这一轮」（直接以该消息为锚点预填 Tier 1/2 窗口）。
- **交互底线**：打开简洁预览弹窗，用户勾选层级（Tier 0/1/2），直接审阅/编辑脱敏后的内容后再复制、导出或跳转提交。

## 6. 本地轨迹反思闭环（已落地）

按需触发的反思闭环通过 `host/plugins/feedback/agent.mjs` 与内置技能 `host/skills/feedback-reflect/SKILL.md` 挂接在上述地基之上（零常驻后台 Token 开销）：

1. **本地读脱敏轨迹（`feedback_inspect`）**：Agent 调用 `feedback_inspect` 读取 `FeedbackBundle`（默认 Tier 1 骨架；排查提示词或语义误解时显式传 Tier 2 脱敏切片），在本地归类「环境配置问题（`env_config`）」与「产品缺陷（`product_defect`）」。
2. **本地脱敏压缩（`buildEvalSeedCandidate` / `buildReflectionIssueDraft`）**：对产品缺陷，提炼简洁根因假设并构造对齐 [evals/cases/](../../evals/cases) 结构的最小脱敏 Eval 种子，所有字符串经纯函数硬脱敏。
3. **确认门控落盘（`feedback_propose`）**：调用 `ctx.approval.request` 向用户展示完整脱敏草案与 Eval 种子；**未批准或审批服务不可用时绝不写盘**。仅在用户返回 `allowed-once` 后原子写入 `<WHALE_HOME>/feedback/drafts/` 与 `<WHALE_HOME>/feedback/eval-seeds/`，供用户按需提交 Issue 或合入评测集。
