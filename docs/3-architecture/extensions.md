# 运行时扩展架构：MCP、Channel 与外部 Worker 插槽

> 本文件定义免编译、数据驱动的运行时扩展边界（路线 A）：外部 **MCP 服务器**、**外部通道（Channel）** 与 **外部 ACP Worker** 的目录布局、标准配置格式、独立状态账本、审批门禁与单条目熔断。
> 暂不含自定义 L1 页面；Gateway 通道基础协议见 [Gateway 与通道架构](gateway-and-channels.md)，工程分层见 [工程职责地图](../project-layout.md)。

---

## 1. 边界与目录布局（配置、状态、凭据三分离）

| 角色 | 物理位置 | 约束 |
|---|---|---|
| **便携声明（纯配置）** | `<WHALE_HOME>/mcps/`、`<WHALE_HOME>/channels/`、`<WHALE_HOME>/workers/` | 保持业内标准或纯 JSON，**不混入治理状态，不落明文密钥**；跨设备同步或复制不会伪造信任 |
| **本机治理状态账本** | `<WHALE_RUNTIME>/extensions-state.json` | 仅存本机审批与启停意图（`approvalStatus`、`enabled`、`configHash`、`approvedAt`）；放在运行态目录，与外部同步目录隔离 |
| **本机凭据** | `~/Library/Application Support/whale-girl/secrets.json`（Channel）与 DSH `ctx.credentials`（MCP） | 密钥真值永不进入 `<WHALE_HOME>` 与日志；报错与诊断自动脱敏 |

- **不可变内核**：`host/protocol/`、`ipc-store.sqlite`、Tauri 进程编排、审批门禁与 `scripts/check-arch.mjs` 不允许运行时自改。
- **单扩展熔断（Circuit Breaker）**：任何扩展文件解析失败、字段非法、连接超时或运行抛错，仅将该条目标记为 `status: 'error'` 并保留原始 `lastError`，绝不阻塞 Host、Gateway 或 App 启动。

---

## 2. 状态账本契约（`extensions-state.json`）

```json
{
  "version": 1,
  "mcps": {
    "github": {
      "enabled": true,
      "approvalStatus": "approved",
      "configHash": "<sha256>",
      "approvedAt": "2026-12-12T22:00:00.000Z"
    }
  },
  "channels": {
    "bark-push": {
      "enabled": true,
      "approvalStatus": "approved",
      "configHash": "<sha256>",
      "approvedAt": "2026-12-12T22:00:00.000Z"
    }
  },
  "workers": {
    "worker-codex": {
      "enabled": true,
      "approvalStatus": "approved",
      "configHash": "<sha256>",
      "approvedAt": "2026-12-18T05:30:00.000Z"
    }
  }
}
```

- **防篡改复审**：计算每个配置条目的规范化 SHA-256（`configHash`）。若外部或 Agent 修改了已批准条目的关键字段（MCP 的 `command` / `args` / `url` / `env` / `headers`；Channel 的 `adapter` / `config.url` / `secretRefs`；外部 Worker 的 `command` / `args` / `env`），其 `configHash` 不再匹配，系统自动降级为 `approvalStatus: 'pending'` 并卸载实例，直到人类重新批准。
- **写入权限**：只有用户通过桌面管理面（需工作密钥）或点击审批卡「允许」才能写入 `approvalStatus: 'approved'`；Agent 提议工具只能落盘配置文件并将状态置为 `pending`。

---

## 3. MCP 插槽（`host/plugins/mcp-registry/`）

直接复用 DSH 原生 `@deepseek-ai/dsh-mcp-manager`（`ctx.mcpManager`），不自研 MCP 传输或重连循环。

- **配置文件（严格业内标准，零私有字段）**：
  - 支持标准汇总文件 `<WHALE_HOME>/mcps/mcp.json`（`{ "mcpServers": { "<name>": { ... } } }`）与单文件 `<WHALE_HOME>/mcps/<name>.json`（标准单 server 对象）；同名时单文件覆盖汇总文件。
  - 字段遵循标准 MCP + DSH `dsh-mcp-manager`：`transport`（`stdio` 或 `streamable-http`；缺省时有 `command` 推为 `stdio`，有 `url` 推为 `streamable-http`）、`command` / `args` / `env` / `cwd` 或 `url` / `headers`。
  - 凭据使用 DSH 原生 `${credential:REF}` 模板，缺失时自动进入 `waiting-credentials` 并在密钥填入后自动重连。
- **热对账（Reconcile）**：
  - 仅对 `enabled && approvalStatus === 'approved' && configHash 匹配` 的条目调用 `ctx.mcpManager.register(name, entry)`；
  - 停用、删除、撤回审批或哈希变更时立即调用其 `dispose()`，实时撤回工具，无需重启 Host。
- **宿主路由（`ctx.whaleHttp`，Gateway 同名 `/gateway/mcps*`）**：

| 路由 | 作用 |
|---|---|
| `GET /whale/mcps` | 汇总磁盘配置 + 状态账本 + `ctx.mcpManager.list()` 实时连接态 |
| `POST /whale/mcps` | 用户新增/更新标准配置（人操作默认批准并立即对账） |
| `POST /whale/mcps/approve` | 审批通过或拒绝某个 `pending` 条目 |
| `POST /whale/mcps/toggle` | 切换 `enabled` 并立即注册/卸载 |
| `POST /whale/mcps/probe` | 调用 `ctx.mcpManager.probe(name)` 无副作用测试连接与工具清单 |
| `POST /whale/mcps/restart` | 调用 `ctx.mcpManager.restart(name)` 重置重连预算 |
| `DELETE /whale/mcps?name=` | 移除配置与状态并卸载实例 |

---

## 4. Channel 插槽（`host/gateway/channel-registry.mjs`）

采用内置标准适配器库 + 配置热插拔（3A，不执行用户目录里的任意 JS）。

- **配置文件（`<WHALE_HOME>/channels/<id>.json`，纯非敏感配置）**：
  ```json
  {
    "id": "bark-push",
    "adapter": "webhook",
    "name": "手机推送",
    "config": {
      "url": "https://api.day.app/push",
      "method": "POST"
    },
    "secretRefs": {
      "bearerToken": "WHALE_CH_BARK_TOKEN"
    }
  }
  ```
  - 密钥真值按 `secretRefs` 从本机 `secrets.json` 解析，绝不写回 `<WHALE_HOME>/channels/`。
- **第一批内置适配器**：
  1. **`feishu`**：将现有 `adapters/channel-feishu.mjs` + `feishu-setup.mjs` 迁入标准插槽（保留扫码/配对体验，配置落 `<WHALE_HOME>/channels/feishu.json`，`appSecret` 落 `secrets.json`）。
  2. **`webhook`**：通用出站 + 可选入站适配器：
     - **出站**：`channel_send(channel="<id>", text=...)` 转标准 HTTP POST JSON（附 `Authorization: Bearer <secret>` 或自定义 header）；
     - **入站**：`POST /gateway/channels/<id>/inbound`（校验 `inboundToken` secret），将外部事件/消息经统一入站链路送入 `HEAD`。
- **热重载与路由（Gateway 侧，需工作密钥）**：
  - 启动及变更时对账 `<WHALE_HOME>/channels/*.json` + `extensions-state.json`，仅激活 `enabled && approvalStatus === 'approved' && configHash 匹配` 的通道，经 `gateway.registerChannel()` / `unregisterChannel()` 实时生效。
  - 提供 `GET /gateway/channels`、`POST /gateway/channels`、`POST /gateway/channels/approve`、`POST /gateway/channels/toggle`、`POST /gateway/channels/reload`、`DELETE /gateway/channels?id=`。

---

## 5. 外部 ACP Worker 插槽（`host/plugins/worker/worker-registry.mjs`）

直接复用统一 ACP 驱动（`@agentclientprotocol/sdk`），使 Agent 与用户可动态接入任意支持 ACP stdio 的外部 Agent（如 `codex-acp`、`claude-code-acp`、`gemini --experimental-acp`、`opencode acp`）。

- **配置文件（`<WHALE_HOME>/workers/<id>.json`，纯非敏感配置）**：
  ```json
  {
    "id": "worker-codex",
    "name": "Codex CLI",
    "description": "OpenAI Codex via ACP",
    "command": "codex-acp",
    "args": [],
    "env": {
      "CODEX_HOME": "${HOME}/.codex"
    }
  }
  ```
  - `id` 须匹配 `^worker-[a-z0-9][a-z0-9-]{0,31}$`（传入不含 `worker-` 前缀时自动规范化）。内置 `worker-dsh`、`worker-agy` 保持默认内置；用户/Agent 声明不得覆盖内置 ID。
  - `env` 支持 `${HOME}` 与 `${ENV_NAME}` 展开，不落明文密钥。
- **热对账（Reconcile）**：
  - 仅将 `enabled && approvalStatus === 'approved' && configHash 匹配` 的条目热同步给 `acp-runtime`；
  - 停用、删除、撤回审批或哈希变更时立即关闭其常驻 ACP 进程并从 `worker_spawn` 可用列表撤回，无需重启 Host。
- **Agent 提议工具**：`worker_propose` 仅写入 `pending` 配置并经 `ctx.approval` 发出确认卡；用户点击「允许」后写入 `approved + configHash` 并立即热对账生效。
- **宿主路由（`ctx.whaleHttp`，Gateway 同名 `/gateway/worker-drivers*`）**：`GET /whale/worker-drivers`、`POST /whale/worker-drivers`、`POST /whale/worker-drivers/approve`、`POST /whale/worker-drivers/toggle`、`POST /whale/worker-drivers/probe`（只读 `ACP initialize` 握手）、`DELETE /whale/worker-drivers?id=`。

---

## 6. 管理面归属与自改造审批闭环

- **管理面**：不新增 L1；在「设置」展示 **通道（Channels）** 与 **MCP 服务器**；**外部 Worker（ACP）** 在「后台 → Worker Agent」统一管理（与内置 Worker 同列：状态、测试、启停、审批、删除、默认模型）。默认模型是用户偏好，存 `<WHALE_RUNTIME>/worker-models.json`，不进可移植声明。
- **Agent 提议闭环**：
  1. Agent 只能提议写入标准配置文件，状态账本自动记录为 `approvalStatus: 'pending'`；
  2. 经 `ctx.approval` 在对话流发出确认卡（明示名称、适配器/传输类型、目标命令或域名、所需密钥引用）；
  3. 用户点「允许」后写入 `approved` + `configHash` 并热加载生效；未批准前零进程启动、零网络外连。
