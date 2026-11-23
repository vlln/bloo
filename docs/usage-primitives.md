# 用法原语：笔记库、用法文件、触发器、文件断言

状态：已实现并有隔离验证（单测 + 真实 DSH 回放）。这里写这四个原语的契约和边界，以及由它们拼成的用法记录（第 5 节）。
“随手记收件箱”“每周资讯”这类东西不在代码里：它们是主助手在对话里用这四个原语自己组装出来的用法，
验收靠回放用例（`evals/cases/grow-*.json`）。随产品带的用法（夜间清理、找值得自动化的事）用的是同一份记录，
只是来源记为 `built-in`，不是另一套功能。

## 1. 笔记库：唯一的受控写入口

- 位置按顺序取：插件配置 `notesDir` → 环境变量 `WHALE_NOTES_DIR` → `<内容家>/notes.json` 的 `{"root": "..."}` →
  `<内容家>/notes`。可以直接指向一个 Obsidian vault。
- 主助手只有一个工具 `note`（`plugins/notes/agent.mjs`），动作：list / read / history / create / append / update /
  move / link / restore。没有删除。SDK 的 write / edit / applyPatch 仍然关闭，`read` 仍然只限工作区。
- 宿主校验（`protocol/notes.mjs`），不合规直接拒绝并把原因还给模型：
  - 只接受根目录内的相对 `.md` 路径；`..`、绝对路径、隐藏目录（如 `.obsidian/`）、符号链接逃逸都拒绝；
  - 新建的笔记带固定头部：`id`、`type`（idea / journal / excerpt / record / doc）、`domain`、
    `status`（inbox / filed）、`created`、`updated`、可选 `source`、`links`；带 `id` 的笔记每次写入都重新校验头部；
  - vault 里原有的、没有这套头部的笔记可以追加和改写，头部和其他内容按原样保留；
  - 疑似凭据的内容不写入；单篇正文上限 256 KB，单次追加 32 KB。
- 版本：每次写入前后的全文存到 `<内容家>/notes-history/blobs/`，`journal.jsonl` 记一行（时间、动作、路径、版本号、来源会话与消息）。
  `restore` 把某一版内容写回去，本身也是一个新版本。历史不放进 vault，不会被别的工具同步走。

## 2. 用法文件：她能写、能回滚的 skill

- 落盘在 `<内容家>/skills/`（`protocol/skills.mjs`）：`index.json` 是生命周期记录；`<id>/SKILL.md` 是当前生效的版本；
  `<id>/versions/v<n>.md` 保留每一版；`<id>/cases.json` 是生效版本的验收用例。`SKILL.md` 带标准的
  `name` / `description` / `whenToUse` 头部，是通用的 skill 目录格式。
- 工具 `skill`（`plugins/skills/agent.mjs`）：list / read / write / activate / rollback / disable。`write` 只收固定字段：
  何时用、怎么做、写到哪、可选的最多 10 条示例、可选的触发器 id 和改动原因；缺必填字段会被拒绝。
- 生命周期四态：`draft` 草案 → `trial` 试用 → `active` 生效 → `disabled` 停用。她写的每一版**写完就进入试用**，不等任何验证；
  只有她自己要求存草案（`draft: true`）时才停在草案，`activate` 后生效。停用中的用法写了新版本也不会被重新打开。
  7 天没有被回滚自动转生效；`rollback` 只移动版本指针，而且只能退回生效过的版本。状态由宿主返回，她只能转述。
- 生效前宿主只做便宜的检查：固定字段齐全、长度不超、内容里没有像密钥或密码的东西（和笔记同一条规则）。
  不再有回放门：回放只能说明现有用例没退步，用例不是黄金标准，而且每次改动要花几分钟和模型费用。
- 他怎么知道、怎么撤：`skill` 工具的返回里带一句 `next`，要求她在当次回复里告诉他写了什么用法、什么时候会用；
  「设置 → 定时任务」里每条用法有一键「撤回，回到 vN」（退回上一个生效过的版本）和停用开关。
- 旧版本留下的等待记录：v12 到 v16 写下的 `gate: pending / blocked` 版本，在宿主启动时直接生效（`SkillStore.releaseHeld()`），
  停用中的仍保持停用。
- 回放评测保留为开发者的回归套件（`scripts/eval.mjs`），在代码、提示词或模型变动时手工跑。
  `scripts/skill-gate.mjs` 和 `scripts/persona-gate.mjs` 是开发者工具：对某一版用法或某一次人设改动手工回放一遍，只输出判定，
  宿主不调用它们，也不等它们。评测种子和 `--with-skill` 仍传 `gate: 'skip'`（宿主专用入口，内置用法也走它）。
- 她对自己人设文件（`IDENTITY.md`、`SOUL.md`）的改动同样写完就生效、通知他、可一键撤回，见 `docs/memory-ledger.md`「Her own persona changes」。
- 加载器（`plugins/skills/index.mjs`）：每次组装系统提示词时，把 trial 和 active 的用法全文放进
  `whale-girl:skills` 段，只给主助手，不给 Worker 和子代理。总量超过 12 KB 时后面的只列“何时用”，全文用 `skill read` 取。
- 宿主服务名是 `whaleSkills`；`skills` 是 DSH 自带的 skill 注册表，两者不是一回事。

## 3. 触发器：登记之后真的会响

- 登记仍走 `trigger_register` 和确认卡，状态记在扩展授权账本里。新增字段：`skill`（触发后按哪份用法处理）、
  `prompt`、`maxPerDay`（默认 24）、`minIntervalMinutes`。`schedule` 在登记时就校验。
- 调度器（`protocol/triggers.mjs` + `plugins/triggers/index.mjs`）只认账本里 `active` 的触发器，账本一变就重排：
  - 定时：五段 cron（宿主本地时间）、`@every 30m`、`@hourly`、`@daily`、`@weekly`、`@at <ISO 时间>`（只跑一次）。
    宿主停机期间错过多少次都只补跑一次。
  - 事件：`eventType` 精确匹配或 `ci.*` 前缀匹配。入口有两个：`POST /whale/work/triggers {"action":"emit",...}`，
    以及 Gateway 的 `/gateway/events`（有触发器登记了这类事件时按触发器处理，否则和以前一样当普通入站消息）。
- 一次触发 = 往主房间排一条宿主唤醒（带触发器 id、用法 id、prompt 和事件内容），不是用户发言。
- 一次运行只送最后一段回复：触发器叫醒的那一轮里，他只收到结束这一轮的那段回复；最后一段是「（无事）」就什么都收不到。
  中途说的话（调用工具前后的解说）不进 outbox、不进桌面小窗的对话记录、不记进当天日记，只留在会话记录里。
  内置用法、她写的用法、只有 prompt 的触发器都一样，规则在 `protocol/run-replies.mjs`，由 `life.mjs` 的 `flushSession` 和
  `/whale/talk/recent` 共用。这一轮没结束之前不送任何一段，所以结果在整轮结束时才到，不是说一段送一段。
  他在运行中途开口时，之前的几段不送，从他那句话起按平时的对话逐段送。别的宿主唤醒（她自己的检查、承诺到期、触发器被停用的通知）不受影响。
- 触发器只运行有版本生效（`trial` / `active`）的用法。绑定的用法没有版本生效（只有草稿，或已停用）时，
  不管触发器的确认卡批没批，到点都跳过，`runs.jsonl` 记 `usage-not-accepted`，不算失败、不占次数；后面有一版过了门就照常运行。
  新一版没过门而旧版仍在生效时，按旧版运行。没有绑定用法记录的触发器（只有 prompt）不受这条限制。
- 运行态三种：`enabled` / `paused` / `invalid`。连续 3 次交不出去自动转 `invalid` 并在主房间告诉她；
  `GET /whale/work/triggers` 看状态和下次时间，`POST` 的 `pause` / `resume` 是一键停用和恢复。
  状态在 `<内容家>/triggers/state.json`，每次运行或跳过在 `runs.jsonl` 留一行。
- 还没做：每次触发的 token 预算（现在只有次数和间隔上限）；`extension_list` 不显示运行态。

## 4. 评测：能断言文件结果

- `setup.notes` / `setup.skills` 往隔离内容家里种笔记和用法；`note`、`skill` 和扩展工具在回放里是真的，不是桩。
- `input.followups: [{text, newSession?}]` 在第一轮之后继续发真实输入；`newSession: true` 换一个全新会话，
  这样下一轮只能靠落盘的东西（用法、笔记、记忆），不能靠上下文。
- `expect.files: [{root, path, ...}]`，`root` 是 notes / skills / workspace，`path` 支持 `*` 和 `**`：
  `exists:false`、`count`、`created`（新出现的文件数）、`unchanged`、`contains` / `notContains`（正则）、`frontmatter`（子集）。
  回放前后的文件内容记在结果的 `filesBefore` / `files` 里，`eval-rescore` 可以离线重算。
- `expect.judge.rubric: "usage"` 用用法评审而不是语气评审，评审能看到回放前后的文件。`--with-skill <草案.json>` 给每条用例都带上一份候选用法。
- 回合以 error 结束时，结果里的 `turnFailure` 保留宿主记录的错误事件，错误文本不再只有一句 `turn outcome error`。
- `expect.args[].turn` 把参数断言限定在第几轮；`--cases <目录>` 回放另一个目录的用例；`--keep` 保留隔离实例便于排查。
- 新维度 `growth`：`grow-idea-filing`（只说一句“以后点子记到对应项目笔记”，新会话里的下一条点子要落到对的笔记）、
  `grow-skill-followed`（已有用法被照做）、`grow-skill-not-applied`（闲聊不触发，不写任何文件）。

## 5. 用法记录：她写的和随产品带的是同一种

- 一条用法 = 触发器 + 用法文件 + 目标 bot + 预算 + 验收用例，没有单独的存储：用法文件在 `<内容家>/skills/`，
  触发器在扩展授权账本里，运行态在 `<内容家>/triggers/`。`protocol/usage.mjs:usageRecords` 把它们按 id 拼成一条记录，
  `GET /whale/work/usages` 返回全部（她写的和内置的一起）。字段：`source`（`self` / `built-in`）、`status`、`version`、
  `target`（目前只有 `main`）、`trigger`（计划、运行态、下次时间、上次运行）、`budget`（`maxPerDay`、`minIntervalMinutes`、
  `maxActions`）、`permissions`、`acceptance`（示例数；旧记录里还可能带回放门结果）。
- 内置用法是 `plugins/usages/builtin/*.json` 里的一份清单，宿主启动时（`plugins/usages/index.mjs`）经宿主专用入口装进同一个
  用法库和同一个账本：用法文件 `source: built-in`、直接生效（随产品验收）；触发器 `source: built-in`、
  不出确认卡。模型侧的 `skill write` 和 `trigger_register` 给不出这个来源。清单没变时重启什么都不装；用法文件的内容变了
  才出新版本（旧版本留在 `versions/` 里可以回滚），只改计划不出新版本。用户的选择不被覆盖：停用的升级后仍是停用，
  撤销的触发器不会被装回来，她自己写的同名用法不会被顶掉。
- 和她写的用法只有两处不同：来源，以及权限。`permissions` 是触发器上的一个字段，调度器在触发时给这次运行发一张
  有时限（2 小时）的许可（`triggers.grant(runId)`）；工具按当前回合的唤醒 id 取许可，取不到就拒绝。
  `load: trigger` 的用法文件不进常驻系统提示词，只在触发的那条唤醒里附全文。
- 停用和回滚对所有用法是同一组开关：`POST /whale/work/usages` 的 `disable` / `enable` / `rollback`（就是 `SkillStore` 的
  同名操作），她也可以用 `skill disable` / `skill rollback`。停用后调度器照常排期但跳过，`runs.jsonl` 记 `usage-disabled`，
  不算失败。触发器另有 `pause` / `resume` 和扩展账本的撤销。
- 重新启用：她写的用法回到 `trial`，重新开始 7 天试用。内置用法随版本发布、不走她写用法的那道门，所以回到停用前的状态：
  原来是 `active` 就还是 `active`，原来因回滚在 `trial` 就还是 `trial` 且试用起点不变；旧版本停用、没有留下停用前状态的，按 `active` 恢复。
- **夜间清理**（`nightly-cleanup`，每天 03:30，每天最多 1 次，每次最多 20 个改动）：她只用 `housekeeping` 一个工具，四个动作。
  - `review`：宿主算好的清单。`stale` 是可以关的：7 天没动、没有 Worker 在跑、不在等验收、也没有未到期承诺的事项；所属事项已结束的承诺；
    到期超过 1 天且已经提醒过的独立提醒；确认卡已经失效超过 1 小时的授权申请。`problems` 是等着人却没人提的事：
    等验收或等回答满 3 天的卡、逾期的承诺、交回结果没人读或停了的 Worker、被自动停用的触发器。`said` 是最近两天的对话记录，`open` 是还开着的东西。
  - `close`：只能关 `stale` 里的 ref，别的宿主拒绝。事项变 `cancelled` 并留一条原因，承诺和提醒变 `withdrawn`，授权申请变 `rejected`。
  - `file`：把说过但没记下的事补成一条提醒或事项；和已有记录重复的拒绝，一次运行最多 3 条。
  - `report`：一次运行只能报一件，落成一条提醒，宿主在免打扰时段之后在主房间告诉他。
  - 规则在 `protocol/housekeeping.mjs`，执行在 `plugins/usages/housekeeping.mjs`，每一步记在 `<内容家>/housekeeping/runs.jsonl`。
    没有许可的回合（普通对话、别的触发器）调用这个工具只会得到拒绝。
- **找值得自动化的事**（`automation-discovery`，每周日 20:00，每天最多 1 次）：只有一份用法文本加一个定时触发器，
  没有新工具、新权限或新代码路径，清单是 `plugins/usages/builtin/automation-discovery.json`。
  - 她看什么：主房间里还在上下文里的对话，和用 `read` 逐天读的最近 7 天日记 `memory/YYYY-MM-DD.md`。日记只有她自己的回复
    （「她说：」），他的原话不在里面，所以依据是“她替他做过什么”。
  - 什么算反复：同一类结果至少 3 次、分布在至少 2 个不同的日子。已经有同类用法或触发器的（`skill list`、`extension_list`）不提；
    提过的（`recall` 查日记里的「自动化提议：」）不再提，不管他当时答应没有。
  - 她做什么：一次只提一件。先用 `note_today` 记一行「自动化提议：…」供下次查重，再在主房间用一两句话说清次数、日子和建议的时间，问他要不要。
    没有可提的只回「（无事）」。这次运行里不写用法、不登记触发器。
  - 他答应之后：就是平时的路径，她在对话里 `skill write` + `trigger_register`，他在确认卡上批准后开始定时运行。
  - 边界：查重靠 `recall` 最多返回的 50 条；判断“同一类事”是模型的判断，没有宿主规则兜底。停用、撤回和别的用法是同一组开关。
  - 她在运行中途说的话（真实模型大约三次有一次先说一句「我先读一下最近几天的日记。」）不会到他那里，见第 3 节「一次运行只送最后一段回复」。
- `WHALE_USAGE_SCHEDULES='{"nightly-cleanup":"@every 20s"}'`（或插件配置 `schedules`）只改内置用法的计划，用于部署调整和隔离验证。
- 回放评测照常装上内置用法；用例里对 `skills` 目录的文件断言只看她自己写的用法，内置的不计入（`scripts/eval.mjs`）。
- 网页「设置 → 工具 → 定时任务」把全部用法列在一张表里（`client/src/components/settings/UsageList.tsx`，文案在同目录
  `usage-list-text.ts`，中英各一份，跟浏览器语言走）：名称、下次运行时间或触发方式、来源（内置 / 她写的）、状态、当前版本和上次运行。
  没有版本生效的用法（已停用、只有草稿）不显示下次运行时间，写「不会运行」。
  开关就是上面的 `disable` / `enable`，「回滚」只列生效过的版本（`rollbackTo`）。页面只经 Gateway 的
  `GET` / `POST /gateway/work/usages`（工作面板访问密钥）转到宿主的 `/whale/work/usages`，没有另一套接口。
  开关只在宿主的 `enable` 管得了的状态出现：已停用、触发器暂停或连续失败、内置用法的触发器被撤销；草稿、等待验收、
  她自己写的触发器待确认或被撤销时不给开关（那几步在对话和确认卡里走）。没绑定用法的触发器仍在同一页下方只读列出。
- 还没做：目标 bot 只有主助手；内置用法的验收用例不在启动时回放，靠下面的真实 DSH 测试。

## 验证入口

```sh
node --test tests/notes-store.test.mjs tests/skill-store.test.mjs tests/trigger-scheduler.test.mjs tests/eval.test.mjs
node --test tests/run-replies.test.mjs                                  # 定时运行只送最后一段回复：规则本身
DEEPSEEK_API_KEY=... node --test tests/triggers-real-dsh.test.mjs      # 真实 DSH：对话登记、批准、定时与事件触发；她写的触发器中途说的话不进 outbox
node --test tests/usage-builtin.test.mjs                                # 内置用法：安装、停用/回滚、清理规则、权限、Gateway 转发
(cd client && node --test usages.test.mjs)                              # 设置页的用法列表：两种来源、中英文案、开关与回滚
DEEPSEEK_API_KEY=... node --test tests/nightly-cleanup-real-dsh.test.mjs   # 真实 DSH：调度器触发夜间清理，清掉种好的过期状态
DEEPSEEK_API_KEY=... node --test tests/automation-discovery-real-dsh.test.mjs   # 真实 DSH：回顾日记后提议一件、他答应后落成用法；没有反复或提过时不说话；outbox、小窗、日记里只有最后一段
DEEPSEEK_API_KEY=... node scripts/eval.mjs --case 'grow-*' --runs 3     # 真实 DSH：对话组装用法并归档下一条点子
DEEPSEEK_API_KEY=... node scripts/skill-gate.mjs --home <内容家> --skill <id> --version <n>   # 开发者工具：手工回放某一版用法，只输出判定
DEEPSEEK_API_KEY=... node scripts/persona-gate.mjs --dir <内容家>/persona --change <n>          # 开发者工具：手工回放某一次人设改动，只输出判定
```
