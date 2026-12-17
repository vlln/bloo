# Gateway 与通道架构（`Gateway` & `Channel`）

> 本文件定义外部通道抽象（`ChannelAdapter`）、`Gateway` 解耦边界（`AgentBridge`）、入站来源标记与出站投递规则、本地 HTTP/SSE 协议、`ctx.approval` 审批透传与 `channel_*`（3 动作）工具规格。
> 主大脑内部运行时见 [HyperAgent 内部运行时架构](hyperagent-runtime.md)；全局工具索引见 [tools-spec.md](tools-spec.md)。

---

## 1. 通道定位与命名原则

- **`Channel` 只是传输面（I/O Transport Surface）**：桌面主窗口（`desktop`）、桌宠（`pet`）与飞书私聊（`feishu`）不是多个机器人，而是同一个 `HyperAgent` 的输入/输出表面。
- **统一语义命名（无类型前缀）**：通道 ID 直接使用 `desktop`、`pet`、`feishu`（以及未来的 `mobile` 等）；通道类型（`kind: 'local' | 'im'`）与能力作为结构化元数据挂在 `ChannelAdapter` 上，不塞进 ID 字符串。

### 1.1 身份与投影原则（2026-12-05 所有者裁决）

**Gateway 是管道，不是源头**。它不铸造任何身份、不产生任何语义内容——所有 id、所有消息、所有事件的源头都在别处，Gateway 只搬运。

- **消息身份的唯一铸造者是 dsh 会话日志**。客户端发送时的乐观气泡只持有纯本地的临时 id（`local-*`），该 id 永不离开前端内存、永不被 reaction/quote 引用；后端确认后返回正式身份，前端整条替换。拿不到正式身份 = 消息未进入日志 = 发送失败可见，**不存在兜底身份**（兜底 id 是假身份——它让失败静默，让引用悬空）。
- **正式身份是 URI 化的 `{sessionId, seq}`**，即 `whale://chat/<sessionId>#seq:<n>`（见 [whale-uri](whale-uri.md)）。session 内 seq 单调不可变，sessionId 限定作用域、支持压缩后回溯老会话；裸 message.id 是 session 作用域的内部细节，不作跨会话引用。前端的会话模型是 sessionless 连续流，跨缝寻址必须靠 URI，不靠任何单串 id。
- **反应（reaction）的真相在 attrs，不在 body，不在任何独立存储**。一次反应是注入会话流的一条 `<system-reminder kind="reaction" target="uref-..." emoji="😮" action="added|removed" actor="user|agent" channel="desktop|im:feishu">`（body 为空）；attrs 同时是机器可回放的结构和她完备的感知——模型读 XML 属性是母语级的，不需要第二遍人话表达。机器回放折叠事件链（add 设、remove 删、后者赢）即得状态；journal 已退役，gateway 只代理（pipe, not store），toggle 决策只能在宿主侧对流真相做出。**反应的身份是 (target, emoji, actor) 三元组**：她与他的反应在同一消息同一 emoji 上共存，任何 toggle 不跨 actor 线（2026-12-05 补——她获得贴表情能力时 actor 维度成为必要前提）。她的贴法复用 `channel_action react` + excerpt 寻址（与 `channel_send` 的 quote 同一机制），她永远不需要知道 URI 存在。**正交性规则（2026-12-05）**：`kind` 承载事件类型，`channel` attr 承载通信通道 id——`channel` 永远只表达通信通道，从不出现在 kind 值里（旧 `channel:reaction` / 散文 `channel:event` 形态已退役，流内旧事件由 COMPAT 分支继续解析）。**通道对称**：反应在结构上只有一个形态，桌面与飞书仅差 channel 字段；飞书 outbound 是双写——流注入是真相与她的记忆，native API 镜像只是平台呈现（best-effort，`removed` 不镜像——飞书删除 API 需要 reaction_id，而追踪它会重新引入第二状态，违背 pipe 哲学）。飞书 inbound 的 owner 反应由平台 webhook 直接报告终态，注入同构 reminder，无需 fold。修正前的错误认知存档：body/attrs「不重复」的原意是反冗余而非反结构化——正确规则是**角色分工**：attrs 是唯一真相，body 只在无法结构化时存在。
- **投影论（全局框架）**：dsh 会话日志是唯一真相源；gateway 内存态、journal、客户端水合态全部是投影。投影的正确性判据只有一条——**能否从真相重建**。凡「重启后消失」类 bug，第一嫌疑永远在投影管线（转写、水合、id 对齐），不在真相存储。

**反例存档（认责记录）**：2026-12-05 前 gateway 在传输层铸造 `envelope.id`——它是 gateway 作为纯前端演示产物时期的创始债务，后端接入后无人清算；由于各侧测试各自正确、唯独缺「live id == 回放 id」的跨缝断言，裂缝只在「重启+反应」组合下显形。在错误的因果层连环打补丁（先修持久化、再修水合，皆误诊）是本案例的流程教训：**投影类 bug 必须先定位到投影管线的哪一段，再动手**。

---

## 2. `Gateway` 解耦架构与 `ChannelAdapter` 接口

### 2.1 运行形态与代码解耦（支持未来独立 Relay Server）

- **单机默认部署（2 进程）**：Tauri 桌面壳进程（`desktop` + `pet`）+ `dsh` 宿主进程（内置挂载 `plugins/gateway`、飞书 Adapter 及各领域插件，零额外 IPC 进程）。
- **代码层严格解耦**：`Gateway` 模块只通过极薄的 **`AgentBridge`** 接口与 `HyperAgent` 交互（`sendInbound`、`onOutbound`、`resolveApproval`、`listHistory`），**不直接 import `plugins/matter`、`plugins/memory`、`plugins/worker` 或 `dsh` 内部状态**。未来如需将 `Gateway` 独立部署为远端 Relay Server（或主大脑迁至独立计算机），仅需将 `AgentBridge` 从进程内直连替换为 WebSocket/HTTP 传输实现即可。

### 2.2 `ChannelAdapter` 标准插件接口

内置表面（`desktop`、`pet`）与外部通道插件（`feishu` 及未来的 Telegram / `mobile` 等）统一实现同一接口向 `Gateway` 注册：

```ts
interface ChannelAdapter {
  readonly id: string                    // "desktop" | "pet" | "feishu"
  readonly kind: 'local' | 'im'
  readonly capabilities?: string[]       // 如 ['react', 'reply_to', 'attachments'] | ['cue']

  // 1. 在线状态（供 channel_list）
  getState(): {
    status: 'online' | 'idle' | 'offline'
    focused?: boolean
    lastActiveAt?: string
  }

  // 2. 生命周期：收到通道消息/轻互动时上报 Gateway
  start(ctx: {
    emitInbound: (msg: ChannelInbound) => Promise<void>
    resolveApproval: (approvalId: string, decision: ApprovalDecision) => void
  }): Promise<void>
  stop(): Promise<void>

  // 3. 投递出站消息（仅当出站信封点名本通道时由 Gateway 调用；支持可选 replyTo / attachments）
  deliver(msg: OutboundMessage): Promise<{ messageId?: string }>

  // 4. 可选：执行通道轻交互动作（如飞书贴表情 react、桌宠表情动作 cue）
  performAction?(action: string, params: Record<string, unknown>): Promise<{ ok: boolean; reason?: string }>

  // 5. 可选：透传 dsh ctx.approval 审批卡片（桌面弹确认 / 飞书发交互卡片）
  presentApproval?(req: ApprovalRequest): Promise<void>
}
```

### 2.3 审批边界（透传 `dsh` `ctx.approval`）

- 审批机制复用 `dsh` 原生 `dsh-user-approval`（`ctx.approval`），用于拦截越出沙箱的本机高危操作或未来对外不可逆动作（如给第三方/群聊发消息）。
- **主人私聊免审批**：发往主人自己绑定的通道（`desktop` / `pet` / 本人 `feishu` 私聊）默认直接放行。
- **审批出口**：`Gateway` 注册为 `ctx.approval` answerer，将审批卡片透传到实现了 `presentApproval` 的通道，任一端确认即生效。

---

## 3. 入站带标记，出站由她决定

`HEAD` 是所有通道唯一的读者。`Gateway` 只负责把消息带进来、把她点名要发的东西送出去，不替她决定回复去哪里。

- **入站来源标记**：每条用户消息进入 `HEAD` 时，`plugins/head` 按这条消息的请求 id（DSH `source.rpcId`）查到它的来源通道，在它前面单独插一条 `<system-reminder kind="whale:inbound" channel="desktop|pet|feishu">`。标记是独立的上下文消息，不改写用户原话；同一步里收到多条不同来源的消息时，每条各带自己的标记。
- **普通文字留在对话里**：她直接输出的文字只写进 `HEAD` 对话，投递到主窗口（`web`），不会自动出现在桌宠或飞书。
- **其他通道由她点名**：要让桌宠冒气泡、把话送到飞书，她调用 `channel_send(channel, text)`；卡片同理用 `card_send(channel)`。点名的通道没有连接时直接返回失败，不改投别处。
- **主窗口看得到全部出站**：发往任何通道的消息都记入 `Gateway` 的出站记录，主窗口的事件流接收全部记录，所以她发到飞书或桌宠的话在主窗口时间线里也看得到。
- **不做的事**：没有回退链、没有按来源通道自动回送、没有安静时段扣留。何时说、在哪说，由她按 `VALUES.md` 的分寸自行判断。

### 本地 HTTP / SSE 协议（面向 `desktop` 与 `pet`）

- `GET /gateway/stream?channel=desktop|pet`：SSE 实时流。`pet` 只接收点名发给桌宠的出站气泡与 `body_cue`；`desktop` 接收全部对话记录，保持时间线完整。
- **`turn_fact` 事件（回合状态与异常的唯一出口）**：宿主把 DSH 自己给出的结论原样转出，不做分类或改写：
  - HEAD 的每个 `turn/start`（`kind: 'started'`）和 `turn/end`（`reason.kind`：`completed`、`error`、`max-tokens`、`aborted`、`blocked`、`interrupted`；`error` 附 DSH `LlmFailure` 的 `code`/`message`/`status`）；
  - 执行器的每个 `turn/end`（`source: 'worker'`，附 `workerId` 与任务摘要 `title`；用户主动停止的不报）；
  - 被 DSH 拒绝入队的消息（`kind: 'rejected'`，HEAD 为 `source: 'admission'`，执行器为 `source: 'worker'`）。
  宿主只在内存里按序号保留最近若干条（`GET /whale/turn-facts?after=`，带进程级 `epoch`），`Gateway` 按游标拉取并以 SSE `turn_fact` 推给主窗口；(重)启动时从当前游标开始、不回放旧事实；宿主重启（`epoch` 变化或序号变小）时先推 `turn_facts_reset`，再从新宿主的第一条开始转发。
  - **通道投递**：她点名发往其他通道（飞书、桌宠）的内容，在 `Gateway` 唯一的投递点报 `source: 'channel'` 的 `delivered` / `undelivered`（附适配器原始报错）；会话通道本身不报。`channel_send` / `card_send` 的返回值同样带上 `error`。
  - **“回复中”不靠猜**：`/gateway/inbound` 接受消息时返回入队前的 `factSeq`/`factEpoch`；客户端把该消息视为待处理，直到收到序号更新的 HEAD 事实（或 `epoch` 变化、流重连）；`started` 到 `turn/end` 之间视为回合进行中。没有超时兜底。
  - **客户端呈现**：按主体（HEAD、单个执行器、单个通道）各保留最新一条异常作为临时状态，同主体后来的 `completed` / `delivered` 或用户点「知道了」即清除，刷新即忘；会话日志才是记录。presence 与历史接口不携带错误。
- `POST /gateway/inbound`（工作密钥）：提交用户消息（含可选引用与附件）或 `channel_event`。失败时响应带上宿主给出的 DSH `code` 与 `message`。`/gateway/body/interaction` 同样要求工作密钥——以主人身份说话的入口不对匿名调用者开放。
  - **附件走 DSH 自带的附件机制**：附件随消息一起送达（`files`：真实路径，或粘贴内容的 base64），宿主在投递时经 `ctx.fileUploads` 把它们交给本次投递的会话（图片走图片暂存），消息内容以 `{ type: 'file', receiptId }` 引用；DSH 原样存进全局、按内容寻址的 `DSH_HOME/attachments/v1`，并告诉模型只读副本的位置。本插件不另存附件。
  - 桌面端取真实路径：拖入用窗口给出的路径，回形针用系统文件选择器；回放时从消息里的附件引用解析只读副本，作为文件或图片块显示。
- `GET /gateway/history?limit=50&cursor=<游标>`：宿主沿 `HEAD` 链从 `dsh` session 现场投影**一条时间线**（不存储，会话日志仍是唯一真相）：
  - 条目按流顺序排列，或是桌面消息，或是其他通道（飞书、桌宠）的折叠段落；折叠段落是该通道上直到用户回到桌面说话为止的全部往来，位置在它的第一句话处，翻页时与消息一样算一条。
  - 来源只认每条输入前的 `whale:inbound` 标记；旧日志才退回看飞书 `gw-feishu:` 前缀。
  - 引用也记在这个标记的 `source.replyTo`（被引用消息的 id 与摘录，不进模型可见的正文）；回放时据此把正文里的 `> 摘录` 还原成引用。她用 `channel_send` 发到桌面的话按桌面消息投影，`quote` 作为摘录引用。
  - 游标是最老条目在会话链中的位置（会话 + `seq`），每条目恰好属于一页；客户端按给定顺序渲染，不自行排序或折叠。
  - **实时与回放一致**：SSE 只把桌面上的话作为实时气泡；其他通道的话（带 `channel` 的 `inbound`、目标非桌面的 `outbound`）不直接渲染，客户端随后重取最新一页投影，由投影决定它落在哪个折叠里。
- `POST /gateway/presence`：上报 `desktop` / `pet` 在线态。
- `POST /gateway/approval/:id`：提交审批决定。
- `GET /gateway/status`：返回通道在线态与运行中 `Worker` 列表（标题栏“后台在做”唯一真相源）。
- **通用宿主透传与插件自注册路由**：Gateway 通过 `proxyWhale` 统一鉴权透传 `/gateway/host/<subpath>`（及既有一对一 `/gateway/*` 路径）到宿主 `/whale/<subpath>`，后续新增宿主插件接口无需修改 Gateway；宿主侧通过 `plugins/http-router`（`ctx.whaleHttp`）允许各领域插件自注册并在卸载时自动注销其 `/whale/*` 路由。
- **Host → Gateway 内部事件推送**：宿主提供 `GET /whale/events` SSE 推送 `outbox` / `turn_fact` / `presence` 唤醒信号，Gateway 订阅后实时响应并将轮询降级为 15s 低频对账兜底。

---

## 4. `channel_*` 工具精确规格（3 动作）

| 工具名 | 参数（类型 · 必填/可选） | 返回结构 | 行为边界 |
|---|---|---|---|
| `channel_list` | 无参数 | `{ channels: Array<{ id: string, kind: 'local'\|'im', status: 'online'\|'idle'\|'offline', focused?: boolean, capabilities?: string[] }> }` | 列出已接入通道（如 `desktop`、`pet`、`feishu`）、当前在线/活跃态与支持的轻动作能力。 |
| `channel_send` | `channel`: `string`（必填，`'desktop'` / `'pet'` / `'feishu'`）<br>`text`: `string`（必填）<br>`quote`: `string`（可选，被引用消息的原文片段；宿主按最近优先倒序内容寻址，同时覆盖 `user` 与 `assistant` 消息，失配时返回错误供自愈）<br>`quote_role`: `'user' \| 'assistant'`（可选，配合 `quote` 消歧）<br>`attachments`: `string[]`（可选，本地文件路径列表） | `{ delivered: boolean, channel_id: string, message_id?: string, error?: string }` | 把话送到某个通道：桌宠气泡、飞书私聊，或在主窗口引用某条历史消息回复。直接输出的文字只留在主窗口对话里，送到别处必须用本工具；已经送达、无需再补充时紧接 `no_reply()`。引用飞书里的某条消息时，飞书侧以回复该消息的形式出现。发往主人私聊默认放行，发往第三方/群聊走 `ctx.approval`。 |
| `channel_action` | `channel`: `string`（必填）<br>`action`: `string`（必填，如 `'react'` / `'cue'`）<br>`params`: `object`（可选，如 `{ quote, quote_role?, emoji }` 或 `{ mood }`；`quote` 走与 `channel_send` 一致的倒序原文内容寻址，失配返回错误） | `{ ok: boolean, reason?: string }` | 执行目标通道声明支持的轻交互动作：桌宠表情动作 `cue`；飞书 `react` 给被引用的飞书消息贴表情（`emoji` 可写 👍 或飞书 `emoji_type` 如 `THUMBSUP`，必须带 `quote` 指向一条飞书消息）；只做动作不说话时紧接调用 `no_reply()`；不支持的通道返回 `unsupported`。 |

---

## 5. 端到端交互时序

```mermaid
sequenceDiagram
    participant U as 用户
    participant GW as Gateway (via AgentBridge)
    participant HA as HyperAgent (HEAD)
    participant PET as 桌宠 (pet)
    participant DESK as 主窗口 (desktop)
    participant IM as 飞书 (feishu)

    Note over U,IM: 场景 A：主窗口发言，直接回复
    U->>DESK: 发送消息
    DESK->>GW: POST /gateway/inbound (channel=web)
    GW->>HA: whale:inbound(channel=desktop) + 用户原话
    HA-->>GW: 普通文字回复
    GW-->>DESK: SSE outbound（对话）
    Note right of PET: 没有被点名，桌宠不冒气泡

    Note over U,IM: 场景 B：飞书私聊发言，她决定回到飞书
    U->>IM: 私聊消息
    IM->>GW: 适配器入站 (channel=im:feishu)
    GW->>HA: whale:inbound(channel=feishu) + 用户原话
    HA->>GW: channel_send(channel=feishu, quote=原话)
    GW-->>IM: 回复该消息
    GW-->>DESK: SSE outbound（时间线可见）
    HA-->>HA: no_reply()

    Note over U,IM: 场景 C：心跳或定时唤醒，她决定要不要开口、在哪开口
    Note over HA: 宿主直接向 HEAD 注入事件，不经 Gateway 入站
    alt 无实质变化
        HA-->>HA: no_reply()
    else 想在桌宠轻声说一句
        HA->>GW: channel_send(channel=pet)
        GW-->>PET: SSE outbound 弹气泡
    end
```
