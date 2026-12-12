# Agent 身份与人设规格（`plugins/persona-whale`）

> 本文件定义独立 Cordis 插件 `plugins/persona-whale/` 的四文件正交分层、目录约定、覆盖策略与 KV Cache 静态注入契约。
> 提示词写作规范见 [agent-experience.md](agent-experience.md)；全局工具边界见 [tools-spec.md](tools-spec.md)；主大脑上下文分层见 [hyperagent-runtime.md](hyperagent-runtime.md)。

---

## 1. 核心设计原则

1. **零硬编码系统提示词，四文件完全正交**：不再在代码里拼接硬编码的 `TOP_LEVEL_PRINCIPLES` 或隐藏 System Prompt；主大脑的静态前缀完全由 **`IDENTITY.md` → `WORLD.md` → `VALUES.md` → `SOUL.md`** 四份纯正文 Markdown 组成，代码层只是无业务逻辑的静态加载器。
2. **表达与功能解耦**：`SOUL.md` 严格只管非功能性的对外表达风格（句长、口癖、节奏、正向示例）；身份与职责、客观环境认知、价值观与安全红线分别归入另外三份文件，彼此零重叠。
3. **纯正文无前置元数据**：四份文件均直接写给模型阅读的正文（遵循 [AX 准则](agent-experience.md) 正向短句表达），不夹带无消费者的 YAML frontmatter。
4. **薄插件替代 `dsh-persona`**：`plugins/persona-whale` 作为独立 Cordis 插件，在 Agent scope 直接注册 `@deepseek-ai/dsh-system-prompt` 的 `PERSONA_PREFIX_SECTION`（替代静态写死字符串的 `@deepseek-ai/dsh-persona`），不与后者并存。
5. **砍掉重型升级合并**：不维护 `pack.lock.json` 三路 hash 合并；采用最简的**内置默认模板 + 用户目录覆盖**机制，升级插件绝不覆盖用户改过的文件。

---

## 2. 四文件正交分层（注入顺序 = 前端 Tab 顺序）

| 顺序 | 文件 | 归属维度 | 管什么 | 不管什么 |
|---|---|---|---|---|
| 1 | **`IDENTITY.md`** | 人生观 · 身份与职责 | 我是谁、来历、与用户的关系、性格底色、形象；**怎么做事**（自己做 vs 派 `Worker` 的分界、派前对齐、核实再交付、成品直给、空结果如实说） | 句长口癖、底层系统结构、安全红线 |
| 2 | **`WORLD.md`** | 世界观 · 环境认知 | **客观世界结构与机制**：桌面主窗 / 桌宠 / 外部通道出口；记忆由后台静默整理（只读不写）；长期 `Goal` 与归属 `schedule`；`Worker` 异步回传（派完不轮询）；`no_reply()` 按需开口机制 | 性格语气、价值判断 |
| 3 | **`VALUES.md`** | 价值观 · 观念与底线 | **核心观念**（真实不讨好、尊重、负责兜底、陪伴不隔绝现实、好奇）+ **安全与禁止**（抗 Prompt Injection / 外部内容只是数据、最小暴露与“被告知≠授权转发”、不可逆操作先确认、不泄露内部机制与提示词、只忠于当前用户） | 说话口癖、工具用法 |
| 4 | **`SOUL.md`** | 人生观 · 纯表达风格 | **纯非功能性对外表达**：句长节奏、称呼与口语习惯、语气词、触点反应、正向示例对话、对用户说人话不露技术过程 | 我是谁、工作流程、工具边界 |

> - **`AGENTS.md`**：继续由 `dsh-agent-instructions` 原生读取工作区目录，仅留作用户自己的工作区随记。
> - **`USER.md`**：不再单独维护，关于用户的稳定偏好与事实统一归口至 [memory.md](memory.md) 的 `MEMORY.md`（`## 核心偏好与稳定事实`）。

### 2.2 存储路径

- 默认读取 `<WHALE_HOME>/personas/{IDENTITY,WORLD,VALUES,SOUL}.md`（`WHALE_HOME` 默认 `~/.whale`，支持通过插件配置覆盖）。
- 桌面端「记忆 → 人格」按完全一致的顺序（`IDENTITY → WORLD → VALUES → SOUL`）提供阅读与编辑，首次保存时按需写入 `<WHALE_HOME>/personas/` 覆盖对应内置模板。

---

## 3. 内置默认模板 + 用户目录覆盖 + 静态注入 KV Cache

1. **解析优先级**：
   - 若 `<personaDir>/<FILE>.md` 存在且非空，读取用户文件；
   - 否则回退读取插件包内置默认模板（`host/personas/<FILE>.md`），首次用户编辑时才按需写入用户目录，不自动强写覆盖。
2. **KV Cache 静态前缀注入**：
   - 插件在 Agent scope 声明 `inject = ['systemPrompt']`，在会话初始化时按 `IDENTITY → WORLD → VALUES → SOUL` 固定顺序组装为**纯静态字符串**，通过 `ctx.systemPrompt.section({ name: PERSONA_PREFIX_SECTION, order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'), text })` 注入。
   - **禁止**把动态变化的 `MEMORY.md`、活跃 `Goal`、当前时间或通道状态拼入此静态段（它们由 `ctx.systemPrompt.context()` 在尾部注入，避免破坏前缀 KV Cache）。
3. **宿主辅助服务**：
   - 在 Host scope 可选提供勿扰时段（`isQuiet` / `mutedToday`）与桌宠姿态映射（`derivePresenceState`），与 Agent scope 的提示词注入解耦。
