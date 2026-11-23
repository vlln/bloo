# Worker 连续工作闭环 · 契约

> 状态：现行契约。验收与版本兼容记录见 [history/worker-loop-acceptance.md](history/worker-loop-acceptance.md)；
> 本文只描述机制不变量，不记录某次测试过程。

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
| 连接页与桌面「连接 DSH」入口 | [connections-page.mjs](../host/lib/connections-page.mjs)，app 侧网关连接页 |
| 主 Agent 行为约束 | [workspace/AGENTS.md](../host/workspace/AGENTS.md) |

## 关键设计

- 工具注册在 Agent 作用域。注册在宿主作用域时，工具会进入共享注册表，普通 Worker Session 也会看到 `worker_*`。
- 结果游标分两种：`observedSeq` 由轮询推进；`handledSeq` 只在主 Agent 调用 `worker_update handledThrough` 时推进，且只能取某个待处理 turn 的 `endSeq`。
- 只有 `final=true` 的 turn 是 Worker 的回复。宿主崩溃后被关闭的 turn（`interrupted`）或缺少结束边界的 turn（`interrupted-unclosed`）都不是结果，主 Agent 在原 Session 请它继续。
- 打开后不再运行、连续 3 次轮询都不动的 turn 记为中断，进入通知。
- 会话列表里的 `asOfSeq` 只是下限：冷 Session 的投影缓存在崩溃后可能落后很多。读取前按 `session/page` 拒绝越界游标（`gateway/bad-request`）这一行为向上探测并二分出真实游标；稳定后每次只多一次探测。
- 通知用 `queue`：主 Agent 忙时等当前 turn 结束，单独开一个 turn 处理，避免混进正在回答别的事的 step。未确认的通知 120 秒后重发。
- 工作索引快照写进冻结的 bootstrap 段，只在新建 Agent 和压缩后刷新，不会每一步破坏前缀缓存。中间变化通过工具结果和通知传递。

## 操作边界

默认验证会读真实内容家，不执行默认入口。自动回归使用隔离目录；真窗口和模型请求仅在确认完全隔离后执行。已有未提交文件保持不覆盖。不改共享 GUI 或真实 LaunchAgent。
