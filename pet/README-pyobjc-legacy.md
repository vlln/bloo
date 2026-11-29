# 鲸鱼娘桌面身体（PyObjC 版，已退役）

> **状态：已退役。** 产品的桌宠前台上位替代是 Tauri 客户端的 WebGL pet 窗口（`app/`），
> 本目录保留为分层素材与动作档案，不再随包分发、不再由部署脚本启动。
> `pet.py`/`run.sh` 如需本机试跑仍可手动执行，但不是产品入口。

> 文档角色：桌面前台的局部说明，含历史机制描述；不是产品全貌或本次验收报告。定位先读[产品基准](../../docs/product-baseline.md)，职责见[工程地图](../../docs/project-layout.md)。
> 桌宠只呈现同一主助手的对话和工作事实，不独立维护任务、人格或调度。下文是源码机制说明，不替代隔离真窗口验收。

桌角的置顶小窗承担日常入口，旁边的气泡呈现消息。普通文字气泡按主题配置和文字长度定时关闭；展开内容或显示图片时不启动该关闭计时，见[气泡实现](archive/pet.py#L2389-L2400)。这与[桌面体验方案](../../docs/history/PRODUCT.md)中“不自动消失”的目标存在差异，不能把方案当作已实现行为。

## 它怎么知道她说话了

协议是 `<data>/outbox.jsonl`（一行一个信封，追加写）：插件在她每说完一句时
写一条 `{id, seq, at, session, kind, text, audience, refs}`，她自己说「（无事）」时不写。

壳侧：tail 这个文件，用 `adapters/pet.cursor` 记住读到第几行、按信封 `id` 去重，
从游标续投；气泡的折叠、展开和显示时长由渲染逻辑与主题配置决定，不固定为 6 秒。不为 outbox 另开端口，
`bubble.json` 只是它自己的本地状态（最近渲染的 id 与文本），坏了删掉即可重建。

## 入口

- **点她** → 桌面上展开对话面板（`GET /whale/talk/recent` 每 2 秒拉一次，`POST /whale/talk/say` 说话）。Esc 收起，再点开内容还在。
- **右键「打开对话」** → 打开 `<DSH_URL>#whale` 进网页房间，用来翻旧账。用 fragment 不用查询串，是因为 shell 启动时会把整个查询串（含 token）清掉，client 模块还没运行就看不到。
- **不说话时就只是她本人**：没有状态文字、不闪不弹。宿主写的 `<data>/state.json` 只用于排查调度，壳不读。

## 目录

| 路径 | 是什么 |
|---|---|
| `rig/` | v3 身体档案：See-through 真图层 + 自写变形渲染器；可回查、可再加工 |
| `archive/` | 前几代代码与素材，只读：PyObjC 壳（`pet.py` 系）、v1 精灵图身体、构建脚本、参考切图（`art-ref/`）、表情素材来源（`parts/`） |
| `README.md` | 本文件：机制说明 + 档案索引 |

**已退役，不再分发**：`pet.py`/`run.sh` 如需本机试跑可手动 `python3 archive/pet.py`，
但它已不是产品入口；产品桌宠是 `app/` 的 Tauri `pet` 窗口。

`rig/layers/` 和 `rig/expressions/` 都是**生成物**，别手改——改一次构建就覆盖回去。

## 分件身体 `rig/`（未接进窗口）

v1 的部件是从一整张图上**切**出来的近似；这一版的部件是**真部件**——用 See-through
单图分层模型（SIGGRAPH 2026）把立绘拆成语义图层，被遮挡的部分由模型补画完整。

美术现在是 `archive/parts/master/src.png`（第三代主图：1.79 头身、圆眼、蕾丝发带 + 侧边蝴蝶结 +
鲸鱼鳍 + 尾巴）。头身比和眼睛的口径见 [MASTER-SPEC.md](archive/MASTER-SPEC.md)。

```
rig/
  rig.html            渲染器本体（数学 + 绘制 + 对外接口，全内联）
  config.json/js      可调参数（骨骼/链条/弹簧/视差），js 是 file:// 的镜像
  drivers.json/js     动作设计：每根弹簧的目标公式
  showcase.html       工作台（单件 / 绑定 / 网格 / 时序）
  _selftest.html      热更新自检，跑完在页末打 PASS/FAIL
  layers/*.png        21 个图层（按绘制顺序编号）
  layers/layers.json  每层的偏移与尺寸（layers.js 是同一份数据的 script 版本，
                      给 file:// 用——那边 fetch 会被 CORS 挡掉）
  expressions/<id>/   表情特征层（九层 + meta.json），expressions.js 是它们的索引
  demo-idle.gif       一段动作示范
archive/parts/master/
  src.png             主图（5.jpg 正视图裁切）
  *.png               See-through 原始输出（22 层 + *_depth），含 src_head.png
archive/tools/rig-server.py         工作台服务（配置读写 / 构建 / 截图）
archive/tools/build_rig_layers.py   See-through PNG → rig/layers
archive/tools/build_expressions.py  表情面板 → rig/expressions/<id>
archive/tools/check_master.py       主图比例体检，换图前先跑
```


变形分三级，逐级叠加：

1. **躯干**——三根骨头（hips/spine/head），按 y 线性混合蒙皮，和 v1 同一套；
2. **链条**——前发、后发、裙摆、尾巴各一根柔性链：切线角
   `θ(s) = amp·s^power + tip·s^(power+1.6)`，沿弧长积分得到中心线位移，每个横带用
   「绕锚点转 θ + 沿弧长平移」的刚体变换。相邻带之间连续，所以是**弯曲**而不是整张图
   的仿射。`tip` 是一根更软的弹簧、目标是 `amp`，于是根部先动、尖端晚半拍再甩出去
   ——只有一根弹簧时整条链会像刚体一样整体转，没有鞭梢；
3. **局部**——手臂绕肩、虹膜跟随视线、眨眼纵向压缩；
4. **立体视差**——每层的 `depth` 标量（0=近、1=远），指针移动时按 `(depth-0.5)` 差速
   平移：越近走得越多、越远反向少走，形成纵深。

绘制走内部 **2× 超采样**再降采样：横带拼接必然有小于 1px 的重叠或缝隙，落在抗锯齿
边缘上会随姿态抖动成闪烁；放大到 2× 后降采样把半像素级瑕疵平均掉。

> 导 GIF 时**不要开抖动**。腿部那片裙影是全画面最大的一块平滑渐变，Floyd–Steinberg
> 会逐帧换抖动图案，看起来就是闪烁（实测腿部时间噪声二阶差 4.64 → 关掉后 3.10）。
> 用固定调色板 + `dither=NONE`。

`build_rig_layers.py` 做四处加工，都写在脚本注释里：

- **绘制顺序是试出来的，不是猜的**：尾巴必须排在**后发之后**（头发盖住尾巴），发带必须
  排在**前发之前**（发带下缘本来就被刘海压住）。这两条反向任何一条，合成误差都会从
  4.2 涨到 4.6 / 4.9。脚本跑完会合成一遍和原图比，`--check` 打印 MAE。
- **脸部清理**：See-through 的 `face` 层在刘海以上是一整片**头发色**而不是肤色，刘海一摆
  就会露出灰紫色块。用最近的可见肤色做距离变换填充，顶部按高度压暗模拟头发投影。
- **切掉 `topwear` 里的重复内容**：模型把整圈发带 + 蝴蝶结又画进 `topwear` 的前 400 行，
  和 `headwear` 重合五万像素，中间还有一段全空。按 y 切掉，不然发带会被画两遍。
- **清掉背景散点 alpha**：模型在整张画布上撒了 alpha≈6–40 的噪点，叠在白底上会把背景
  染灰。只保留离实体 8px 以内的 alpha。

- 重建误差 **4.33/255**（`--check`）。

**颜色不动**：实测逐层与原画的静态色差只有 ±1~2，逐层仿射拟合会退化（增益撞夹紧边界），
反而把画面带偏。真要调色得按层做「按亮度的曲线」，不是仿射。

```sh
python3 archive/tools/build_rig_layers.py --src ./parts/master --out ./rig/layers --check
open rig/rig.html?bg=dark            # 浏览器里直接看
```

调试参数：`?pose=1&fh=0.34&bh=0.26&sk=0.3&tl=0.3&aL=0.45&gx=11&blink=0.9` 冻结成指定
姿态（`fht`/`bht`/`skt`/`tlt` 是各自的尖端项）；`?notip=1` 关掉尖端滞后做 A/B；
`?seq=N&demo=1` 跑固定轨迹的 N 帧（指针扫动 + 戳一下 + 说话，用于出可复现的对比帧和 GIF）。

已知缺口：

- **发带 / 鳍 / 蝴蝶结是同一层**（`headwear`）。三者在 alpha 上连成一片、颜色又交叠，
  拆不干净，所以整层跟着头走。要让鳍像耳朵一样单独抖，得单独画一张鳍。
- **呆毛熔在 `front_hair` 里**，同样没有独立层，不能单独晃。

### 工作台（rig/showcase.html + archive/tools/rig-server.py）

```sh
python3 archive/tools/rig-server.py            # 127.0.0.1:5471，自动开浏览器
python3 archive/tools/rig-server.py --port 5472 --no-open
python3 archive/tools/rig-server.py --build-py ~/path/to/venv/bin/python   # 页面里点「重建」用这个 python
python3 archive/tools/rig-server.py --root ../other-rig                    # 换一只角色，同一套结构
```

四个视图（顶栏切，或按 `1`–`4`）：

| 视图 | 看什么 |
|---|---|
| **单件** | 左栏一列预设，一次只看一个自由度；右侧参数面板改值即时生效 |
| **绑定** | 同单件，但画布上叠骨骼、权重横带、链条中心线与 `y0–y1`、眼心、肩枢轴 |
| **网格** | 表情 5 格 / 自由度 12 格 / 图层 21 格（图层是静态缩略，带 z 与 depth） |
| **时序** | 同一动作抽 12 帧铺成时间轴，下面 16 张弹簧曲线（各用自己的纵向标尺） |

顶栏还有：`⏸ 0.1× 0.25× 0.5× 1× 2×` 速度（`[` `]` `\`）、重放、参数面板开关、
以及右上角的保存状态（`已同步` / `未保存` / `离线：能看不能存`）。

**参数面板**是从 `config.json` 递归生成的：弹簧的 k/c、链条的锚点与曲率、骨骼与横带、
眼心与肩点、视差，以及 `drivers.json` 里每一条驱动的系数与正弦。改一个滑杆立刻
`postMessage` 进 iframe，**不重载页面**，相位连续；按「保存」才写盘。

#### 数据在哪

| 文件 | 是什么 | 谁写 |
|---|---|---|
| `rig/config.json` | 全部可调参数（骨骼、链条、弹簧、视差） | 工作台「保存」 |
| `rig/drivers.json` | 动作设计本身：每根弹簧的目标 = Σ(系数×来源) + Σ(幅度×sin(ωt+φ)) | 工作台「保存」 |
| `rig/config.js` / `drivers.js` | 上面两个的镜像，给 `file://` 用（那边 fetch 会被 CORS 挡） | 服务在保存时自动生成 |
| `rig/layers/`、`rig/expressions/` | 生成物，别手改 | `archive/tools/build_rig_layers.py`、`build_expressions.py` |

**改动作 = 改 `drivers.json` 的一行**，不用碰渲染器。`defs` 里可以定义中间量（比如
`swing` 同时喂给刘海和后发），来源可以是 `px`/`py`、别的弹簧、或者中间量。

#### 没有服务时

直接 `open rig/showcase.html` 也能用：单件/绑定/网格/时序都在，只是不能保存、不能重建
（右上角显示「离线：能看不能存」）。`rig.html` 也一样，它只依赖 `config.js` / `drivers.js`。

#### 深链

`?view=grid&grid=dof`、`?view=strip&preset=tl`、`?panel=1&preset=fh&speed=0.25`——
排障或者发给别人时直接给链接。

#### 调试参数（`rig.html`）

| 参数 | 作用 |
|---|---|
| `solo=a,b` | 只留这几个弹簧的目标，其余清零（联动项会自己塌下来）；`solo=none` 全停，只剩呼吸的 squash |
| `drive=1` | 假指针：`nx/ny` 走正弦，鼠标不动也能看到「被甩」的反应 |
| `gain=2.5` | 只放大目标、不动弹簧。待机时刘海只有 4° 左右，看链的结构时用它 |
| `autopoke=3` | 每 3 秒给一组冲量再回零 |
| `speed=0.25` | 时间倍率，`0` = 暂停（`advance()` 里统一乘，连眨眼计时一起慢） |
| `asleep=1` | 自发摆动幅度降到 30%，周期不变 |
| `focus=head` | 镜头推到脸（看表情、眨眼） |
| `bind=1` | 叠加绑定关系 |
| `strip=N&cols=C&step=K` | 抽帧条 + 弹簧曲线，同步跑完再出图 |
| `ss=1` | 关掉 2× 超采样，网格格子里用 |
| `dump=N` | 跑 N 帧后把 16 根弹簧的值打成 JSON（数值回归用） |

`?seq=N&demo=1` 是老的可复现取帧模式：同步跑 N 帧然后冻结，出对比图用这个——
单张截图只能拍到头一两帧，动画在 headless 里看不出差别。

#### 怎么验证改坏了没有

改 `config.json` / `drivers.json` / 渲染器之后，跑这两条：

```sh
# 1) 数值回归：16 根弹簧逐帧比。改前先存一份，改完再跑一次 diff
chrome --headless --dump-dom "http://127.0.0.1:5471/rig.html?dump=150" | grep -o '<pre id="dump">[^<]*'

# 2) 热更新自检：config/drivers 改完能不能立刻作用到画面上
open http://127.0.0.1:5471/_selftest.html    # 页末打 SELFTEST PASS 5项
```

默认渲染也要能对齐：`rig.html?freeze=1` 的截图在重构前后应当**逐像素相同**。
`drivers.json` 数据化那一次就是靠这两条证明「只是搬家，没改行为」的。

### 表情（v3：换九个层）

关键事实：See-through 的 `face` 层**本来就没有五官**——纯皮肤加腮红，眉、眼、嘴、鼻子
各自是独立层。所以表情不用往有五官的脸上贴图，只要**换掉九层特征**：

```
brow_r brow_l  lash_r lash_l  eye_r eye_l  iris_r iris_l  mouth  (+ 可选的 tears)
```

底是空白皮肤，贴偏一两像素也不会露馅，也没有「原来的五官透出来」的重影问题。

素材都过同一道工序：裁方 → 单独跑 See-through → 拿九层；眼泪另外按颜色抠。

| 表情 | 来源 | 说明 |
|---|---|---|
| `rest` 默认 | 视频 Ghost-逆夜 42s 特写 | 主图的虹膜偏淡、和整体配色不搭，默认脸改用它 |
| `cry` 大哭 | `desktop/pet/archive/art-ref/6.jpg` 右下格 | 闭眼嚎哭；睫毛和眼泪都出自这一格（原来用 26s 视频帧，糊） |
| `angry` 生气 | `desktop/pet/archive/art-ref/6.jpg` | 瞪眼 + 张嘴 |
| `sad` 委屈 | `desktop/pet/archive/art-ref/6.jpg` | 八字眉 + 泪珠 |
| `curious` 好奇 | `desktop/pet/archive/art-ref/6.jpg` | 圆眼 + 小 o 嘴 |

```sh
V=$SEETHROUGH_HOME/venv/bin/python          # See-through 的 python，位置见项目根 AGENTS.local.md
# 新表情：--iris-ref 指向 rest，眼睛的蓝才不会跳
$V archive/tools/build_expressions.py --src <see-through 输出目录> \
   --name angry --label 生气 --out rig/expressions \
   --iris-ref rig/expressions/rest
# 眼泪单独抠（See-through 的 objects 层会把落在高光里的水判给背景）
$V archive/tools/extract_tears.py --expr rig/expressions/cry --panel ../archive/art-ref/6.jpg \
   --box 940,1160,1840,2304 --st-dir <该面板的 see-through 输出> --st-box 990,1160,1840,2304

```

对齐是**两颗虹膜质心的相似变换**（缩放 + 旋转 + 平移）。虹膜是 See-through 独立切出来
的，质心没有歧义，不需要人工点坐标。闭眼的表情没有虹膜，退化成用两条睫毛弧当锚点
（`--anchor auto` 会依次试 iris → lash → brow）。

嘴单独处理：先按嘴心落到中性嘴的位置，再按「鼻尖下方 / 下巴上方」夹一遍，太大的张嘴
会自动缩小——这是唯一一处写死的坐标（`MOUTH_TOP_MIN` / `MOUTH_BOT_MAX`），因为面板的
下巴比例和主图不一样。

**换表情不能让眼睛变色**。6.jpg 那套的虹膜是淡紫的，直接混进来，一切表情眼睛就变浅。
`--iris-ref` 把逐通道 mean/std 拉到参考表情上：结构（亮高光 / 暗瞳孔）留着，只改色阶。

产出 `rig/expressions/<name>/{png, meta.json}` 加一份 `expressions.js`（`file://` 下
`fetch` 会被 CORS 挡，和 `layers.js` 同理）。运行时：

```js
window.petRig.setExpression('angry')   // rest / angry / sad / curious / cry / neutral
```

`neutral` 是主图自带的五官，只留作对照；启动时默认加载 `rest`。调试：
`open rig/rig.html?expr=angry&freeze=1`。

眼睛的姿态仍然有：`eye_r/l`、`iris_r/l` 都还是独立层，所以换表情之后眨眼和视线照样走
弹簧，不是一张死图。

已知缺口：

- **视频截帧的分辨率是上限**。视频里脸最大的也就 250px 宽，主图的脸是 373px；再要从视频
  挖新表情，先看那一帧的脸够不够大——小于 ~150px 的帧切出来会糊。
- **See-through 会改写形状**：喂它闭眼帧，它可能把眼睛补成睁眼（实测给出 eyewhite /
  irides 两整层）。闭眼这类「状态」不要去问它。
- **委屈那格右眼被一绺头发压住**，See-through 只能给出被压住的部分。
- **150px 显示尺寸下脸只有 59px、眼睛 14px**，表情读得出「变了」，读不出细节。

### 主图与比例

主图规格见 [MASTER-SPEC.md](archive/MASTER-SPEC.md)：头身比 0.55–0.58、眼裂高占可见脸 ≥0.50、
眼裂宽高比 ≤1.1。当前主图 `archive/parts/master/src.png` 实测 **1.79 头身**、眼裂近正圆，都在
目标内。换图前先跑 `python3 archive/tools/check_master.py 新图.png` 量一遍——比例不对就别急着喂
管线，See-through 一轮要五六分钟。

## 怎么动

她的动作是**数据**，代码和数据分开放（`DESIGN-FILES.md` §1）：

```
desktop/pet/archive/motion/engine.py      状态机 + 槽位 + 优先级 + 分层混合（只在加槽位时改）
desktop/pet/archive/motion/verify.py      校验：片段 / pack / front-matter

personas/motions/<id>/            出厂动作库（只读）
  rig.json                        身体分区：整身 / 尾巴 / 眼睛的矩形与枢轴
  clips/*.json                    片段，启动时扫目录全部注册
  assets/*.png                   逐帧片段用的图

$WHALE_DATA/workspace/motion/clips/   她自己长出来的动作（可以不存在）
```

两层叠加：先出厂、后她家，**同 id 后者覆盖前者**（日志 `motion clip override: <id>`）。
用哪套动作由她家 `workspace/pack.json` 的 `motion` 决定，没有就退回 `whale-girl`。
她家的坏片段只丢那一条并写日志，其余照常。

片段契约：`schema: "clip/1"` + `version`，`id` 必须等于文件名，`slot` 必须在 17 个槽位里。
改完跑 `python3 desktop/pet/archive/motion/verify.py`，任何一条不过就非零退出。

`pet.py` 只做三件事：把事实（宿主在不在、静音没有、有没有活在跑、鼠标在哪）喂给引擎，
拿回"每一层现在该画成什么样"，照着画。**它不认识任何具体动作**——没有"忙的时候埋头"这种 if。

- 六个状态：`idle` / `busy` / `ask` / `done` / `quiet` / `down`。`ask` 的槽位建好了，
  但她的提问还不是结构化的，所以现在进不去。
- 十七个槽位、四层（pose / overlay / face / prop）；同层一次一个，层间并行，优先级高的打断低的。
- **加一个动效 = 往 `clips/` 放一份 JSON，重启。** 不碰代码，不发版。

`WHALE_MOTION` 可以指向另一份片段库（换一套动作性格，或者拿来做测试）。

## 跑

```sh
WHALE_BOOT_CMD="dsh --profile whale-day --no-open" ./run.sh
```

- 连接地址由内容家的连接配置或 `WHALE_URL` 回退提供；不要读取或复制配置中的密钥。点她展开面板，不直接打开浏览器。
- `<data>` 的选择顺序是 `WHALE_DATA` → `WHALE_HOME` → 已存在的旧内容目录 → 新默认内容家，见[路径解析](archive/pet.py#L59-L84)。宿主有自己的目录选择逻辑，隔离验证必须分别配置，不能只设置一个变量。
- 依赖 Python 3 与 PyObjC；依赖是否可用需现场核对，不假定系统自带。
- 窗口透明、置顶、可拖动；右键提供交互入口及开机自动出现选项。涉及 LaunchAgent 的操作会写应用状态，不属于文档检查。

## 素材

每张图从哪来、裁的哪个框、用什么命令跑的，记在 [parts/SOURCES.md](archive/parts/SOURCES.md)——那边是
唯一一份来源表，这里只说 v1 还在用的那张。

`assets/idle.png` 取自旧项目 `lib/assets/characters/whale-girl/idle.png`（ZipZipPipe）。
它是一张 3 帧的横排图（每帧 256×256）：睁眼、闭眼、张嘴。第一版只把睁眼那张当底图，
闭眼那张切成 `motion/assets/blink_*.png` 给眨眼用；张嘴那张留给以后说话时用。

尾巴是从整张图里裁一块单独绕根部转的（`rig.json` 里人工量的矩形 + 枢轴），
所以整身的呼吸、埋头、蜷起跟摆尾可以同时发生。

## 为什么不是旧 Tauri 壳

旧壳是“渲染壳 + 引擎子进程”的耦合体：`src-tauri/src/lib.rs` 会拉起引擎、从他的 stdout
读 anim/reply 事件、再用 native HTTP 拉 manifest 和精灵图；要它只 watch 一个文件，
等于把引擎、manifest、事件协议拆掉重写，而且本机没有 `src-tauri/target` 缓存，
第一次 `cargo build` 要拉整套 Tauri 依赖。素材复用、壳不重用，是这一版最省的做法。

## 归档

`archive/` 里是不再走的东西，只读。为什么死、留了什么，见 [archive/README.md](archive/README.md)。

- `archive/v1-renderer/` — 第一版 JS 分件渲染器（`pet.html` + 4 张切图）。被 `rig/` 取代。
- `archive/v2-layers/` —「让 AI 画『没有某部件的样子』再相减」那一代，含它的 See-through 输入。
- `archive/rive/` — Rive 工程，从没接进绘制后端。
- `archive/proto/` — 弹簧手感原型（两个 GIF + 一个 demo 页）。

