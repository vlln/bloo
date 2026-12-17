# 系统自述底座架构（System Manifest）

> 本文件定义 Bloo（蓝莓鲸）项目级的**系统自述底座（`System Manifest`）**——代码就近声明结构化元数据（静态 `__doc__` + 可选实时 `state()`），由统一轻注册表汇总并受静态契约守卫约束，供 Agent 自省、文档自动投影、前端深链路由与调试诊断多端消费。
> 地址规范见 [`whale://` 应用内资源定位协议](whale-uri.md)；工具体验见 [面向 Agent 开发准则（AX）](agent-experience.md)；插件边界见 [仓库工程规则](../../AGENTS.md)。

---

## 1. 定位与边界

`System Manifest` 是**项目级反射与单源真相（SSoT）基础设施**，不绑定于某一个上层功能：

```text
                    代码就近声明（唯一源头）
      ┌─ host/protocol/app-map.mjs      （L1 视图 / 设置深链真源）
      └─ 各域模块 ctx.manifest.register （静态 __doc__ + 动态 state()）
                             │
         ┌───────────────────┼───────────────────┬───────────────────┐
         ▼                   ▼                   ▼                   ▼
   Agent 自省应用       人类可读文档投影       前端深链路由        静态契约守卫
  self_inspect(topic?)  gen-self-docs.mjs    SettingsView/App    npm run check
  (按需两级渐进披露)    (代码与Spec零漂移)    (直达+高亮脉冲)     (防写坏/防漏写)
```

**四条架构铁律**：
1. **代码即 Spec，禁止双源手抄**：手写文档（L0）只写意图、原则与边界；视图表、设置深链表、能力目录全部从代码自述单源投影。
2. **严禁向 `RUNTIME.md` 堆清单**：`RUNTIME.md` 保持极薄常驻运行规程，细节与实时状态全部按需经 `self_inspect` 披露。
3. **声明即校验，漏写即拦断**：所有 descriptor 经 `defineDescriptor()` 校验形态与 URI 合法性；`npm run check` 校验插件覆盖率与投影文档新鲜度。
4. **消费端完全正交可替换**：底座只提供只读接口 `list() / get(id) / inspect(id)`，不耦合任何 LLM、UI 或 Markdown 渲染逻辑。
5. **双视图认知边界**：`System Manifest` 面向 Agent 提供完整系统视图（工具名、路径、实时态），同时在内置域文档中明确标注「用户视图边界」——提醒 Agent 面向主人表达、起标题与指路时使用用户视图的人话与 `[中文名](whale://...)` 链接，不裸露内部符号或原始提示词。

---

## 2. 底座核心原语

### 2.1 共享协议真源：`host/protocol/app-map.mjs`

纯 ESM + `.d.mts`，前后端共用（与 `host/protocol/body-surface.mjs` 同构）：

- `APP_VIEWS`：全部一级导航视图的 `{ id, label, uri, shortcut, doc }`。
- `SETTINGS_MAP`：全部 `whale://settings/...` 深链的 `{ id, uri, category, subView?, highlightItem?, label, doc }`：

| 深链 URI | `category` | `subView` | `highlightItem` | 说明 |
|---|---|---|---|---|
| `whale://settings/appearance` | `appearance` | `root` | — | 颜色模式、主题色板、勿扰模式 |
| `whale://settings/channels` | `channels` | `root` | — | 桌面通道与外部消息渠道总览 |
| `whale://settings/channels/pet` | `channels` | `pet` | — | 3D 桌宠显隐与视线跟随 |
| `whale://settings/channels/feishu` | `channels` | `feishu` | — | 飞书扫码授权、重连与手动凭证 |
| `whale://settings/capabilities` | `capabilities` | `root` | — | 外部笔记库、MCP 与模型接入 |
| `whale://settings/capabilities/vault` | `capabilities` | `root` | `vault` | 外部笔记库挂载与可写子目录 |
| `whale://settings/capabilities/mcp` | `capabilities` | `root` | `mcp` | MCP 服务器审批、开关与探活 |
| `whale://settings/model` | `capabilities` | `model-auth` | — | DeepSeek 账号登录或自定义 API Key |

- `resolveSettingsTarget(address)`：将解析后的 `WhaleAddress` 映射为前端 `{ category, subView, highlightItem }`。

### 2.2 元数据契约：`host/protocol/manifest.mjs`

```js
defineDescriptor({
  id: 'feishu',                         // 必填：小写字母/数字/连字符，全局唯一
  category: 'surface',                  // 必填：'surface' | 'runtime' | 'extensions'
  summary: '飞书私聊通道的连接与授权',    // 必填：1 句目录摘要（<= 48 字）
  uri: 'whale://settings/channels/feishu', // 可选：合法 whale:// 深链（受白名单校验）
  order: 30,                            // 可选：同分类排序权重（默认 100）
  doc: '静态面向用户/Agent 的清晰说明',   // 必填：非空字符串
  state: async () => ({ ... }),         // 可选：动态实时状态（只读、纯事实、零密钥）
})
```

- **脱敏契约（`assertSafeState`）**：递归检查 `state()` 返回值，禁止包含 `secret / token / apiKey / appSecret / password / privateKey / authorization / cookie` 等敏感键名（单测与运行期双保险）。
- **容错隔离**：单条 `state()` 默认 `1500ms` 超时，失败降级为 `{ available: false }`，绝不拖垮整个反射查询。

### 2.3 Cordis 注册表插件：`host/plugins/manifest/`

- `index.mjs`（`whale-manifest`）：提供 `ctx.manifest` 服务（`register(spec) -> dispose`、`list()`、`get(id)`、`inspect(id)`），并内置 `ui`、`settings`、`architecture` 三个全局域。
- `agent.mjs`（`whale-manifest-agent`）：在 Agent 作用域暴露单一只读工具 `self_inspect({ topic? })`：
  - 无参：返回按 `surface / runtime / extensions` 分组的精简目录（每项仅 `id / category / summary / uri`）；
  - 带参（支持前缀/子串匹配）：返回该域的 `doc` + 实时 `state` + `uri`；未知域返回 `available` 列表。

---

## 3. 全景域覆盖（3 分类）

| 分类 | 域 `id` | 登记位置 |
|---|---|---|
| **`surface`**（前台与出口） | `ui`、`settings`、`channels`、`pet`、`stickers` | `plugins/manifest`、`life.mjs` |
| **`runtime`**（大脑与后台机制） | `architecture`、`agents`、`tools`、`memory`、`dream`、`matters`、`workers`、`feed`、`learning` | 各对应 Cordis 插件（`plugins/*`）与 `life.mjs` |
| **`extensions`**（可扩展能力） | `skills`、`mcps`、`vault` | `plugins/mcp-registry`、`plugins/vault`、`life.mjs` |

纯基础设施插件（`debug-registry`、`head`、`routines`、`approval`、`persona-whale`、`library`）在模块顶部显式声明 `export const manifestMeta = { internal: true }`，纳入覆盖率守卫白名单。

---

## 4. 四条可验证约束契约（`npm run check`）

1. **形态与 URI 合法性守卫**：静态扫描 `app-map.mjs` 与各域静态 descriptor，验证字段类型、长度上限，且所有 `uri` 均能被 `parseWhaleUri()` 解析并命中合法视图/设置白名单。
2. **全插件覆盖率守卫**：扫描 `host/plugins/*`，每个插件必须包含 `selfKnowledge`/`manifest` 注册或显式声明 `manifestMeta = { internal: true }`，杜绝新增功能漏写自述。
3. **投影文档新鲜度守卫**：`scripts/gen-self-docs.mjs` 将 `app-map.mjs` 与静态自述投影为可读参考文档 [docs/3-architecture/generated/system-manifest-reference.md](generated/system-manifest-reference.md)；`npm run check` 执行 `--check` 校验，代码改了却未同步投影直接红灯。
4. **脱敏单测契约**：单测遍历全部已登记域的 `inspect()` 输出，断言零敏感键名泄漏。
