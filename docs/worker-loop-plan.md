# Worker 连续工作闭环 · 实施与验收

状态：implemented，已通过隔离验收（2026-11-05）。尚未在真实宿主、真实模型上验收，也未发布。

## 交付前检查

交付候选不直接显示。宿主保存本次产物快照，独立评审对照原始请求、后续指示、已答复的卡和适用的
高置信度记忆。失败时用稳定请求 ID 退回原会话，最多退修两轮；新版结果仍需重新提交检查。
超期、退修失败或仍有问题时，卡片标明未解决项，不记为承诺已兑现。

代码复跑需要在宿主的 `whale-worker` 插件配置 `deliveryVerification.dockerImage`，使用预装的
`仓库@sha256:摘要` 镜像（需包含 Git、tar 和 Node 24）。如补丁依赖已有代码，用
`deliveryVerification.bases` 将任务工作目录的绝对路径映射到由宿主维护的归档绝对路径。归档根目录应
与补丁根目录一致，只包含复跑所需文件，不放凭据。未配置基线时在空目录应用补丁。执行端提交一份
补丁、一个 TAP 文件和 `verification: { kind: 'node-tap', tests: ['相对路径.test.mjs'] }`。
宿主不拉镜像、不安装依赖；镜像、基线或报告不齐时不会把结果说成测试通过。复跑证明这些测试实际
执行过，不代表 Worker 选择的测试覆盖了全部需求；独立评审仍会核对覆盖与交付声明。

新 Web 应用默认由五名独立测试 Worker 操作，小型界面改动由两名操作。每名 Worker 有独立模型
交互记录、候选应用实例和 Chromium 浏览器，使用合成数据和不同的检查重点；不得用截图或源码
代替操作。修订后重新测试，未完成的检查随其余未解决项显示。配置 `deliveryVerification.browserImage`
为已安装的摘要固定镜像（包含 Node 24 和 `/usr/bin/chromium`），并提交
`ui: { kind: 'app' | 'change', entry: 'server.mjs' }`。Node 启动文件从 `PORT` 取端口，
服务必须能离线运行；宿主不会安装依赖或连接生产数据。不满足运行条件时不标记为已验证。

同一项测试、评审意见或用户退回意见再次出现时，停止原任务退修并保留一个关联的根因任务；
同一张卡的重复请求不算两次。根因任务保持待办，不自动派发。

## 范围

- 复用开发 API 管理普通 DSH Session，重新设计远程工具，发送仅返回接收结果。
- Worker 不知道主 Agent，不安装报告工具；主侧拉取每个已结束 turn 的最后 Agent 回复。
- 交办是普通文本，由提示词约束目标、必要上下文、沿用与调整行为，不做任务表单。
- 轻量工作索引保存目标、宿主、Session、当前说明与结果处理游标；不建设任务看板或完整工单系统。
- 用户通过桌面入口的连接页配对、查看、重新配对及移除宿主。
- 宿主机械轮询；无新结果不调用模型。新结果持久保留，主 Agent 处理后确认。

## 实现位置

| 部分 | 文件 |
|---|---|
| 远端通信：非阻塞 `send`、`create`、按 turn 的 `readTurns`、探测真实日志游标 | [remote.mjs](../host/lib/remote.mjs) |
| 工作索引、轮询、中断判定、恢复摘要 | [work.mjs](../host/lib/work.mjs) |
| 主 Agent 工具 `worker_hosts/start/send/read/track/update/stop` | [worker-tools.mjs](../host/lib/worker-tools.mjs) |
| 工具只挂在鲸鱼娘 preset 的 Agent 作用域 | [agent.mjs](../host/agent.mjs)，[cordis.patch.yml](../host/cordis.patch.yml) |
| 宿主轮询、新结果通知、连接页路由、恢复快照 | [life.mjs](../host/life.mjs) |
| 连接页与桌面右键「连接 DSH」 | [connections-page.mjs](../host/lib/connections-page.mjs)，[pet.py](../desktop/pet/archive/pet.py) |
| 主 Agent 行为约束 | [workspace/AGENTS.md](../host/workspace/AGENTS.md) |

## 关键设计

- 工具注册在 Agent 作用域。注册在宿主作用域时，工具会进入共享注册表，普通 Worker Session 也会看到 `worker_*`。
- 结果游标分两种：`observedSeq` 由轮询推进；`handledSeq` 只在主 Agent 调用 `worker_update handledThrough` 时推进，且只能取某个待处理 turn 的 `endSeq`。
- 只有 `final=true` 的 turn 是 Worker 的回复。宿主崩溃后被关闭的 turn（`interrupted`）或缺少结束边界的 turn（`interrupted-unclosed`）都不是结果，主 Agent 在原 Session 请它继续。
- 打开后不再运行、连续 3 次轮询都不动的 turn 记为中断，进入通知。
- 会话列表里的 `asOfSeq` 只是下限：冷 Session 的投影缓存在崩溃后可能落后很多。读取前按 `session/page` 拒绝越界游标（`gateway/bad-request`）这一行为向上探测并二分出真实游标；稳定后每次只多一次探测。
- 通知用 `queue`：主 Agent 忙时等当前 turn 结束，单独开一个 turn 处理，避免混进正在回答别的事的 step。未确认的通知 120 秒后重发。
- 工作索引快照写进冻结的 bootstrap 段，只在新建 Agent 和压缩后刷新，不会每一步破坏前缀缓存。中间变化通过工具结果和通知传递。

## 验收

单元测试：`node --test tests/*.test.mjs`，30 项全部通过（远端、索引、工具、连接页）。

隔离端到端：[drive.mjs](../.work/worker-loop/drive.mjs) 在独立 `DSH_HOME`、`WHALE_HOME` 和端口 54389 上启动真实 DSH 宿主，装入当前打包的插件和一个本地确定性假模型（不联网、不读凭据）。宿主自己配对自己，作为 Worker 宿主。覆盖：

- 配对：页面可访问、错误 key 被拒、错误地址失败且不回显、配对成功、数据只含公开字段、探测、存储权限 600、移除。
- 非阻塞：交办 A 约 0.5 秒返回；A 运行中可以接 B。
- turn：A 的中间短回复不被当成结果；修改送到 A 且不进 B。处理 B 的结果时用户插话，B 没被确认，之后重新通知并只报一次；先后顺序不作要求。
- 提问：C 的问题转给用户，回答送回同一 Session，C 完成。
- 去重：每个结果只报一次；处理后索引里没有待处理结果；系统材料不出现在桌面对话里。
- 重启：配对与索引保留，不重复报告，不新建或重发 Worker。
- 压缩：E 在 Agent 创建后交办，冻结快照里没有 E；通过 `commands/execute` 执行 `/compact` 后快照重建并包含 E。假模型的摘要故意不提工作，恢复只能来自快照。E 跨压缩完成，只报一次。
- 崩溃：交办 D 后强杀宿主；重启后识别中断 turn，在原 Session 续做，结果只报一次。

## DSH 版本兼容（2026-11-14，0.2.2-rc.2 实测）

升级到 0.2.2 后，真实环境出现两处会让产品直接不可用的差异，已修：

- `sessionController.inspect` 被移除，改用 `events()` 分页读日志；`readSession()` 同时从 `list()` 取 header。旧宿主保留 `inspect` 回退。
- preset 里 `@deepseek-ai/dsh-tool-subagent-control/list-agents` 子路径不存在，导致整条 preset 起不来、会话无法恢复；已删除该行，`list_agents` 由控制插件本身提供。

同时修了桌宠在 launchd 下找不到 `node`（宿主挂了无法自启）和 `/whale` 路由 500 不留日志。

## 未覆盖

- 真实模型是否稳定遵守 workspace 规则（只用假模型验证了机制）。
- 跨机器宿主、凭据过期后的重新配对、桌宠窗口的实际点击。
- 由上下文压力自动触发的压缩（手动 `/compact` 与它共用同一个 `compaction/end` 事件和重建路径）。

## 操作边界

默认验证会读真实内容家，不执行默认入口。自动回归使用隔离目录；真窗口和模型请求仅在确认完全隔离后执行。已有未提交文件保持不覆盖。不改共享 GUI 或真实 LaunchAgent。
