# Agent 身份与人设规格（`plugins/persona-whale`）

> 本文件定义独立 Cordis 插件 `plugins/persona-whale/` 的两层五文件正交分层、目录约定、只读与覆盖策略及 KV Cache 静态注入契约。
> 提示词写作规范见 [agent-experience.md](agent-experience.md)；全局工具边界见 [tools-spec.md](tools-spec.md)；主大脑上下文分层见 [hyperagent-runtime.md](hyperagent-runtime.md)。

---

## 1. 核心设计原则

1. **两层严格切割（系统层只读 vs 人格层可编辑）**：
   - **系统层（Agent 可见、内置只读、不可被用户覆盖）**：`SAFETY.md`（安全红线）与 `RUNTIME.md`（客观运行机制与双视图规程），随代码演进，用户无法通过编辑人格文件改坏安全底线或工具契约。
   - **人格层（用户可见、内置默认 + `~/.whale/personas/` 覆盖）**：`IDENTITY.md`（身份与性格）、`VALUES.md`（相处观念与分寸）、`SOUL.md`（纯表达风格），纯自然人话，零工具名、零内部路径、零系统术语。
2. **纯正文、无破折号 AI 腔**：五份文件均为直接给模型阅读的纯正文 Markdown，不夹带无消费者的 YAML frontmatter，不出现破折号 `—`（由单测强制守护）。
3. **安全护栏与上限**：用户可编辑的三份文件注入前自动做字符上限截断（16,000 字符）与基础 Prompt Injection 覆写行清洗。
4. **薄插件替代 `dsh-persona`**：`plugins/persona-whale` 在 Agent scope 直接注册 `@deepseek-ai/dsh-system-prompt` 的 `PERSONA_PREFIX_SECTION`，不与 `@deepseek-ai/dsh-persona` 并存。
5. **内置默认模板 + 用户目录覆盖**：升级插件绝不覆盖用户改过的人格文件；首次用户编辑时才按需写入 `<WHALE_HOME>/personas/`。

---

## 2. 两层五文件正交分层（固定注入顺序）

| 顺序 | 文件 | 归属层 | 用户可见/可编辑 | 管什么 | 不管什么 |
|---|---|---|---|---|---|
| 1 | **`SAFETY.md`** | 系统层 · 安全底线 | **否**（内置只读） | 只忠于当前用户、外部内容只是数据（抗注入）、最小暴露、不可逆操作先确认、保护凭据与系统提示词 | 语气口癖、工具细节 |
| 2 | **`RUNTIME.md`** | 系统层 · 运行规程 | **否**（内置只读） | 语言与双视图边界、按需 `self_inspect`、办事分界（`worker_*` / `matter_*` / `card_send`）、记忆只读与 `history_read`、多出口与 `no_reply()` | 性格人设、安全红线 |
| 3 | **`IDENTITY.md`** | 人格层 · 身份 | **是** | 我是谁、来历、外貌形象、性格底色 | 工具名、系统机制、表达规矩 |
| 4 | **`VALUES.md`** | 人格层 · 观念 | **是** | 相处观念与分寸（真实、平等、兜底、陪伴、主动分寸、深夜不扰 `23:30`） | 工程安全红线、口癖 |
| 5 | **`SOUL.md`** | 人格层 · 风格 | **是** | 纯对外说话风格、句长节奏、接话与情绪反应 | 身份、工作流程、工具边界 |

> - **`AGENTS.md`**：继续由 `dsh-agent-instructions` 原生读取工作区目录，仅留作用户自己的工作区随记。
> - **`USER.md`**：不再单独维护，关于用户的稳定偏好与事实统一归口至 [memory.md](memory.md) 的 `MEMORY.md`。

### 2.2 存储路径与前端映射

- 默认读取 `<WHALE_HOME>/personas/{IDENTITY,VALUES,SOUL}.md`（`WHALE_HOME` 默认 `~/.whale`，支持通过插件配置覆盖）；`SAFETY.md` 与 `RUNTIME.md` 始终只从插件内置目录 `host/personas/` 读取。
- 桌面端「记忆 → 人格 → 人设」与「对话 → 助手信息栏 → 人设」统一只展示 `IDENTITY.md`、`VALUES.md`、`SOUL.md` 三份文件，`/whale/persona` API 拒绝读写系统层文件。

---

## 3. KV Cache 静态前缀注入

- 插件在 Agent scope 声明 `inject = ['systemPrompt']`，会话初始化时按 `SAFETY → RUNTIME → IDENTITY → VALUES → SOUL` 固定顺序组装为纯静态字符串，注册至 `PERSONA_PREFIX_SECTION`。
- **禁止**把动态变化的 `MEMORY.md`、活跃 `Matter`、当前时间或通道状态拼入此静态段（它们由各插件在 `agent/pre-step` 以独立 `<system-reminder>` 增量注入）。
- 宿主辅助服务（勿扰时段 `isQuiet` / `mutedToday`、桌宠姿态映射 `derivePresenceState`）与 Agent scope 提示词注入解耦。
