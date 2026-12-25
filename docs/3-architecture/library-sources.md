# 资源库数据源：文件与笔记

> 本文件定义数据源扩展点（`plugins/library` · `ctx.librarySources`）及其数据源：「文件」的交付产物与收到的附件、「笔记」的本地笔记库（`plugins/vault`）。
> 地址语法见 [`whale://` 应用内资源定位协议](whale-uri.md)；界面见 [对话与视图交互契约](../2-design/conversation-and-views.md#5-文件笔记与记忆视图)。

---

## 1. 数据源扩展点（`ctx.librarySources`）

- **登记**：插件调用 `register({ id, title, section, root?, list(dir), read(path), search(query) })`（方法可为异步），返回撤销函数。`section` 决定显示在哪个一级视图：`files`（工作的输入与产出）或 `notes`（笔记库）。`id` 只允许 `artifacts`、`attachments` 与 `vault:<name>`，不放开为任意来源名。
- **只读约定**：数据源只提供浏览与读取，不提供写入；「记忆」与「交付产物」有编辑等专门能力，不经此扩展点。
- **宿主路由**（Gateway 侧同名 `/gateway/library/*`，需工作密钥）：

| 路由 | 返回 |
|---|---|
| `GET /whale/library/sources` | `{ sources: [{ id, title, section, root? }] }` |
| `GET /whale/library/list?source=&dir=` | 一层目录：`[{ name, path, kind: dir\|file, size?, mtime }]`，文件夹在前 |
| `GET /whale/library/read?source=&path=` | 文本 `{ kind: 'text', content }`、图片 `{ kind: 'image', dataUrl }` 或其他 `{ kind: 'other' }`，均带 `path / absPath / size / mtime` |
| `GET /whale/library/search?q=&source?` | 按文件名包含匹配的文件，带 `source` 与 `absPath` |

- **错误**：越界或非法路径 400、不存在 404、超出大小 413，原因原文返回。

## 2. 目录型数据源（`lib/directory-source.mjs`）

- **只在根目录内**：每个路径解析为真实位置后必须落在根目录之内，`..` 与指向根外的符号链接一律拒绝。
- **跳过隐藏项**：以 `.` 开头的文件与文件夹（含 `.obsidian/`、`.trash/`）不列出、不可读、不参与查找。
- **大小上限**：文本 1 MB，图片 10 MB。
- **查找不建索引**：广度优先遍历，最多扫描 5000 项、返回 20 条；只在用户输入 `@` 时触发。

## 3. 「文件」的数据源

- **共同字段**：文件条目为 `{ name, path, kind: 'file', type: image|text|other, size, mtime, absPath, excerpt?, title?, origin: received|delivered, addedAt }`；`excerpt` 为文本文件开头约 240 字，供卡片预览。读取结果另带 `origins`（来源记录）。分类与上限由 `lib/file-preview.mjs` 统一。
- **交付产物 `artifacts`**（`plugins/goal` 登记，`lib/artifact-source.mjs`）：已登记且文件仍存在的交付记录，附所属目标；`origins` 为交付时间、目标与交付消息的位置 `{ sessionId, seq }`——打开详情时沿 `HEAD` 会话链找到返回该 `artifact_id` 的交付工具结果（`lib/head-chain.mjs`），即对话里「已交付」那条消息，不另存。
- **收到的附件 `attachments`**（`plugins/attachment-library`）：沿 `HEAD` 会话链投影，不另存清单。取 `source.kind` 为用户的消息里的附件引用，每发一次一项（id 为 `<sessionId>~<seq>~<消息内序号>`），带当次文件名与一条 `origin`（时间、前置 `whale:inbound` 标记给出的通道、`{ sessionId, seq }`）。`dsh` 按内容只存一份，同一文件的多次发送指向同一只读副本；解析不到的引用跳过并记警告。按发送时间倒序。

## 4. 外部笔记库（`plugins/vault`）

- **配置**：插件自身的 profile 配置 `vaults: [{ name, path, writable }]`，经 `dsh` 配置编辑器改写；配置变化时插件随之重载。存储为列表，界面与告知她的信息只用第一项。只有设置页的 `POST /whale/vault`（Gateway `/gateway/vault`）能改它，保存前先在磁盘上核对目录；她没有改动挂载的工具。
- **核对**：路径须为绝对路径且是已存在的文件夹；`writable` 为库内子目录（不可含 `..` 或隐藏段），挂载时自动创建，并核对其真实位置仍在库内。
- **数据源**：挂载成功即以 `vault:<name>` 登记一个目录型数据源（`section: notes`）。
- **告知她**（agent 侧 `plugins/vault/agent.mjs`，仅 `whale` preset 挂载）：以 `<system-reminder kind="whale:vault">` 注入库名、路径与可写目录；只在用户改挂载时变化。取消挂载后注入「已不再挂载」。
- **可写目录是约定**：App 默认以 `DSH_PERMISSION_MODE=workspace-write` 启动 `dsh`（可通过 `WHALE_PERMISSION_MODE` 覆盖）。插件将 `writable` 目录登记为当前会话的可写根（变更时替换旧登记），以便沙箱模式立即生效。权限模型的进一步收紧见 [ROADMAP](../ROADMAP.md)。
