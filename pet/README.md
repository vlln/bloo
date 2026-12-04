# pet/ · 鲸鱼娘的桌面身体

桌宠前台的一切：分层素材、表情件、生成档案与退役版本。桌宠是产品的**表达层**——
她只呈现同一主助手的对话和工作事实，不独立维护任务、人格或调度；产品定位见
[产品基准](../docs/product-baseline.md)。

**技术路线：2D 分层，正在改用 Live2D 重做**（规格见下方 `docs/`）；重做完成前，现行的自研 WebGL 渲染器继续服役。 3D 模型路线（Blender 卡通渲染 + VRM）
已于 2026-11-29 正式放弃，不再投入；最终产物精简存档在 Workbench
`20261121-charakuru-whale-final`（路径索引见根 `AGENTS.local.md`）。

## 目录

现役只有两处：素材 `assets/`，代码 `app/src/components/pet/`。`rig/`、`archive/` 冻结，
只供查来源和回取未采用件，不再往里加东西；要复用其中的件，先拷进 `assets/` 并登记来源。

| 路径 | 是什么 |
|---|---|
| `assets/` | 运行时素材唯一可信源：16 张分层、5 套表情件、5 个道具。每件来源见 [SOURCES.md](assets/SOURCES.md) |
| `rig/` | v3 分层档案：See-through 真图层全量（含未采用件）、表情九层全量、切件工具笔记（`cuts/NOTES.md`）、弹簧/动作参数（`config.json`/`drivers.json`）。**生成物，别手改** |
| `archive/` | 退役的 PyObjC 桌宠全部历史：壳代码 `pet.py`、v1/v2 素材、Rive 原型、参考切图（`art-ref/`）、原画来源（`parts/`）。只读档案 |
| `docs/protocol.md` | Body surface 协议：pet ↔ 宿主的唯一契约文档 |
| `docs/performance-spec.md` | 表现规格：她要表达的时刻、每个时刻在小尺寸下靠什么被认出来（Live2D 重做的依据） |
| `docs/live2d-rig-spec.md` | Live2D 拆件与参数规格：部件来源、参数表、物理、表情、动作与交付物 |
| `README-pyobjc-legacy.md` | PyObjC 版的机制说明（气泡协议、outbox、入口），仅作历史参考 |

## 她怎么被画出来（现行）

产品桌宠是 `app/` 的 Tauri `pet` 窗口：240×320 透明置顶小窗，WebGL2 vertex-mesh
2.5D 渲染器以 60fps 绘制——头发/头走球冠投影、裙走锥面投影，后发和鲸鱼尾是
GPU 软体 ribbon 波浪，呆毛/耳鳍/尾巴有弹簧物理。渲染器与分层坐标在
`app/src/components/pet/`：`PetBodyCanvas.tsx` 是绘制逻辑，`rig-data.ts` 是分层坐标与表情件，
`performance.ts` 是「presence / cue → 表情、手臂、道具、场景」的映射表。注册给宿主的
`supportedCues` 由这张表派生，cue 名与表现不会再各写一份。调试工具是 dev 态的 `?surface=pet-studio`。

素材流向单向：**`assets/` →（`scripts/sync-pet-assets.mjs`）→ `app/public/pet-assets/`**。
改素材只改 `assets/`，改完跑同步脚本；直接改 app 侧会被检测为分叉并拒绝覆盖。

## 与宿主的关系

桌宠的一切状态（presence、cue、whisper、交互事件）经 gateway 的 `/gateway/body/*`
进出，离线时她只是摆件。**协议契约独立成文：[docs/protocol.md](docs/protocol.md)**——
字段语义、cue 解析规则、interaction 三层 tier 都在那里，改协议先改文档再改两端。
前端只依赖 `app/src/lib/pet-gateway.ts` 一个入口。
交互（摸头、连点、拖文件、快捷说话）在 `PetSurfaceApp.tsx`，命中穿透与全局光标
跟踪在 Tauri Rust 侧。

## 独立开发

大部分 pet 开发**不需要 Tauri、不需要 gateway、不需要真窗口**：

```sh
cd app && npm run dev          # 一次性启动（需先 pnpm install）
# 浏览器打开 http://127.0.0.1:5173/?surface=pet-studio
```

Pet Studio 是三层检视台（底层部件 → 形状组合 → 身体动作），gateway 连不上时
自动降级**离线预览**：presence/cue 全是本地 mock 控制，不卡死。覆盖的开发场景：

| 场景 | 在哪做 | 验证方式 |
|---|---|---|
| 改/加素材、表情件 | `pet/assets/` + `sync-pet-assets.mjs` | studio solo 模式逐件检视 |
| 调坐标、分层顺序、表情配方 | `app/src/components/pet/rig-data.ts` | 保存即热更，compose 模式 |
| 加/改动作、状态到表现的映射 | `app/src/components/pet/performance.ts` | `app/pet-performance.test.mjs` + actions 模式播 cue |
| 渲染与弹簧物理 | `PetBodyCanvas.tsx` / `webglMesh.ts` | 热更 + actions 模式播 cue |
| 交互手势（摸头/poke/拖拽） | `PetSurfaceApp.tsx` | ⚠️ studio 只能模拟 pointerOffset，**必须真窗口验收** |
| 窗口行为（穿透/注视/右键菜单） | `app/src-tauri/` Rust 侧 | ⚠️ 必须真窗口验收（规则见根 AGENTS.md） |
| 协议变更（新 cue 类别、字段） | 先 `docs/protocol.md`，再两端 | 隔离实例验证 |

素材迭代循环：改 PNG → `node scripts/sync-pet-assets.mjs`（几秒）→ vite 热更。
dev 态不要直接改 `app/public/pet-assets/`（会被同步检测为分叉）。

## 改素材 / 加表情的最短路径

1. 新件或修版放进 `assets/` 对应目录，在 [SOURCES.md](assets/SOURCES.md) 补一行来源。
2. 坐标/矩形改动进 `app/src/components/pet/rig-data.ts`（纯数据，不碰渲染逻辑）。
3. `node scripts/sync-pet-assets.mjs` 同步 + `cd app && npm run build` 验证。
4. dev 态 `?surface=pet-studio` 用 solo/compose 模式逐件核对。
5. 视觉验收要真窗口截图（规则见根 `AGENTS.md`「桌面与呈现」），离屏图只作参考。

## 退役版（PyObjC）一句话

`archive/pet.py` 如需本机试跑仍可手动 `python3 archive/pet.py`，但它不是产品入口，
不随包分发；机制说明在 `README-pyobjc-legacy.md`，别把它当成现行行为。
