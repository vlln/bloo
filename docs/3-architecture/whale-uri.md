# `whale://` 应用内资源定位协议

> 本文件定义应用内统一资源地址 `whale://` 的语法、类型清单、解析与安全边界，以及它在卡片、回复链接与 `@` 引用中的用法。
> 术语见 [术语表](../GLOSSARY.md)；卡片按钮语义见 [富交互卡片系统架构](rich-cards.md)；前端路由与 Gateway 契约见 [Client 与 Pet 桌面运行时](client-and-pet-runtime.md)。

---

## 1. 原则

- **只定义地址，不做路由框架**：`whale://` 是“应用内对象的稳定地址”与“引用的书写形式”，不承载动作或参数协议。
- **单一解析，单一跳转**：语法解析位于 `host/protocol/`，由 Gateway 与 App 共用；跳转只在 App 的一处统一实现。
- **地址用稳定 id，不用标题**：标题可改，地址不变。
- **兼容别名**：`app://` 视为 `whale://` 的别名，解析结果相同（存量 `CardRecord` 中的 `app://` 无需迁移）；新产出一律写 `whale://`。

## 2. 语法

```text
whale://<kind>[/<id>[/<sub>...]][#<anchor>]
```

- `kind` 为单数小写名词；`id` 与路径段按 URI 规则百分号编码；`anchor` 只用于类型自身定义的锚点。
- 无 `id` 时表示该类型的列表或视图本身（如 `whale://goal` 打开目标视图）。

## 3. 类型清单

| 地址 | App 跳转 | 模型侧解析（只读） |
|---|---|---|
| `whale://chat` | 切到对话视图 | — |
| `whale://chat/<sessionId>#seq:<n>` | 切到对话，滚动并高亮同一会话中 `seq` 不大于 `n` 的最后一条已加载消息（历史投影为每条消息附带来源 `{ sessionId, seq }`）；不在已加载范围时轻提示「这条消息不在最近的对话里」 | `history_read(ref="<sessionId>#seq:<n>")` |
| `whale://feed[/<entryId>]` | 动态视图 / 定位到该条动态 | — |
| `whale://matter[/<id>]` | 事项视图 / 定位到该事项或项目 | `matter_get(id)` |
| `whale://goal[/<goalId>]` | （兼容别名）事项视图 / 对应项目或事项 | `goal_get(id)` / `matter_get(id)` |
| `whale://schedule[/<scheduleId>]` | （兼容别名）事项视图 / 对应周期事项 | `schedule_view(id)` / `matter_get(id)` |
| `whale://worker/<workerId>` | 后台视图并选中该执行器（详情含任务、结果与过程；宿主重启后仍可打开） | `worker_list` 中按 id 查看 |
| `whale://agent/<agentId>` | 后台视图并选中该 Agent（`head` 为主助手，系统 Agent 用其登记 `id`，如 `memory`） | — |
| `whale://files[/<source>/<id>]` | 文件视图 / 该文件详情（`source` ∈ `artifacts` / `attachments`） | 不经 `whale://`；`@` 时写本地路径，见 §5 |
| `whale://notes/<库名>[/<路径>]` | 笔记视图 / 该笔记 | 同上 |
| `whale://memory[/<路径>]` | 记忆视图 / 该记忆文件（缺省为 `MEMORY.md`） | 同上 |
| `whale://skill/<name>` | 设置 → 能力与安全 → 技能 | 不经 `whale://`；`@` 时写 `SKILL.md` 绝对路径，见 §5 |
| `whale://settings[/<category>[/<item>]]` | 设置对应分类与项（`category` ∈ `appearance` / `channels` / `capabilities`；`settings/model` 打开模型与授权） | — |

- **文件来源**（`<source>`）：`artifacts`（`<id>` 为 `artifact_id`）与 `attachments`（`<id>` 为附件的 `attachmentId`）；笔记以库名寻址，记忆以记忆库根下的相对路径寻址（如 `notes/2026-12-03.md`）。数据源规则见 [资源库数据源](library-sources.md)。
- 旧地址 `whale://library/...` 已停用，不再解析。

## 4. 解析与安全

- **路径越界禁止**：`library` 的路径段解码后只能落在已登记来源的根目录之内；含 `..`、绝对路径或符号链接越界的地址一律拒绝。`whale://` 不能成为访问任意本机文件的入口。
- **无法解析即失败**：未知类型、对象不存在或越界时，以瞬时轻提示告知“找不到了”（提示出口见 [界面信息架构](../1-requirements/interface-and-experience.md#6-用户提示三出口准则)）；不回退为本地路径或外链打开。
- **模型侧工具容错**：接收对象 id 的工具（`goal_*`、`schedule_*`、`worker_*`、`history_read`）同时接受对应的 `whale://` 地址，按 [AX 准则](agent-experience.md) 的前缀容错处理，不为此新增工具。

## 5. 在消息中的书写形式

- **主助手回复与卡片**：Markdown 链接 `[标题](whale://…)` 与卡片 `open` 按钮的 `target` 均可使用；App 将其渲染为应用内跳转。
- **用户 `@` 引用**：发送时内联序列化为 `@[标题](<句柄>)`，不额外注入对象快照。**链接目标写模型能直接使用的句柄**：
  - 工具域对象（目标、定时、执行器、对话锚点）写 `whale://` 地址，主助手按 §3 的模型侧解析查看；
  - 文件类条目（记忆文件、产物、外部笔记库文件）与技能（其 `SKILL.md`）写本地绝对路径，主助手直接用文件工具读取；没有文件的虚拟技能退回纯文本 `@名称`；
  - App 内点开本地路径：已登记产物进只读预览，已加载技能按名称进只读技能预览（`GET /gateway/skills/read?name=` 只返回已加载技能的 `SKILL.md` 正文，不接受任意路径），记忆文件跳到记忆视图对应条目、笔记跳到笔记视图，其余交给系统默认程序；
  - 句柄含空白或括号时按 CommonMark 写成 `@[标题](<句柄>)`，渲染端两种写法都识别。
- **`whale://` 只在 App 内可点**：DSH 后台等外部界面不认识该协议，其中的 `whale://` 链接点击无效；系统级协议注册（deep link）留待 M4。
- **同一产物的两种地址各有用途**：本地路径供模型读取；`whale://files/artifacts/<artifact_id>` 供应用内定位到具体交付记录（同一文件可能多次交付）。
- **外部通道降级**：飞书等外部通道只保留链接标题文本，去除 `whale://` 地址与按钮。
