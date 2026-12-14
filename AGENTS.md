# whale-girl-bot · 工程规则

> 上级：`../AGENTS.md`、`../AGENTS.local.md`；本机覆盖见 `AGENTS.local.md`。
> 产品使用见 `README.md`；工程职责地图见 `docs/project-layout.md`；日常开发与沙盒热更流程见 [开发工作流](docs/4-operations/dev-workflow.md)；近期跨会话错题本见 [LESSONS.md](LESSONS.md)。

## 产品理解与文档权威

- 产品定位先读[产品基准](docs/product-baseline.md)：常驻个人 Agent 是主体，人格是表达层，桌宠是前台；不要反过来理解成宠物加工具。
- 用户只面对同一个主助手；内部会话、Worker、压缩与恢复由系统管理。连续对话与任务推进不是两条替代路线。
- 产品方向、局部设计、已有实现和验收结论必须分开写；有工具或有设计文档不等于完整闭环已实现。
- 旧文档里的“不做任务表”“记忆是唯一状态层”“不做多助手”不能据此否定持久工作状态或内部委派；冲突按产品基准解释。
- 文档索引见[文档导航](docs/README.md)；本文件只维护工程约束，不重复产品定义。

## 范围与边界

- 本仓库维护 bot 主线；目录整理不等于重组业务代码，不顺手改产品行为、版本或安装渠道。
- 代码仓库、内容家、应用家是三个边界；移动检出目录不迁移数据、不重写会话。
- 工程规则放这里；本机路径、部署参数、归档位置只放不提交的 `AGENTS.local.md`。
- `reference/` 是外部只读参考；`dist/` 是构建物，都不是业务源码的修改入口。

## 扩展方式（插件化边界）

- **后端新能力一律做成 Cordis 插件**：在 `host/plugins/<名字>/` 下实现，经 `cordis.patch.yml` 一行装配（profile 可停用或覆盖）；不往 `host/life.mjs` 里加新功能，改到 `life.mjs` 里的旧功能时顺手迁成插件。
- **App 不加载第三方界面代码**：在预期会增多的地方做数据驱动的扩展点——宿主插件登记条目（如资源库数据源、「后台」Agent），gateway 统一转发，App 统一呈现。
- **能力边界**：她只能新增内容（技能、执行器模板等配置与提示词，在用户授权的工具范围内，须当次告知、可撤回）；代码（驱动、通道适配器）、凭据与新的对外访问一律由用户安装与授权，不给她扩大自身范围的工具。
- **框架不替她做反应**：回执、状态、失败告知等是否发生由她判断；框架只保证能力存在，不写自动行为。

## 工件权限分层（拦截高自主性）

> 2026-12-05 与所有者确认的工作协议。判据是**爆炸半径**：越上游的工件约束越多下游产物，
> 其错误不可被测试发现（测试本身就照它们写），因此必须由人拥有。
> 自主性不拦截在「做」，拦截在「决策权上移」：推理和 diff 可以全程准备好，
> 但每一个分叉点的否决权在所有者手里。

| 层 | 工件 | Agent 权限 |
|---|---|---|
| L0 意图层 | spec / 架构文档、验收结论（`docs/`） | **只读**。发现矛盾时报告矛盾、给选项，不动笔 |
| L1 表达层 | 提示词、persona（`host/personas/`）、skills、世界观文件 | 只读；改动以 diff 提议呈现，所有者落笔或明确授权 |
| L2 机制层 | 工具表、协议形状、公开接口（whale-uri、envelope、工具增删）、Spec 契约断言与静态守卫 | 先给方案与取舍，所有者选定后才实现；严禁为换绿静默放宽断言或调高水位 |
| L3 实现层 | 代码内部、测试、管线 | 自主，含实现级设计判断 |

- **例外规则**：「删除一个东西」常常本身就是设计动作——删除需要替代语义，替代语义是机制层决策；
  实现过程中显露出机制层分叉时，停下给方案，不把第一个能跑的分叉当答案。
- 设计提问（「你怎么看」）不是执行指令：回答问题、给方案，等所有者拍板再动手。
- 越权的历史实例（2026-12-05 认领）：reminder attrs 自创结构、sticker_list 替代机制未经选择、
  心跳 quiet gate 违反已写定的 spec、VALUES.md 未经请示添加散文。评审时对照此表核对。

## 改动前后必查清单（防止“做好 A 忘了 B”）

> 2026-12-05 复盘：两天 94 个提交里，同一界面被连续返工、已定的决定被推翻后次日撤回、
> 版本号四处不一致且 CHANGELOG 无记录。问题不在单个改动，而在改完不回头核对相邻的约束。

**动手前**
- 先读与本次改动相关的已定决定：`docs/3-architecture/` 对应篇、`docs/ROADMAP.md`、本文件与域内 `AGENTS.md`。
  与它们冲突的改动，按上节「工件权限分层」停下报告，不先写再撤。
- 修 bug 先复现、找根因：同一现象第二次返工时，停止打补丁，回到「为什么上一次的修法不对」。

**改完后**
- 必跑 `npm run check`（静态架构守卫：版本号锁步、打包白名单、`host/life.mjs` 只减不增水位、文档断链、UI 守卫）与本域验收线（见「分域验收口径」）；动到 gateway、宿主事件或启动编排的，加跑真实 `.app` E2E（`npm run test:e2e`）。
- 回看同一功能的另一端：桌面改了，飞书/桌宠是否一致；host 改了字段，app 与测试是否同步；文档描述是否仍与代码一致。
- 一个提交只做一件事；提交说明写「为什么」，不写成多件事的清单。
- 每个 Milestone 收尾跑一次 `npm run review:churn`，按 [LESSONS.md](LESSONS.md) 执行「三振晋升」与过时规则「消融」。

**版本与发布**
- 日常修复**不升版本号**；只有所有者确认的发布才运行 `./scripts/build-app.sh --version/--bump`（同步四处版本号并同一提交写 CHANGELOG；`npm run check` 自动守卫锁步）。

**真实实例**
- 真实鲸鱼娘只从 `/Applications/Whale Girl.app` 运行（`./scripts/install-app.sh` 安装）；
  不从 `app/src-tauri/target/` 直接启动真实实例，否则任何一次构建都会覆盖正在运行的程序。
- 构建产物、临时图片、调试输出不放在仓库根目录。

## 安装与依赖解析

- 本地目录安装使用 `link:`；Node 按包的真实路径解析依赖，树外包不能假定能找到宿主 SDK。
  本包已有官方包 import，本地开发须先配置 SDK link；不靠向 manifest 填整套官方依赖解决。
- 分发使用 profile 树内解析的 git 源、tarball 或 npm 预构建；Web profile 从 web 模板创建。
- 同版本重装可能保留旧代码；必须核对安装目录的实际文件，不以命令成功代替生效证据。
  不为验证整理而升版本、删锁文件或重装真实 profile。
- tarball 安装路径应现场转为绝对路径，避免被包管理器误判为远端源。

## 开发链接（仅说明，不自动执行）

- 仓库根 `package.json` 不是 npm 包（`whale-girl-bot-repo`）；真正的包在 `host/`。
- `node scripts/dev-link.mjs` 把 `node_modules/whale-girl-bot` 链接到 `host/`，让测试里
  `import 'whale-girl-bot/...'` 能解析；`npm test` 会经 `pretest` 自动运行。
- 根 `devDependencies`（`@larksuiteoapi/node-sdk`）只为 `tests/` 里直接 import 它的测试服务；
  安装目录的 optionalDependencies 由 `host/package.json` 声明，二者分工不同。
- npm（非 pnpm）在根执行 `install`/`pack` 会向 `node_modules/@deepseek-ai` 链接目录里写包
  而 EPERM；开发装包用 pnpm，打包用 `npm pack ./host`（`--workspace` 需要 workspaces 字段，
  本仓库不设；`npm pack host` 不带 `./` 会被当 registry 包名解析）。

## 开发 SDK 配方（仅说明，不自动执行）

在仓库根运行；从 CLI 的真实入口求安装根，不依赖机器路径或外层 npm 布局。
入口布局以现场安装为准（例如 `lib/bin.js` 或 `bin/dsh.mjs`）；SDK 位于该安装根的 `node_modules/@deepseek-ai`。

```sh
DSH_BIN="$(node -e 'console.log(require("node:fs").realpathSync(process.argv[1]))' "$(command -v dsh)")"
DSH_ROOT="$(dirname "$(dirname "$DSH_BIN")")"
case "$DSH_BIN" in
  "$DSH_ROOT/lib/bin.js"|"$DSH_ROOT/bin/dsh.mjs") ;;
  *) echo "请先核对 dsh 入口布局" >&2; exit 1 ;;
esac
DSH_AI="$DSH_ROOT/node_modules/@deepseek-ai"
[ -d "$DSH_AI" ] || { echo "安装根内未找到 SDK" >&2; exit 1; }
mkdir -p node_modules
# 只在目标不存在时创建；已有目录或链接须先核对，不能强制覆盖。
if [ ! -e node_modules/@deepseek-ai ] && [ ! -L node_modules/@deepseek-ai ]; then
  ln -s "$DSH_AI" node_modules/@deepseek-ai
else
  printf '已有 SDK 目标，请核对：%s\n' "$DSH_AI"
fi
```

`node_modules/` 不入库；profile 树内的打包安装不依赖这条开发链接。

## 兼容代码的淘汰纪律

每处兼容代码（为旧格式、旧命名、旧协议保留的回退路径）必须满足三条，缺一不可入：

1. **写清出生证**：兼容分支旁必须有注释，写明它兼容的是什么旧形态、从哪个版本开始存在。
2. **写清死亡条件**：同一注释里写明它的移除条件——必须是一个**可判定的事件**（「当不再有 0.9 之前的会话存档被 resume」之类的可观测条件，或「主版本号 +1 时重审」），不允许写「以后有空删」。
3. **集中可审计**：所有兼容分支在注释中统一以 `COMPAT:` 前缀开头，使 `grep -rn "COMPAT:"` 一次列全。评审或主版本升级时按这个清单逐条核对死亡条件。

反例（禁止）：无注释的「顺手兼容」、正则里默默放宽的 `/^whale-(?:head-)?/` 式双侧匹配（正确做法：`COMPAT:` 注释 + 单列旧格式分支）、为「理论上可能存在的旧数据」防御而无人验证过的路径——未经观测证实的兼容分支视同死代码处理。

## 宿主与预设契约

- 保留宿主挂载与 preset 自引用：包加载失败必须让模式不可用并显示诊断，不能只剩可聊天的空壳。
- 同包在宿主与 Agent 作用域各挂载一次；生命周期计时器与 store 保持进程级单例，
  但 Agent 作用域的工具注册不能被生命周期 no-op 一起跳过。
- preset 的 `config.id` 是会话身份；不把变更显示文案当成改身份的理由。
- 经授权的隔离验证要核对：合并配置的预设行、无诊断的模式卡、请求中的人格与所选 preset，
  并用故意损坏的隔离副本证明加载失败可见；不要固定子行数量或 marker 次数作为通用契约。

## 分域验收口径

「做完」按改动的域判定，不是按感觉；各域的细化约束写在该域 `AGENTS.md`（[app](app/AGENTS.md)、[host](host/AGENTS.md)）。

| 域 | 验收线 |
|---|---|
| `host/`（插件包） | `npm run check` + `npm test` ＋ `npm pack ./host --dry-run`；挂载契约改动另走本文件「宿主与预设契约」的隔离核对 |
| `app/`（Tauri 壳） | 见 [app/AGENTS.md](app/AGENTS.md)：`npm run check` + build + SSR 测试 + 编排层改动真实 `.app` 首启 |
| `scripts/`、`verify.sh` | 改动路径引用后跑对应脚本到能验证的最近一步；deploy/release 的副作用段不执行（发布另行授权） |
| `docs/`、README、AGENTS | `npm run check` 通过（相对链接零断链） |

### 测试约定

- 完整测试分层、改动必补测试映射与反模式门禁见唯一权威文档[测试体系规范](docs/4-operations/testing.md)；任何代码改动与 Bug 修复交付前须逐条核对（禁止用假 mock 绕过真实 SDK、禁止 E2E 仅做 HTTP 200 探活、禁止胶水层静默吞错）。
- `tests/` 的用例必须数据隔离（tmp `WHALE_HOME`/fixture），不读真实内容家、不依赖本机路径。
- 不依赖本机环境的断言（时区、平台符号链接解析、PATH 布局）；需要时显式给定环境变量。
- 自包导入经 `node_modules/whale-girl-bot` dev-link 解析（`scripts/dev-link.mjs`）；
  写 `import 'whale-girl-bot/…'`，不写 `../host/…`。

## 桌面与呈现

- 桌宠前台是 `app/` 的 Tauri `pet` 窗口（WebGL 身体）；素材、分层档案与退役 PyObjC 版都在 `pet/`（见 pet/README.md）。
- 桌面交互改动需经授权用隔离真窗口验证打开、关闭、重开、输入和回车发送；
  离屏渲染不覆盖响应者链、tracking area 与鼠标进出，不能替代交互验收。
- 截图证据来自真窗口；离屏图只作参考。未获准开窗时明确报告未验收，不启动真实宠物补证据。
- 网页是后台，不隐藏宿主的时间、用量、工具、思考、模型与权限控件；桌面是前台。
- 小窗是她的表达，不是终端日志；工具产出不自动显示，图片由回复中的本地路径或 Markdown 引用呈现。
- （档案规则，仅 `pet/archive/` 适用）PyObjC 父类调用使用 `objc.super(类名, self)`；
  带参数的 selector 以 `_` 结尾；样式集中在 `archive/theme.py`，不在绘制逻辑散字面量。

## 验证与发布门禁

- **`./verify.sh` 默认读取真实内容家**；窗口子项使用独立数据和日志，不代表整个入口已隔离。
  具体默认位置见本机覆盖；运行前先读脚本和所调子项，核对每个数据入口。
- **迁移阶段只允许隔离数据测试，禁止直接 deploy/release 和启动真实服务**；
  不运行默认验证、不调用真实会话、不自动启动或重启宿主与桌宠。本轮文档整理不执行测试或服务。
- 后续获准测试时，内容校验显式指定隔离 `WHALE_HOME`；桌面使用隔离 `WHALE_DATA`、
  `WHALE_LOG`，宿主另用隔离 `DSH_HOME`；仅改一个变量不足以证明隔离。
- **隔离调试固定端口与防 HTTP 431 纪律**：长期手工调试实例应尽量固定 `WHALE_HOST_PORT` / `WHALE_GATEWAY_PORT`（减少浏览器 `127.0.0.1` 域下累积 30 天有效期的 `dsh-auth-*` Cookie），更新插件时优先定向更新包目录而非每次整删 `profiles/whale-day`；重启后台后须直接提供 `ui.json` 中带最新 `?token=` 的完整链接。
- 禁止全局 `pkill`；只处理本次记录的 PID，且先确认属于自己的隔离实例。
- 脚本的职责和副作用见工程地图；发布另行授权，按隔离验证 → 打包 → 核验包内容 → 安装处理。
  不把“文档整理已完成”写成“运行、兼容性或交互已验证”。
