<h1 align="center">鲸鱼娘</h1>

<p align="center">建立在 DeepSeek Harness 上的宠物型个人助手模式。</p>

装上之后，你的 DSH 会多一个叫「鲸鱼娘」的模式：它有自己的名字、语气和记性，不是一个换了提示词的通用助手。执行、会话、持久化、审批全部交给 DSH，这个包只提供"她是谁"和"她能用什么"。

她把身份、记性、作息放在 `<DSH_HOME>/whale-girl/workspace/` 里的几个 md 文件里；没有人跟她说话时，她会按自己的节奏做一次检查，看收件箱里到了什么，只在值得说的时候开口。

## 安装

独立 profile，装完不动你日常用的 `web` profile：

```sh
dsh --profile whale-day --from-default-profile web --dump-config > /dev/null
dsh plugin --profile whale-day add /path/to/whale-girl-bot-0.1.1.tgz
dsh --profile whale-day --port 0
```

- 第一条只建 profile（从 `web` 模板复制），不启动任何东西；第二条把包装进去；第三条启动，终端会打印带 token 的地址。
- 她的数据在 `$DSH_HOME/whale-girl/`（`workspace/` 是她的记忆，`outbox.jsonl` 是她说出去的每一句），会话挂在「鲸鱼娘」工作区；不写你的项目目录，也不动你日常 profile 的配置。
- **同版本重装是静默 no-op**：换了代码要装进去，先升 `package.json` 的版本号，别原地重装。
- 本地目录安装（`add .`）是 `link:`，包一旦 import 官方包就炸；tarball / git 源没有这个问题。

桌角那只（气泡、右键菜单、开机动不动）在仓库里单独启动：

```sh
WHALE_BOOT_CMD="dsh --profile whale-day --no-open" ~/DeepSeek\ Bot/whale-girl-bot/desktop/pet/run.sh
```

- 点她 = 直接进她的房间，光标已经在输入框。
- 她说话时头顶冒气泡（最多两行 + 半句来源），气泡里能直接回一句（回车发送，Esc 关掉）。
- 右键是唯一的菜单：打开对话 / 她记得的 / 今天别说话 / 开机自动出现 / 退出。
- 她没起来时变灰，点一下就试着把她叫起来；起没起来只体现在灰不灰，不弹任何技术提示。
- 「她记得的」是一个页面：关于你（可改可删）、她在盯（可划掉）、最近（只读），底部可以清空记忆。
- 位置记住、开机自动出现（写 `~/Library/LaunchAgents/com.whalegirl.pet.plist`）。

## 用起来是什么样

- 点桌角那只 → 直接落到她的房间（宠物打开带 `#whale` 的地址，客户端模块认这个 fragment 并切到 `whale-room`；用 fragment 是因为 shell 启动时会把整个查询串清掉）。
- 第一次装好、`USER.md` 还是空的时候，她先开口：一句话说清她是谁、能帮什么、从哪开始，之后再也不会重复（`<data>/first-meet.json` 记着）。
- 房间是对话：里面只有你打的字和她回的话。定时检查就是房间里的一次普通回合（一条带不可见标记、界面上藏掉的检查材料），她要说的话走 `outbox.jsonl` → 气泡。
- 她不说的时候，桌角就只是她本人：没有状态文字、不闪不弹。`<data>/state.json` 还在写，只用于排查调度，界面不读。

- 会话里多一个模式卡片「鲸鱼娘」，选中后人格固定为鲸鱼娘。
- 它默认能用：文件、shell、后台任务、定时任务、提问、子会话（`subagent` / `subagent_fork`）、压缩。
- 子会话是"多层级"的入口：她可以把一件事交给子 agent 去做，而不是在一个回合里全做完。
- 记忆是 `workspace/` 里的文件（`IDENTITY`/`SOUL`/`USER`/`MEMORY`/`DREAMS`/`NOTES` + `memory/YYYY-MM-DD.md`）。会话注册时读一次、压缩重建之后再读一次；写文件就是她的记忆，没有独立数据库。
- `AGENTS.md` 是插件维护的操作规则：升级时如果它还是旧版本，会被替换成当前版本，旧文件留在同目录的 `AGENTS.md.bak-*`。人格和语气放 `IDENTITY.md` / `SOUL.md`，不会被升级覆盖。

## 现状

| 能力 | 状态 |
|---|---|
| 独立模式 + 稳定人格 | ✅ |
| 文件 / shell / 后台 / 定时 / 提问 / 子会话 | ✅ 来自 DSH 官方插件行 |
| 自主推进（定时检查、通知窗口、记忆合并） | ✅ `life.mjs` |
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
