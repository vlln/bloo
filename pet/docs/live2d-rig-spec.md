# Live2D 拆件与参数规格

> 定位：桌宠 Live2D 模型的制作清单。可以直接交给画师或绑定师，也是自己在 Cubism Editor 里绑定时的对照表。
> 每个部件、参数、动作为什么存在，见 [表现规格](performance-spec.md)；本文只写「要做出什么」和「从哪来」。
> 原画来源与分层坐标见 Workbench `20261119-whale-pet-layers/README.md`（路径索引在根 `AGENTS.local.md`）。

## 1. 总体约定

- **原画基准**：沿用现主图 `5.jpg`（See-through `master5` 的输入），三视图 `4.jpg` 与表情四格 `6.jpg` 作为补画参照。
  主图不够用的地方允许补画或重新生成，但造型锚点不变（见[角色设定](../../docs/2-design/character-and-skin.md) 2.2 节）。
- **画布**：PSD 2048×2048，角色居中、脚底留白约 5%。现有 See-through 层是 1024 画布，放大 2 倍后对齐，
  需要补画的部件直接在 2048 上画。
- **贴图**：一张 2048 贴图（显示时角色约 400 物理像素高，2048 足够）。
- **左右件**：所有左右成对的部件分开画、分开命名，不靠镜像；允许左右有细微差别。命名里的 L/R 指**角色自己的**左右。
- **被遮挡部分必须补全**：凡是会动的部件，被别的部件盖住的区域都要补画出来（例如刘海下的额头、手臂下的身侧、围裙下的裙子），否则一动就露出空洞。
- **命名**：PSD 图层名用下面表格里的英文 id，同一部件的多个状态用后缀区分（`hand_L_open`、`hand_L_fist`）。

### Cubism Editor 版本

FREE 版限制：参数 30 个、变形器 50 个、图形网格 100 个、部件 30 个、贴图 1 张 2048。
本规格的参数按优先级分成 **P0（共 30 个，FREE 版可以装下）** 和 **P1（只有 PRO 版能加）**。
只做 P0 时表现规格的所有时刻都能演，但点头、举手的动作会生硬一些，也没有尾巴卷曲和拖拽晃荡。
部件文件夹预计 25 个左右，图形网格预计 70～90 个，都在 FREE 版限制以内。**建议用 PRO 版**（可先用 42 天试用）。

## 2. 部件清单

来源一栏：**现成** = See-through 层或已有切件可直接用；**拆分** = 现有层要拆成几块；
**补画** = 要补画被遮挡区域；**新画** = 原图里没有，照参照图新画。

### 2.1 身后

| id | 部件 | 来源 | 说明 |
|---|---|---|---|
| `tail_base` `tail_fluke` | 鲸尾根部、尾鳍 | 新画 | 现有 `tail` 层形状不对；照三视图侧面和背面画出带两片圆尾鳍的鲸尾，根部和尾鳍分开以便卷曲 |
| `hair_back_L` `hair_back_C` `hair_back_R` | 后发左、中、右 | 拆分 + 补画 | 从 `back_hair` 拆出；补全头部后方被脸挡住的区域 |
| `skirt_back` | 裙子后片 | 补画 | 身体后面的裙摆，摆动时露出 |

### 2.2 身体

| id | 部件 | 来源 | 说明 |
|---|---|---|---|
| `leg_L` `leg_R` | 腿（白袜） | 拆分 | 来自 `legwear` |
| `shoe_L` `shoe_R` | 鞋 | 拆分 | 来自 `footwear` |
| `torso` | 上身（衬衫、背带） | 拆分 + 补画 | 来自 `dress`；补全手臂下方 |
| `collar_bow` | 领口蝴蝶结 | 拆分 | 单独一件，可轻晃 |
| `skirt_front` | 裙子前片 | 拆分 + 补画 | 补全围裙下方 |
| `apron` | 白围裙（含小鲸鱼徽章） | 拆分 | 单独一件，摆动比裙子慢 |
| `skirt_bow_L` `skirt_bow_R` | 裙摆小蝴蝶结 | 拆分 | |
| `neck` | 脖子 | 现成 | |
| `arm_L_upper` `arm_R_upper` | 上臂（袖子） | 拆分 + 补画 | 来自 `arm_l` / `arm_r`；肩部补全，肘部留重叠 |
| `arm_L_fore` `arm_R_fore` | 前臂（袖口） | 拆分 + 补画 | 肘部与上臂重叠，弯曲时不露缝 |
| `hand_L_open` `hand_R_open` | 张开的手（挥手、伸手） | 新画 | |
| `hand_L_rest` `hand_R_rest` | 放松下垂的手 | 拆分 | 来自现有手臂末端 |
| `hand_L_fist` `hand_R_fist` | 握拳 / 举起示意 | 新画 | |
| `hand_R_chin` | 托下巴的手 | 新画 | 用于「思考」，参照表情四格左下 |

手的多个状态用 `pose3.json` 互斥切换，同一时刻每只手只显示一个。

### 2.3 头部

| id | 部件 | 来源 | 说明 |
|---|---|---|---|
| `face` | 脸 | 补画 | 补全刘海下的额头和侧发下的脸颊；腮红从脸上拆走 |
| `cheek_L` `cheek_R` | 腮红 | 拆分 | 从 `face` 拆出，单独控制浓淡 |
| `ear_fin_L` `ear_fin_R` | 鲸鳍耳 | 现成 | 已有切件 `rig/cuts/fin_l.png` `fin_r.png` |
| `eye_white_L` `eye_white_R` | 眼白 | 现成 | 作为瞳孔的剪贴蒙版 |
| `iris_L` `iris_R` | 瞳孔 | 现成 | 去掉烘焙在上面的高光 |
| `iris_hl_L` `iris_hl_R` | 瞳孔高光 | 拆分 | 单独一层，看向不同方向时位移少于瞳孔 |
| `lash_upper_L` `lash_upper_R` | 上睫毛（上眼线） | 现成 | 闭眼时由它变形成一条线 |
| `lash_lower_L` `lash_lower_R` | 下眼线 | 新画 | 笑眼时向上弯成弧 |
| `brow_L` `brow_R` | 眉毛 | 现成 | |
| `nose` | 鼻子 | 现成 | |
| `mouth_line_upper` `mouth_line_lower` | 上唇线、下唇线 | 新画 | 闭嘴、微笑、波浪嘴都由这两条线变形 |
| `mouth_inner` | 口腔 | 新画 | 剪贴在嘴形轮廓内 |
| `mouth_fang` | 小獠牙 | 新画 | 参照表情四格右上的「哼」 |
| `mouth_tongue` | 舌头 | 新画 | |
| `tears_L` `tears_R` | 泪水 | 新画 | 参照表情四格右下和已有 `cry/tears.png`；分「含泪」「流泪」两档 |
| `hair_side_L` `hair_side_R` | 侧发 | 拆分 + 补画 | 来自 `front_hair` 两侧和 `headwear` 里那一绺 |
| `hair_front_1`～`hair_front_4` | 刘海（3～5 束） | 拆分 + 补画 | 来自 `front_hair`；每束之间留重叠 |
| `ahoge` | 呆毛 | 现成 | 已有切件 `rig/cuts/ahoge.png` |
| `headband` | 女仆发箍 | 拆分 | 来自 `headwear`，去掉耳鳍、蝴蝶结和侧发 |
| `bow_R` | 侧边蝴蝶结 | 现成 | 已有切件 `rig/cuts/bow.png`；只做主图上可见的右侧一个 |

### 2.4 符号与道具

都放在最上层，平时隐藏，由动作控制显隐和位置。线条颜色和粗细跟角色描边一致。

| id | 内容 | 来源 |
|---|---|---|
| `mark_exclaim` | `!` | 新画 |
| `mark_question` | `?` | 新画 |
| `mark_dots` | `…` | 新画 |
| `mark_anger` | 怒符（井字形） | 新画 |
| `mark_sweat` | 汗滴 | 新画 |
| `mark_zzz` | `zzz` | 新画 |
| `mark_note` | 音符 | 新画 |
| `mark_sparkle` | 闪光 | 新画 |
| `prop_basin` | 不锈钢盆 | 新画，参照三视图 |
| `prop_rice_bowl` | 印小鲸鱼的白米饭碗 | 新画 |

小鲸鱼伙伴不进这个模型，后续单独做一个小模型或保持现在的贴图。

## 3. 参数

能用 Cubism 标准参数 id 的都用标准 id，SDK 的眨眼、视线、呼吸、口型等内置功能可以直接接上。

### 3.1 P0（30 个）

| # | 参数 id | 含义 | 范围 | 谁来驱动 |
|---|---|---|---|---|
| 1 | `ParamAngleX` | 头左右转 | -30～30 | 运行时（视线跟随）+ 动作 |
| 2 | `ParamAngleY` | 头上下 | -30～30 | 运行时（视线跟随）+ 动作 |
| 3 | `ParamAngleZ` | 头歪 | -30～30 | 动作 |
| 4 | `ParamBodyAngleX` | 身体左右转 | -10～10 | 运行时（视线跟随）+ 动作 |
| 5 | `ParamBodyAngleZ` | 身体倾斜 | -10～10 | 动作 |
| 6 | `ParamBreath` | 呼吸 | 0～1 | 运行时 |
| 7 | `ParamEyeLOpen` | 左眼开合 | 0～1（可到 1.2 表示睁大） | 运行时（眨眼）+ 表情 |
| 8 | `ParamEyeROpen` | 右眼开合 | 同上 | 同上 |
| 9 | `ParamEyeLSmile` | 左眼笑眼 | 0～1 | 表情 |
| 10 | `ParamEyeRSmile` | 右眼笑眼 | 0～1 | 表情 |
| 11 | `ParamEyeBallX` | 眼珠左右 | -1～1 | 运行时（视线跟随） |
| 12 | `ParamEyeBallY` | 眼珠上下 | -1～1 | 运行时（视线跟随） |
| 13 | `ParamBrowLY` | 左眉高低 | -1～1 | 表情 |
| 14 | `ParamBrowRY` | 右眉高低 | -1～1 | 表情 |
| 15 | `ParamBrowLForm` | 左眉形（-1 八字担心，1 怒） | -1～1 | 表情 |
| 16 | `ParamBrowRForm` | 右眉形 | -1～1 | 表情 |
| 17 | `ParamMouthForm` | 嘴形（-1 撇嘴，0 平，1 笑） | -1～1 | 表情 |
| 18 | `ParamMouthOpenY` | 张嘴 | 0～1 | 运行时（说话）+ 表情 |
| 19 | `ParamCheek` | 腮红 | 0～1 | 表情 |
| 20 | `ParamArmLA` | 左臂抬起（肩） | -10～10 | 动作 |
| 21 | `ParamArmRA` | 右臂抬起（肩） | -10～10 | 动作 |
| 22 | `ParamHairFront` | 刘海摆动 | -1～1 | 物理 |
| 23 | `ParamHairSide` | 侧发摆动 | -1～1 | 物理 |
| 24 | `ParamHairBack` | 后发摆动 | -1～1 | 物理 |
| 25 | `ParamAhoge` | 呆毛摆动 | -1～1 | 物理 |
| 26 | `ParamEarFin` | 耳鳍（-1 下垂，1 竖起） | -1～1 | 表情 + 物理 |
| 27 | `ParamTail` | 尾巴摆动 | -1～1 | 物理 + 动作 |
| 28 | `ParamSkirt` | 裙摆与围裙摆动 | -1～1 | 物理 |
| 29 | `ParamTear` | 泪水（0.5 含泪，1 流泪） | 0～1 | 表情 |
| 30 | `ParamMarkY` | 符号与道具的上下位置（盆落下、符号浮动） | 0～1 | 动作 |

符号和道具的显隐不占参数，在动作文件里用部件不透明度曲线控制。

### 3.2 P1（PRO 版追加）

| 参数 id | 含义 | 用途 |
|---|---|---|
| `ParamBodyAngleY` | 身体前倾、后仰 | 忙碌时前倾，完成时后仰 |
| `ParamArmLB` `ParamArmRB` | 肘部弯曲 | 挥手、托下巴、抱臂更自然 |
| `ParamTailCurl` | 尾巴卷曲 | 困的时候尾巴卷在身前、紧张时卷起 |
| `ParamMouthPout` | 嘟嘴 | 「哼」「委屈」 |
| `ParamCheekPuff` | 鼓腮 | 被连戳后生气 |
| `ParamDragX` `ParamDragY` | 拖拽惯性输入 | 运行时把窗口移动速度喂进物理，拖拽时头发、尾巴、裙摆晃荡 |

## 4. 物理（physics3.json）

| 组 | 输入 | 输出 | 手感 |
|---|---|---|---|
| 刘海 | 头 X、头 Z | `ParamHairFront` | 短、回弹快 |
| 侧发 | 头 X、头 Z、身体 X | `ParamHairSide` | 中等 |
| 后发 | 头 X、身体 X、身体 Z | `ParamHairBack` | 长、慢、重 |
| 呆毛 | 头 X、头 Y、头 Z | `ParamAhoge` | 很轻、回弹明显，是最活泼的部件 |
| 耳鳍 | 头 X、头 Z | `ParamEarFin`（叠加在表情值上） | 轻微 |
| 尾巴 | 身体 X、身体 Z | `ParamTail` | 慢、重 |
| 裙摆 | 身体 X、身体 Z | `ParamSkirt` | 中等 |

P1 的 `ParamDragX/Y` 作为所有组的额外输入。

## 5. 表情（exp3.json）

表情只设置参数的叠加值，不含动作。

| 文件 | 用于 | 要点 |
|---|---|---|
| `neutral` | 待机、默认 | 全部回零 |
| `smile` | 问候、收到、开心 | 笑眼 0.8，嘴形 1，腮红 0.3 |
| `laugh` | 完成 | 笑眼 1，张嘴 0.7，腮红 0.5 |
| `hmph` | 傲娇「哼」 | 双眼闭合，眉形 0.5，嘴形 -0.5，腮红 0.8（P1 加嘟嘴） |
| `surprised` | 提醒、接住文件 | 眼睛开合 1.2，眉毛抬高，张嘴 0.4，耳鳍竖起 |
| `worry` | 担心 | 眉形 -1，嘴形 -0.6，耳鳍下垂 |
| `sleepy` | 勿扰、困 | 眼睛开合 0，眉毛略低，耳鳍下垂 |
| `angry` | 被连戳 | 眉形 1，嘴形 -0.3，腮红 0.5（P1 加鼓腮） |
| `teary` | 委屈 | 泪水 0.5，眉形 -1，嘴形 -0.8 |
| `cry` | 搞砸了（盆扣头之后） | 双眼闭合，泪水 1，张嘴 0.8 |

## 6. 动作（motion3.json）

**动作文件不要给运行时驱动的参数打关键帧**：视线（`ParamAngleX/Y`、`ParamBodyAngleX`、`ParamEyeBallX/Y`）、
眨眼（`ParamEyeLOpen/ROpen`）、呼吸、说话口型（`ParamMouthOpenY`）由运行时叠加。
动作需要临时接管这些参数时（例如点头要动 `ParamAngleY`），只在动作时长内接管，结束时回到 0。

### 6.1 循环动作（基础态）

| 文件 | 基础态 | 内容 |
|---|---|---|
| `idle_01` | 待机 | 轻微身体左右摆、尾巴慢摆，约 8 秒一循环 |
| `idle_02` `idle_03` | 待机随机小动作 | 歪头看看、理一下头发；运行时每 20～40 秒随机插一次 |
| `think` | 思考 | 头微抬、眼睛上看，`mark_dots` 浮动；右手换成托下巴 |
| `work` | 忙碌 | 身体前倾、低头，尾巴摆动加快 |
| `wait` | 等你 | 每隔约 4 秒歪一次头，`mark_question` 浮动 |
| `sleep` | 勿扰、困 | 头微垂，`mark_zzz` 浮动，呼吸放慢 |
| `offline` | 离线 | 静止坐姿，只保留呼吸 |

### 6.2 一次性动作（有意信号与交互反应）

| 文件 | 对应 cue / 交互 | 时长 | 搭配表情 |
|---|---|---|---|
| `wave` | `wave` | 2.5 秒 | `smile` |
| `nod` | `ack` | 1.5 秒 | `smile` |
| `alert` | `alert` | 2.5 秒 | `surprised` |
| `celebrate` | `celebrate` | 3 秒 | `laugh` |
| `happy` | `happy_bounce` | 2 秒 | `smile` |
| `hmph` | `hmph` | 2.5 秒 | `hmph` |
| `worry` | `worry` | 2.5 秒 | `worry` |
| `oops` | `oops` | 3 秒 | `surprised` → `cry` |
| `pout` | `pout` | 3 秒 | `teary` |
| `tap` | 单击 | 0.6 秒 | 不变 |
| `petted` | 摸头 | 持续到停止摸头，最长 3 秒 | `smile` |
| `poked` | 连戳三下 | 2 秒 | `angry` |
| `catch` | 文件拖到身上 | 持续到松手 | `surprised` |
| `hug` | 松手放下文件 | 1.5 秒 | `smile` |

跳起之类的整体位移不在模型里做，运行时直接移动模型位置。

## 7. 交付物

```
pet/live2d/whale/
  whale.model3.json        模型入口：引用下面所有文件
  whale.moc3               Cubism Editor 导出
  whale.2048/texture_00.png
  whale.physics3.json
  whale.pose3.json         手的状态互斥
  whale.cdi3.json          参数与部件的显示名
  expressions/*.exp3.json
  motions/*.motion3.json
pet/live2d/source/         可编辑源文件：whale.psd、whale.cmo3（模型工程）、whale.can3（动画工程）
```

源文件体积较大，是否入库在做出第一版后再定。

## 8. 分工

| 步骤 | 内容 | 谁能做 |
|---|---|---|
| 1. 拆件 PSD | 按第 2 节拆分、补画、新画，导出分层 PSD | Agent 可以完成拆分、对齐、命名和大部分补画；新画件和补画的最终修图需要人看 |
| 2. 建模与绑定 | 导入 PSD，画网格、搭变形器、给每个参数做关键形状 | **只能在 Cubism Editor 里手工完成**，Agent 只能提供本清单和逐步检查表 |
| 3. 物理、表情、动作 | 第 4～6 节的 JSON 文件 | Agent 可以直接写，绑定完成后在 Cubism Viewer 里人工调手感 |
| 4. 运行时接入 | pet 窗口换成 Cubism Web SDK；`performance.ts` 改为输出动作名、表情名和运行时参数 | Agent |

## 9. 验收

- 在 Cubism Viewer 里逐个拉动参数：没有露缝、穿模，左右不对称处是有意为之。
- 按[表现规格](performance-spec.md) 第 7 节做 150 px 对照图和真窗口录屏。
- 在 pet 窗口里 60 fps 稳定，待机态 CPU 占用不高于现在的 WebGL 渲染器。
