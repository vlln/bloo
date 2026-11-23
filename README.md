<h1 align="center">鲸鱼娘</h1>

<p align="center">建立在 DeepSeek Harness 上、带稳定人格与桌面身体的常驻个人 Agent。</p>

鲸鱼娘统一接收你的请求，维护事实与正在推进的事，委派执行，在需要你或值得汇报时出现。你始终面对同一个她，不必管理内部会话或搬运上下文。人格是表达层，桌宠是前台；产品主体是连续工作的个人 Agent，而不是增加了办事工具的宠物。

**先读[产品基准](docs/product-baseline.md)**：这是产品方向的唯一来源，明确主 Agent / Worker、当前事实 / 长期记忆 / 原始历史、等待恢复与验收的边界。下文介绍已有基础和使用方式，不代表目标闭环已全部实现或经过本次验证。

本包装配 DSH 模式，并提供生命周期、记忆策略、出站与桌面接口；执行、会话、持久化和审批基础复用 DSH。文档分工与历史方案见[文档导航](docs/README.md)。

## 安装

独立 profile，装完不动你日常用的 `web` profile：

```sh
dsh --profile whale-day --from-default-profile web --dump-config > /dev/null
dsh plugin --profile whale-day add /path/to/whale-girl-bot-0.1.1.tgz
dsh --profile whale-day --port 0
```

- 第一条只建 profile（从 `web` 模板复制），不启动任何东西；第二条把包装进去；第三条启动，终端会打印带 token 的地址。
- 宿主内容目录按 `dataDir` → `WHALE_HOME` → 已存在的旧内容目录 → 新默认内容家的顺序选择，见[路径解析](life.mjs#L36-L43)与[初始化](life.mjs#L508-L510)。`workspace/` 存人格和记忆，`outbox.jsonl` 存出站消息。实际部署位置只记在本机覆盖，不在此硬编码。
- 同版本重装可能保留旧代码，命令成功不能证明生效；发布与版本调整须另行授权，并核对实际安装内容。
- 本地目录安装（`add .`）使用 `link:`；导入宿主 SDK 时须先配置开发依赖链接，方法见[工程规则](AGENTS.md)。tarball / git 源在 profile 树内解析；不要为文档整理重装真实 profile。
- 上述命令是安装示例，不是验证授权；在本机执行前先读工程规则与本机覆盖，不能直接用于现有部署。

工程结构与维护约束见 [工程说明](docs/project-layout.md)。

桌角那只（气泡、右键菜单、开机动不动）在仓库根目录单独启动：

```sh
WHALE_BOOT_CMD="dsh --profile whale-day --no-open" ./desktop/pet/run.sh
```

- 点她 = 展开原生桌面对话面板；右键「打开对话」进入网页房间，见[桌面入口实现](desktop/pet/pet.py#L2362-L2384)。
- 她说话时头顶冒气泡（最多两行 + 半句来源），气泡里能直接回一句（回车发送，Esc 关掉）。
- 右键是唯一的菜单：打开对话 / 她记得的 / 今天别说话 / 开机自动出现 / 退出。
- 她没起来时变灰，点一下就试着把她叫起来；起没起来只体现在灰不灰，不弹任何技术提示。
- 「她记得的」是一个页面：关于你（可改可删）、她在盯（可划掉）、最近（只读），底部可以清空记忆。
- 位置记住、开机自动出现（写 `~/Library/LaunchAgents/com.whalegirl.pet.plist`）。

## 用起来是什么样

- 日常对话在桌面面板；打开网页房间时，宠物使用带 `#whale` 的地址，客户端模块识别后进入 `whale-room`。两者连接同一主会话，不让用户管理内部 Session。
- 第一次装好、`USER.md` 还是空的时候，她先开口：一句话说清她是谁、能帮什么、从哪开始，之后再也不会重复（`<data>/first-meet.json` 记着）。
- 桌面面板呈现你们的对话；网页保留 DSH 原生后台信息，不隐藏工具、思考、时间、用量与权限控件。定时检查是系统发起的内部回合；对外消息通过 `outbox.jsonl` 投递到桌面。
- 她不说的时候，桌角就只是她本人：没有状态文字、不闪不弹。`<data>/state.json` 还在写，只用于排查调度，界面不读。

- 会话里多一个模式卡片「鲸鱼娘」，选中后人格固定为鲸鱼娘。
- 它默认能用：文件、shell、后台任务、定时任务、提问、子会话（`subagent` / `subagent_fork`）、压缩。
- 子会话是"多层级"的入口：她可以把一件事交给子 agent 去做，而不是在一个回合里全做完。
- 记忆是 `workspace/` 里的文件（`IDENTITY`/`SOUL`/`USER`/`MEMORY`/`DREAMS`/`NOTES` + `memory/YYYY-MM-DD.md`）。会话注册时读一次、压缩重建之后再读一次；写文件就是她的记忆，没有独立数据库。
- `AGENTS.md` 是插件维护的操作规则：升级时如果它还是旧版本，会被替换成当前版本，旧文件留在同目录的 `AGENTS.md.bak-*`。人格和语气放 `IDENTITY.md` / `SOUL.md`，不会被升级覆盖。

## 已有基础（非完整闭环验收）

本表描述已有装配与机制，不证明要求变更同步、等待恢复、用户验收和历史追溯已形成完整链路。目标及证明边界见[产品基准](docs/product-baseline.md#8-实现与阅读边界)。

| 能力 | 状态 |
|---|---|
| 独立模式 + 稳定人格 | ✅ |
| 文件 / shell / 后台 / 定时 / 提问 / 子会话 | ✅ 来自 DSH 官方插件行 |
| 生命周期基础（定时检查、通知窗口、记忆合并） | 已有机制，见 [life.mjs](life.mjs)；不等于任务闭环已验收 |
| 长期记忆（`IDENTITY/SOUL/USER/MEMORY/DREAMS` + 按天材料） | ✅ 文件式，注入时冻结 |
| 盯事（`NOTES.md`，变化才说） | ✅ |
| 出站协议 `outbox.jsonl` + 桌面气泡 | ✅ 宠物壳在 `desktop/pet/` |
| 多渠道（Slack / 微信） | ❌ 只留了适配器接口 |

## 兼容性

| dsh 版本 | 状态 |
|---|---|
| `0.2.1-rc.4` | ✅ 2026-10-30 在隔离 `DSH_HOME` 实测：装载、模式选择器、真实请求里的 persona、定时检查与 outbox 都通 |
| 其它版本 | ⚠️ 未验证——升级 dsh 后若模式卡片消失，多半是官方插件行改名或 preset 字段变化 |

## 已知限制

- 只在 macOS / Linux 上验证过 shell 行；Windows 需要把 `tool-bash` 换成 `tool-pwsh`。
- 人格写在 `workspace/IDENTITY.md` + preset 一句话指针里；改 `config.id` 等于换身份，已有会话会拒绝恢复。
- 定时检查跑在后台，你关掉窗口她也继续；进程不在时她只是变灰，点一下就能叫回来。
- 没有自己的设置页；配置走 profile 的 `cordis.patch.yml`。

## 插件管理

装/卸/启停用官方 CLI：`dsh plugin --profile web add|remove <包>`；已装插件在**侧边栏 Plugins 页**里查看与配置。

## 许可

MIT（与 whale-girl 仓库一致；正式发布前请确认根许可证与包许可证一致）。
