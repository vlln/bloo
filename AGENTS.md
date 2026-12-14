# whale-girl-bot · 工程规则

> 上级：`../AGENTS.md`、`../AGENTS.local.md`；本机私有路径只放不提交的 `AGENTS.local.md`。
> 索引：[产品基准](docs/product-baseline.md) · [文档导航](docs/README.md) · [工程地图](docs/project-layout.md) · [开发工作流](docs/4-operations/dev-workflow.md) · [测试规范](docs/4-operations/testing.md) · [错题本](LESSONS.md)。

## 1. 产品与架构边界

- **产品定位**：常驻个人 Agent 是主体，人格是表达层，桌宠是前台；用户只面对唯一主助手（HEAD），内部会话、Worker、压缩与恢复由系统管理。旧文档与[产品基准](docs/product-baseline.md)冲突时以产品基准为准。
- **三边界分离**：代码仓库、内容家（`~/.whale`）、应用家（`~/Library/Application Support/whale-girl`）严格分离；`reference/` 只读、`dist/` 为构建物，均非源码修改入口。
- **后端插件化**：新能力一律做成 Cordis 插件放 `host/plugins/<name>/` 并经 `cordis.patch.yml` 装配；严禁往 `host/life.mjs` 新增功能（水位线只减不增）。
- **前端数据驱动**：App 不加载第三方界面代码；宿主插件登记条目，Gateway 统一转发，App 统一呈现。
- **能力与自动行为底线**：Agent 只能新增内容（技能/执行器模板，须告知可撤回），代码、凭据与对外访问一律由用户授权；框架只提供能力，不替她写自动反应。

## 2. 工件权限分层（决策权上移）

| 层 | 工件 | Agent 权限 |
|---|---|---|
| **L0 意图层** | spec / 架构文档、验收结论（`docs/`） | **只读**；发现矛盾报告并给选项，获准才动笔 |
| **L1 表达层** | 提示词、人设（`host/personas/`）、skills | 只读；以 diff 提议，所有者落笔或明确授权 |
| **L2 机制层** | 工具表、协议形状（`whale://` / envelope）、守卫与契约断言 | 先给方案与取舍，选定后实现；严禁为换绿放宽断言 |
| **L3 实现层** | 内部实现、测试、管线 | 自主执行并验证 |

- 「删除」通常附带替代语义，属机制层决策；设计提问（「你怎么看」）不是执行指令，先给方案再动手。

## 3. 兼容代码淘汰纪律

每处兼容回退分支必须使用可机检格式 `COMPAT(remove-by: X.Y.Z): <原因>`，由 `npm run check` 自动校验格式并在发版达到 `X.Y.Z` 时阻断构建（禁止无版本散文或“以后有空删”）。

## 4. 宿主与依赖契约

- 仓库根 `package.json` 非发布包，本体在 `host/`；`node scripts/dev-link.mjs` 建 `node_modules/whale-girl-bot` 链接（`pretest` 自动执行）。开发装包用 `pnpm`，打包用 `npm pack ./host`。
- 保留宿主挂载与 preset 自引用：加载失败必须显式不可用并展示诊断；同包在宿主与 Agent 作用域各挂一次，生命周期单例但 Agent 工具注册不得被跳过；preset `config.id` 是会话身份。
- 同版本重装必须核对安装目录内实际文件内容，不以命令返回 0 代替生效证据。

## 5. 分域验收与运行纪律

- **动手前**：先读对应域架构文档与域内 `AGENTS.md`（[app](app/AGENTS.md) / [host](host/AGENTS.md)）；同类现象第二次返工时停下查根因。
- **改完后**：必跑 `npm run check` 与对应域测试；回看同一功能的另一端（桌面/飞书/桌宠、host/app/测试）。
- **分域验收线**：
  - `host/`：`npm run check` + `npm run test:unit` + `npm pack ./host --dry-run`
  - `app/`：`npm run check` + `npm --prefix app run build` + `(cd app && node --test *.test.mjs)`
  - `docs/`：`npm run check`（相对链接零断链）
  - 网关 / 启动编排：`npm run test:e2e` + 隔离 `.app` 首启验证
- **隔离运行与发版**：日常沙盒统一用 `./scripts/dev-sandbox.sh`（详规见[开发工作流](docs/4-operations/dev-workflow.md)）；真实实例仅从 `/Applications/Bloo.app` 运行，禁止从 `target/` 直启，禁止全局 `pkill`。日常修复不升版本号；发布经所有者确认走 `./scripts/build-app.sh --bump` + `CHANGELOG.md`。
- **测试纪律**：`tests/` 用例一律使用临时 `WHALE_HOME` / fixture，自包导入写 `whale-girl-bot/...`；修 Bug 必先红后绿（Red → Green），严禁堆砌与实现同构的 mock 假绿单测，测试预算优先投向契约不变量、故障注入与并发长尾。
