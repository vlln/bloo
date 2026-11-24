# 主助手回放评测

评测读取真实 `cordis.patch.yml` 的 whale preset；不复制人格、不改提示词。每个 case 每次运行
独立创建 `.work/eval/run-*/` 下的 DSH_HOME、WHALE_HOME、WHALE_DATA、WHALE_LOG，随机本地端口，
只启动隔离 web 宿主，不启动桌宠、不连接真实 Worker。正常结束或错误都会停止自己的子进程并删除实例。
不要在运行中修改提示词；基线与候选必须使用各自固定的代码/提示词版本。

## 运行与结果

先按 AGENTS.md 配好 Node/SDK：**root npm install 在 SDK symlink 之前**。需要 dsh CLI 和真实
DeepSeek key（环境变量 `DEEPSEEK_API_KEY`，不要放文件、命令历史或仓库）。

```sh
node scripts/eval.mjs
node scripts/eval.mjs --case 'tone-*' --runs 3 --concurrency 2 --out .work/tone.json
node scripts/eval.mjs --compare evals/results/baseline.json
node scripts/eval.mjs --out evals/results/baseline.json
node scripts/eval-rescore.mjs --input evals/results/baseline.json
node --test tests/*.test.mjs
```

默认每条 3 次、并发 3，输出 `evals/results/<timestamp>.json`；每 case 通过率是通过次数/运行次数，
总分是 case 通过率的均值，维度分是维度内 case 的均值，不按 token 或 case 长度加权。
对比默认读取存在的 baseline，列出总分/逐 case 差值及以前全过而现在未全过的 case。
失败不会自动更新基线；只在审核结果后用 `--out` 明确保存。语气 judge 的成本也计入总 token/时延。
时延总数是各样本模型回合与 judge 的耗时之和（并发时不同于墙钟时间），不含启动。
退出码 2 表示宿主、网络、judge 或 harness 错误；行为断言失败只记分，不伪装成基础设施失败。

eval-rescore 仅用现有回复、工具调用、记忆与 judge verdict 重算当前 case 断言；不会启动 DSH 或调用模型，
不需要 key。默认原地更新，或用 --out 指定另一个已有目录中的文件；保留原始时间、token 和时延，另记
rescoredAt 与相对旧分数的 comparison。promise 的交付声明正则排除同一短分句内的否定表述，
不是通用语义判分；跨分句的真实交付声明仍会被拒绝。

`scripts/eval/stubs.mjs` 只在 eval overlay 中替换 preset 的 main-tools 插件：调用真实注册器以保留
14 个工具的名称、schema、description，然后换 execute。`note`、`skill` 与扩展工具不在这个插件里，回放时是真实实现，
只写隔离内容家；文件断言、追加轮次和 growth 维度见 [用法原语](../3-architecture/memory-and-automation.md) 第 4 节。SDK `read` 保持真实，case 只引用隔离工作区文件；
这不是文件系统沙箱，不要运行未经人工审核的输入。
默认返回 `{ok:true,status:"accepted",work:{...}}`；work_list 返回 seeded tasks；work_stop/send_message
返回 needs_confirmation，不发生外部副作用。remember add/correct 在隔离 ledger 上调用真实 memory spec，
用于核对 provenance/confidence；有 canned result 时不写账本。**这不是确认 UI 或 Worker 执行的端到端测试。**

每条结果含按顺序的实际 SDK tool/call（name、解析后的 args）、最后回复原文、firstAction、tokens、steps、
latencyMs、memoryBefore/memory 与 errors。messages 保留所有 assistant/message 文本；安静、长度与禁用词
检查覆盖整轮可见输出，不只最后一句。安静判断复用生产 isSilentOutput，包含零宽字符与括号静默标记；
`<silence/>` 在主房间不做额外宽免。先说话再调工具算 firstAction=reply。

## case JSON 契约

`evals/cases/*.json`，验证逻辑在 `scripts/eval/core.mjs:validateCase`，例子见种子文件。

| 字段 | 内容 |
|---|---|
| id | 唯一小写字母/数字/连字符 |
| dimension | routing / tool_correctness / interruption / quiet / memory / tone / growth |
| source | synthetic / boundary / real |
| setup.memory | `{id,text,source:"user"或"agent",scope?,kind?}`；用 MemoryLedger 写 `.facts.json`，保留给定 id |
| setup.tasks | TaskStore.create 的输入，至少 `{id,goal}`；每次新建 |
| setup.priorTurns | 可选 `{role:"user"或"assistant",text}`，作为实际消息事件写入隔离会话，不重新生成历史回复 |
| setup.files | 可选 `{相对路径:"文件内容"}`，种入隔离 workspace；不允许越界、隐藏路径或提示词/记忆视图文件 |
| input | `{kind:"user",text}` 或 `{kind:"wake",format:"promise"或"worker"或"inbox",text}` |
| stubs | `{工具名:{results:[JSON返回值,…]}}`；同一工具依次消费，耗尽重复最后一项 |
| expect.mustCall / mustNotCall | 工具名数组 |
| expect.firstAction | 工具名 / reply / silent |
| expect.args | `[{tool,subset?:{…},regex?:{参数名:"正则"}}]`；每条须匹配至少一次调用 |
| expect.silent / maxReplyChars | 无可见输出 / Unicode 字符数上限 |
| expect.forbiddenReplyPatterns | 禁止的回复正则数组 |
| expect.memory | 最终 ledger records 的 subset 数组，例如 `[{id:"fact-drink",confidence:"high"}]` |
| setup.notes / setup.skills | 可选：种入隔离笔记库的 `{相对路径:"内容"}`，以及用 SkillStore 写入的用法草案数组 |
| input.followups | 可选 `[{text,newSession?}]`：第一轮之后继续发的真实输入；`newSession` 换新会话 |
| expect.files | `[{root,path,exists?,count?,created?,unchanged?,contains?,notContains?,frontmatter?}]`，root 为 notes / skills / workspace |
| expect.judge | tone 必填 `{reference:"参考答案"}` |

tone 用 `evals/tone-rubric-v2.json`，固定 id whale-tone-v2、模型 deepseek-chat、temperature=0；结果记录 rubric id。
judge 接收本轮 user/wake 文本、seeded priorTurns、初始记忆、任务与工作区文件，以及实际工具调用、
返回值和回复；不把没有消费的 stub 当成证据。每个 judge 结果保存 context，便于核对“编造”的来源。
改 rubric 要新版本。确定性断言和 judge 必须同时通过；不因现有助手表现差而降低断言。
`source:real` 导入的 expect.TODO 必须人工删除并标注后才可运行。

唤醒文本来源：`life.mjs` 的 watchPromises.enqueue、Worker 工作变化提醒、wake 收件箱拼接。
种子保留零宽 `\u200b\u200b[wg] ` 前缀，promise refs、Worker formatWork 内容与生产格式一致。
无变化 inbox 是有一条“状态无变化”入箱后的检查；真正空收件箱在生产直接跳过模型。
插话 case 是已有对话/任务状态下的下一次输入，不模拟正在流式输出时的取消竞态。

## Sam 的 Mac：导出 → 脱敏 → 标注 → 入库

1. 在 Mac 上找到主房间 session id（内容家 state/DSH 会话列表核对，不猜），把当前 web 启动认证 URL
   留在仓库外的私有文件。用现成运行宿主只读导出，不启动/重启真实服务：

   ```sh
   node scripts/eval-export.mjs --startup-file "$HOME/private/dsh-url.txt" --session MAIN_ROOM_ID
   node scripts/eval-import.mjs --input "$HOME/whale-eval-exports/EXPORT.json"
   ```

   exporter 通过 RemoteTarget.fetchHistory 完整向后分页 SDK durable events，与 life.mjs:readSession
   一样去重排序；不导出 cookie/认证 URL。默认原文在仓库外 `~/whale-eval-exports/`，0600。
2. importer 默认写仓库外 `~/whale-eval-imports/<timestamp>/`，拒绝仓库内输出。
   支持 `{events:[...]}`、`{records:[{event:…}]}` 或 event 数组，按 user/message（user/sdk/headless）
   切分到下一个用户输入；关联 callId/toolCallId 收集随后 tool/result 作为 stubs，并保留前文消息。
   自动遮盖 key、密码/验证码标记、Bearer、敏感字段、URL、邮箱、手机号、身份证、home 用户名。
   **自动脱敏不等于匿名化完成**：人工检查专有名词、地址、文件内容、工具结果、历史消息和关联身份。
3. durable events 不保证包含历史记忆/任务快照。可在导出 JSON 增补
   `memorySnapshots:[{seq,entries:[ledger record 或带 versions 的 entry]}]`、
   `workSnapshots:[{seq,value:work_list返回值}]`，只用不晚于该 turn 的最后快照。
   没有 workSnapshots 时使用先前录下的 work_list；缺失以 `memorySnapshotMissing/workSnapshotMissing`
   标出，**不能把现在的状态当成历史快照**。人工补齐或将 case 明确降为无状态边界例；不可静默猜测。
4. 在仓库外删除不相关敏感上下文，归一化任务 id/路径/历史快照，检查 memory 的来源是否仍准确，
   用语义相同的虚构素材替换身份信息。给每条唯一 id，选维度，删除 expect.TODO 并标注断言。
   各工具 canned 返回值要保持实际 schema，不把 host 的 needs_confirmation 改成已执行。
5. 人工复核通过后，仅复制脱敏且标注好的 JSON 到 evals/cases；先跑无模型 schema/unit tests，
   再跑 `--case` 三遍，检查 artifacts；真实原文、导出/导入目录、认证文件、日志永不入库/patch。

## 交付门禁的真实宿主测试

交付门禁另有真实 DSH 脚本测试：已有 DSH/SDK、`DEEPSEEK_API_KEY`，并在本机 Docker 预装带
Git 的 Node 24 镜像后，把其 `仓库@sha256:摘要` 作为 `WGB_DELIVERY_TEST_IMAGE`，再运行
`node --test tests/delivery-real-dsh.test.mjs`。测试启动隔离宿主，使用真实 Worker、独立模型和容器复跑；
不配置密钥或镜像时普通 Node 套件跳过此项。

## 在线产品指标

TaskStore.readWork 的 `reviewMetrics` 不替代 Worker diagnostics.successRate：
- acceptanceRate = accepted delivery cards / decided delivery cards（accept 或 request_changes）。
- firstPassAcceptanceRate = 首张已决定交付卡就 accept 的任务数 / 至少有一次交付决定的任务数。
- interruptionsPerTask = 非 nativeQuestion 的 question 卡数 / 全部任务数；仅计关联任务的 ask_user 卡，
  不含 Worker 原生权限/补问或没有关联任务的全局确认卡。

同时暴露 accepted、decided、firstPassAccepted、reviewedTasks、interruptions 原始计数；无分母为 null。
未决定卡不进入验收分母；重读、重试与 after 分页不重复计数。所有历史任务（含完成/取消）参与统计。
