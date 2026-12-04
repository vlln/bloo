# 运行时地图（.app 编排层）

`.app` 首启的真实拓扑。写事实不写愿景；`app/src-tauri/src/lib.rs` 是唯一真相，这里只做排障索引。
代码路径引用以函数名定位，不钉行号。

## 数据根

- 默认 `~/Library/Application Support/whale-girl/`（非 macOS 回退 `~/.whale-girl`），
  `WHALE_ROOT` 环境变量整目录覆盖。
- **与官方 `~/.dsh` 及独立部署隔离**：`dsh` 插件统一只认标准 `DSH_HOME` 环境变量；`whale-girl-bot` 独立运行时将 `DSH_HOME` 指向 `<WHALE_HOME>`（默认 `~/.whale-girl/`）实现与官方 `~/.dsh` 隔离；`.app` 用自己的 `<root>` + 两个随机端口，互不相碰。调试 `.app` 用 `WHALE_ROOT=/tmp/…` 起第二份也行。

```
<root>/
├── secrets.json          # workKey（见下节）
├── host.log              # dsh 宿主 stdout/stderr 的 tee
├── gateway.log           # gateway stdout/stderr 的 tee
├── dsh/                  # 隔离 DSH_HOME（所有 dsh 引擎数据与标准 dsh 插件数据）
│   ├── head.json         # ctx.head 当前会话指针与历史链
│   ├── persona/          # 可选用户覆盖：IDENTITY.md / SOUL.md
│   ├── memory/           # CQRS 记忆库：MEMORY.md / notes/ / topics/
│   ├── goals/            # 长期目标状态机：goals.json
│   ├── skills/           # 用户技能目录（与工作区及内置 skills 一起由 dsh-skill-filesystem 加载）
│   └── profiles/whale-day/
│       ├── package.json              # dsh.profile.bundles 必须含 web base + whale-girl-bot
│       └── node_modules/whale-girl-bot/   # 装好的插件包（版本判据，不以退出码为准）
└── home/                 # 隔离 WHALE_HOME（工作区与网关运行时文件）
    ├── ui.json           # 宿主 web 端点 {origin, url(带 token)}；spawn_host 的就绪信号
    ├── gateway.json      # gateway 写的 {origin, url, port, secret(=workKey), pid}
    ├── workspace/        # 默认工作目录（含可选 AGENTS.md）
    └── outbox.jsonl, state.json, .gateway-delivery-index.sqlite
```

## 启动顺序（boot 阶段）

`ensure_boot` → `boot_stack`，stage 名会出现在 `boot_status` 的 `stage` 字段：

1. `mkdir <root>`、`<root>/home`
2. `find_dsh`：`WHALE_DSH_BIN` → PATH → `~/.local/bin/dsh`，候选要 `dsh --version` 真跑通
   （GUI PATH 没有 node，探活和所有子进程走 `augmented_path()` 增补）
3. `ensure_plugin`：资源目录 `plugins/whale-girl-bot.tgz` → 比对安装版本，版本相同时再比对 tgz 的 SHA-256 与 profile 内标记 `.whale-girl-bot.tgz.sha256`（同版本号的开发构建内容变了也会重装）→
   `dsh plugin remove/add`（profile 首次先 `--from-default-profile web --dump-config` 建）→
   `ensure_profile_bundle` 幂等写回 `dsh.profile.bundles`
4. `spawn_host`：`node <dsh> --profile whale-day --no-open --port 0`，
   循环等 `home/ui.json` 出现 origin（60s 超时，host.log 末尾 1500 字节进错误）
5. `ensure_work_key` → `spawn_gateway`：
   `node gateway/index.mjs --host 127.0.0.1 --port 0 --data-dir <home>`，
   gateway 写 `home/gateway.json` 后才算就绪
6. `ensure_boot` 返回 URL → 前端；`boot_status` 把 `workKey` 一并交给前端

## 进程形态

```
whale-girl-client                    # .app 本体（托盘图标 + main/pet 窗）
└── node …/bin/dsh --profile whale-day --no-open --port 0    # 宿主（stdout→host.log）
└── node gateway/index.mjs --host 127.0.0.1 --port 0 --data-dir <home>  # gateway.log
```

退出时 `terminate_children` 对两者 SIGTERM（2s 后 SIGKILL）；裸 kill .app 会留孤儿
（`lib.rs` 头注有说明），排障时先 `pgrep -fl 'whale-girl-client|gateway/index|dsh --profile'`。

## 凭据生命周期

| 凭据 | 生成 | 存放 | 用途 |
|---|---|---|---|
| `workKey` | `ensure_work_key` 首次生成 | `<root>/secrets.json` | `WHALE_GATEWAY_SECRET` 传给 gateway；`boot_status` 注入前端 |
| `gateway.json.secret` | gateway 回写 | `<home>/gateway.json` | 与 workKey 同值，供已跑实例探测 |
| `ui.json` token | dsh 宿主生成 | `<home>/ui.json.url` | 浏览器直连宿主 web 的链接凭据 |
| `WHALE_HYPERAGENT_SECRET` | 宿主机间配对 | env（scrub 清单内） | HyperAgent 桥；`.app` 不注入 |

前端存取：`saveWorkKey` → `sessionStorage["whale.work.key:<gatewayUrl>"]`；
请求是 `authorization: Bearer <workKey>`（work 端点）或 `x-whale-secret`/`?k=`（`/whale/*`）。
`?gateway=` 查询串和 `localStorage` 优先于 Tauri 探测值——外部调试用查询串。

## 排障索引

| 现象 | 看哪 |
|---|---|
| 停在「缺 dsh」引导 | `boot_status.error` 含 `dsh CLI not found`；GUI PATH 缺 node——检查 `augmented_path` 覆盖的探针目录 |
| 卡在 plugin 阶段 | `<root>/dsh/profiles/whale-day/` 是否建好、`node_modules/whale-girl-bot/package.json` 版本；pnpm `IGNORED_BUILDS` 退出码 1 不算失败 |
| 卡在 host / ui.json 不出 | `host.log` 末尾；bunder 写回失败时 profile `bundles` 缺 `whale-girl-bot` |
| 卡在 gateway | `gateway.log`（正常首行是 `{"ok":true,"url":…}`）；`home/gateway.json` 是否写出 |
| 前端 401/403 | workKey 与 gateway 当前实例不匹配（gateway 重启后 secret 不变但 URL 变了：sessionStorage 按 URL 分键）；`boot_status` 报的最新 `gatewayUrl` |
| `.app` 双开 | 同一 root 双实例会竞争 boot；只留一个 |
