# 工程约束（给改这个包的人和 agent 看，不是给用户）

基线：dsh `0.2.1-rc.4`，2026-10-30 由 Mason 在隔离 `DSH_HOME` 实测。

## 安装通道是硬约束

- **本地目录安装是 `link:`**：包在 profile 树外，Node 从包的真实路径向上找不到官方包。
  现状 `index.mjs` 没有 import 官方包，所以能装；**v2 一旦 import 官方包就炸**
  （实测：`import z from '@deepseek-ai/schemastery'` → `Cannot find package`）。
- 因此正式通道只能是 **git 源 / tarball / npm 预构建**；本地开发要改代码时，先把 SDK link 进
  本包自己的 `node_modules`（配方见 make-dsh-plugin `references/13-gotchas.md` 1）。
- **profile 名用 `web`**，或从 web 模板建的自定义 profile。实测：自定义名首次用 `dsh plugin`
  初始化只拿到 `dsh-base`，没有 `dsh-web-app`，Web 起不来。
- **同版本重装是静默 no-op**：`dsh plugin --profile web add <同名同版本 tarball>` 不会替换
  已装的代码，profile 里跑的还是旧的。实测（2026-10-30，rc.4，pnpm 11）：改了 `life.mjs`
  后原版本重装，装进 profile 的文件仍是旧内容；改成新版本号后才生效。验证安装是否更新，
  直接 `grep <你刚改的代码> profiles/<p>/node_modules/<包名>/<文件>`，别信命令成功。
  升级时先清锁文件里的旧 tarball 引用：`pnpm remove <包名>` 再 `pnpm add <新 tarball>`
  （旧 tarball 已删时直接 add 会报 `ENOENT ... .tgz`）。

## 装后必查四项

1. `dsh --profile <p> --dump-config | grep -A3 'preset-whale'` —— 行在，子行 10 个。
2. Settings → Agent 预设 —— 卡片存在且**没有诊断文案**（"加载失败 / never started"）。
3. 抓一次真实请求 —— system prompt 里有 persona 全文，`agent-preset/selected: whale`。
4. 做一次负控 —— 故意写坏一个名字，确认失败可见（见下）。

## 两种静默失败（v2 必须处理）

| 失败 | 现象 | 危险度 |
|---|---|---|
| preset 子行写错 | 模式从 picker 消失；只在 Settings 里有诊断 | 中：用户看得见"没了" |
| **宿主行 import 失败** | **模式照样在、照样能用**，只有 boot 一行 warning | **高**：自主性/记忆静默死掉 |

第二条是产品级风险：她看起来活着，但其实没有"作息"。

**对策（v2 采用）**：preset 里至少引用一个本包自己的 entry，让模式依赖包的加载。
包坏了 → 模式直接不可用，而不是"能聊天但没有生命"。

**已实测（2026-10-30，rc.4）**：加自引用行后，包 import 失败 → 模式从 picker 消失、
Settings 留诊断、marker 0 行；SDK link 正常时 → marker 2 行（宿主行 + preset 子行，
都在 boot 阶段）。未加自引用时宿主行坏掉，模式**仍在且可用**。

**副作用与决定**：自引用会让 `index.mjs` 在两个作用域各挂一次。生命周期状态（定时器、
日记 store）只能有一份 → **apply 用模块级单例，第二次直接 no-op**（DSH 生态的常规做法）。
若将来确实需要按作用域区分的状态，再拆成「生命周期包 + 模式包」两个包。

## 开发安装配方（已实测）

```sh
cd ~/Project/dsh-plugins/whale-girl/next
DSH_AI="$(dirname "$(dirname "$(dirname "$(realpath "$(command -v dsh)")")")")"
mkdir -p node_modules
ln -sfn "$DSH_AI" node_modules/@deepseek-ai
node -e "import('@deepseek-ai/schemastery').then(m => console.log('sdk link ok:', typeof m.default))"
```

- link 整个 `@deepseek-ai` 目录一次就够，不用逐包。
- `node_modules` 不进仓库，`pnpm pack` 会自动排除。
- **tarball 安装不需要这步**：装进 profile 树内，官方包由宿主解析。实测验过：
  新 profile 直接装 tarball，boot 干净、marker 2 行、picker 有鲸鱼娘。

## 其它

- 官方 14 个被引用的包在 rc.4 全部存在，工具面按真实请求的 19 个工具核过，不是按名字核。
- 未直接跑到：`compaction-basic`、`tool-result-pruner`（要长上下文）、`agent-instructions`（工作区无 AGENTS.md）。
- 证据目录：`mason-verify/`（不在本包内）。

## 纪律（不随版本变）

- **禁止全局 pkill**（`pet.py` / `dsh`）。只杀自己记下的 pid，或只匹配自己隔离目录的 pattern；
  测试进程必须带独立 `WHALE_DATA` / `WHALE_LOG`，绝不对真实会话发测试话。
- **PyObjC 两条硬规矩**：子类调父类一律 `objc.super(类名, self)`（Python 的 `super()` 会让宠物
  SIGABRT）；带参数的 selector 必须以 `_` 结尾，一个冒号一个参数（`talkImagePath_`、
  `stageAttachmentBytes_mediaType_suffix_`）。名字不对只在建真实窗口/对象时才炸。
- **宠物半的改动必须真开一次窗**（打开 → 关闭 → 再打开 → 输入 → 键盘回车发送）。离屏渲染只跑
  `drawRect:`，不跑 `updateTrackingAreas`、首响应者链和鼠标进出，所以它永远是绿的、不能当验收。
- **样式只写在 `theme.py`**：颜色、字号、圆角、间距、时长、图片尺寸上限都在那里，
  绘制代码里不出现字面量；`motion/verify.py` 的 style 项会扫 `pet.py` 与 `rich.py`。
- **截图必须来自真窗口**（`screencapture -l <windowid>`）。离屏图可以当参考，不能当"实测通过"。
  截屏失败先怀疑"窗口还没落位"：加 0.8 秒再拍，别急着判定画不出来。
- **网页是后台**：不隐藏原生时间、用量、工具、思考、模型与权限控件；桌面才是前台。
- **小窗是她的嘴，不是终端日志**：工具产出不自动进对话，只有她自己在回复里写出本地图片路径
  （或 markdown 图片语法）才会被画出来。
- **发版顺序固定**：`./verify.sh` 全绿 → 打包 → 用**绝对路径**的 tarball 安装。
  相对路径会被 pnpm 当成 GitHub 仓库去 resolve，失败时还会把插件从 profile 里摘掉。

## 现在的事实（路径与运行方式）

| 东西 | 值 |
|---|---|
| 仓库 | `~/DeepSeek Bot/whale-girl-bot`（有 git；`reference/` 是外部克隆，不入库） |
| 内容家 | `~/WhaleGirl/home`（`workspace/`、`sessions/`、`cache/talk/`、`pet.log`） |
| 应用家 | `~/.whale-girl`（profile `whale-day`、插件、`integrations/`） |
| 宿主 | `http://127.0.0.1:54379`，端口由 LaunchAgent 启动命令里的 `--port 54379` 固定 |
| 宿主的地址与密钥 | `<内容家>/ui.json`（`url` / `origin` / `secret`，每次启动换） |
| 桌宠 | LaunchAgent `gui/501/com.whalegirl.pet`，plist 在 `~/Library/LaunchAgents/` |
| 重启桌宠 | `launchctl kickstart -k gui/501/com.whalegirl.pet` |
| 桌宠代码 | 从仓库直接跑（`desktop/pet/run.sh`），改 `.py` 重启即生效 |
| 插件代码 | 必须打包安装（`life.mjs`、`index.mjs`、`lib/client.js`），装完要重启宿主 |

宿主的默认端口是 3080，而 3080 在这台机器上被另一个 harness（`~/agent-space`）占着；
所以启动命令必须带 `--port`，缺了就会 `EADDRINUSE` 起不来（表现是桌宠一直"离线"）。

## 验证与发版

```sh
./verify.sh                 # 语法 + PyObjC 规矩 + 渲染 + 真窗口交互 + 动作库，约一分钟
./scripts/release.sh        # 先跑 verify.sh，再升版本、打包到 dist/
./scripts/deploy.sh         # 用绝对路径装进 profile，重启宿主与桌宠，探一次 recent
```

`verify.sh` 里凡是开窗的项都是隔离实例（独立 `WHALE_DATA` 与日志），不会动到你桌上那只。
`deploy.sh` 会写 `~/.whale-girl` 并重启进程，需要放行一次。
