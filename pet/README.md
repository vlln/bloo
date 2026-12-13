# pet · 桌宠协议与资料

现役桌面宠物是 `app/` 内的透明 3D VRM 窗口（Three.js + `@pixiv/three-vrm`），与宿主之间遵循唯一的 `BodySurface` 协议。

## 目录结构

| 路径 | 说明 |
|---|---|
| [docs/protocol.md](docs/protocol.md) | 宿主 ↔ 桌宠唯一接口契约（能力注册、Presence、5 轨道 Cue、Interaction） |
| `stickers/` | 聊天与飞书通道复用的鲸鱼娘表情包素材 |
| `archive/` | 退役的 PyObjC 版与旧 2.5D 档案（冻结，只读） |
| `README-pyobjc-legacy.md` | 退役 PyObjC 版历史说明（只读） |

## 现役代码与资源位置

- 3D 渲染与动作引擎：`app/src/components/pet/engine/`
- 桌宠壳与协议桥接：`app/src/components/pet/PetSurfaceApp.tsx`、`app/src/lib/pet-gateway.ts`
- VRM 模型与面部贴图：`app/public/pet-vrm/`
- Tauri 窗口穿透、全局光标、走位与自动尺寸：`app/src-tauri/src/pet_window.rs`
