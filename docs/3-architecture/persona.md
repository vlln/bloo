# Agent 身份与人设规格（`plugins/persona`）

> 本文件定义独立 Cordis 插件 `plugins/persona/` 的文件边界、目录约定、覆盖策略与 KV Cache 静态注入契约。
> 提示词写作规范见 [agent-experience.md](agent-experience.md)；全局工具边界见 [tools-spec.md](tools-spec.md)；主大脑上下文分层见 [hyperagent-runtime.md](hyperagent-runtime.md)。

---

## 1. 核心设计原则

1. **人设与功能解耦**：人设只回答“**她是谁**（角色）”与“**她怎么说话**（语言风格）”，工具细则、记忆流程与产品边界由各自领域插件承载。
2. **两条硬规则**：
   - **事实与办事优先**：语气可以简短带性格，回答始终以准确、核实、把事办完为前提。
   - **性格稳定一致**：记忆随相处而增，她的底线与说话风格保持一致。
3. **纯正文无前置元数据**：`IDENTITY.md` 与 `SOUL.md` 直接写给模型阅读的正文（遵循 [AX 准则](agent-experience.md) 正向短句表达），不夹带无消费者的 YAML frontmatter。
4. **薄插件替代 `dsh-persona`**：`plugins/persona` 作为独立 Cordis 插件，在 Agent scope 直接注册 `@deepseek-ai/dsh-system-prompt` 的 `PERSONA_PREFIX_SECTION`（替代静态写死字符串的 `@deepseek-ai/dsh-persona`），不与后者并存。
5. **砍掉重型升级合并**：不维护 `pack.lock.json` 三路 hash 合并；采用最简的**内置默认模板 + 用户目录覆盖**机制，升级插件绝不覆盖用户改过的文件。

---

## 2. 文件与目录边界

### 2.1 双文件分层（统一命名，废弃 `CHARACTER.md` / `VOICE.md` 双套名）

| 文件 | 归属层 | 管什么 | 不管什么 |
|---|---|---|---|
| **`IDENTITY.md`** | 角色层（她是谁） | 身份、来历、性格、与用户的关系、底线、形象 | 句子长短、口癖、语气词、工具用法 |
| **`SOUL.md`** | 语言层（她怎么说话） | 句子长度、自称与称呼、节奏、口癖、正向示例对话 | 她是谁、她的底线、工具用法 |

> - **`AGENTS.md`**：继续由 `dsh-agent-instructions` 原生读取工作区目录，仅留作用户自己的工作区随记。
> - **`USER.md`**：不再单独维护，关于用户的稳定偏好与事实统一归口至 [memory.md](memory.md) 的 `MEMORY.md`（`## 核心偏好与稳定事实`）。

### 2.2 存储路径

- 默认读取 `<DSH_HOME>/persona/IDENTITY.md` 与 `SOUL.md`（支持通过插件配置覆盖）。

---

## 3. 内置默认模板 + 用户目录覆盖 + 静态注入 KV Cache

1. **解析优先级**：
   - 若 `<personaDir>/IDENTITY.md`（或 `SOUL.md`）存在且非空，读取用户文件；
   - 否则回退读取插件包内置默认模板（首次用户编辑时才按需拷贝到用户目录，不自动强写覆盖）。
2. **KV Cache 静态前缀注入**：
   - 插件在 Agent scope 声明 `inject = ['systemPrompt']`，在会话初始化时将 `IDENTITY.md` + `SOUL.md` + 3 条全局顶层原则组装为**静态字符串**，通过 `ctx.systemPrompt.section({ name: PERSONA_PREFIX_SECTION, order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'), text })` 注入。
   - **禁止**把动态变化的 `MEMORY.md`、活跃 `Goal`、当前时间或通道状态拼入此静态段（它们由 `ctx.systemPrompt.context()` 在尾部注入，避免破坏前缀 KV Cache）。
3. **宿主辅助服务**：
   - 在 Host scope 可选提供勿扰时段（`isQuiet` / `mutedToday`）与桌宠姿态映射（`derivePresenceState`），与 Agent scope 的提示词注入解耦。
