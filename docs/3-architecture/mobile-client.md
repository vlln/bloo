# 移动端连接、加密中继与配对架构

> 所属层：技术架构（`3-architecture/`）。本文档记录已落地的现行结构与边界；云端托管脑模式等后续阶段见 [路线图](../ROADMAP.md)。
> 相关文档：[Gateway 与通道架构](gateway-and-channels.md) · [Client 与 Pet 桌面运行时](client-and-pet-runtime.md)。

---

## 1. 手机是窗口，不是第二台主机

会话日志与 `<WHALE_HOME>` 只在主机上运行。手机端不跑 `dsh`、不跑定时任务、不存第二份会话库，所有读写都经 `/gateway/*`（局域网直连或端到端加密中继）完成。

- **手机上的话就是主对话**：`mobile` 与 `desktop` 看的是同一条 `HEAD` 对话流。历史投影（`talk-history.mjs`）和实时流（`timeline.ts`）把手机上的入站与显式出站直接显示为气泡和卡片，不折叠成飞书或桌宠那样的外部通道记录。
- **入站带来源标记，不进 `channel_list`**：手机发来的消息进入 `HEAD` 前插入 `<system-reminder from="channel/mobile" type="inbound" />`。`channel_list` 不单列 `mobile`；若模型显式调用 `channel_send(channel="mobile")`，经别名归一到 `web` 主对话投递，不报错。
- **通道身份不看窗口宽度**：`detectClientChannelId()` 只认 `?surface=mobile`、Android 壳标识或已配对的 `deviceToken` / 中继会话；桌面窗口拉窄到 `< 640px` 仍按 `web` 身份发言。
- **不做的事**：不做双端离线数据库合并；不在手机上提供主机本地目录挂载、MCP 命令行、执行器驱动与配对管理。

---

## 2. 客户端传输口（`GatewayTransport`）

前端所有 Gateway 请求、事件流与媒体解析集中于 [transport.ts](../../app/src/shared/api/transport.ts) 与 [relay-transport.ts](../../app/src/shared/api/relay-transport.ts)，暴露四个方法：

- `request(path, init)`：统一 HTTP 请求，校验地址（允许 `https:`、loopback、`.local`、RFC1918 私网与 Tailscale CGNAT；拒绝公网明文 `http:`）并附带 `Authorization: Bearer <token>`。
- `subscribe(path, handlers)`：统一事件流。本机无 `deviceToken` 时使用 `EventSource`；局域网 `deviceToken` 使用带 `Authorization` 头的流式 `fetch` SSE；跨网会话走 WSS 加密 `stream_open` / `stream_event`。
- `peekMediaUrl(pathOrUrl)` / `resolveMediaUrl(pathOrUrl)`：本机直连时同步返回 URL；远端模式经 `request()` 拉取并缓存为 `blob:` URL，在 `clearDeviceToken()` 前不提前销毁已挂载图片的 URL。

`scripts/check-arch.mjs` 静态扫描 `app/src/`，禁止除 `transport.ts` / `promo-gateway.ts` 外直接调用 `fetch(` 或 `new EventSource(`，禁止除 `relay-transport.ts` 外直接调用 `new WebSocket(`。

---

## 3. 设备配对、局域网托管与权限分界

桌面端持有工作密钥（`workKey`，主机全权）；每台配对手机持有独立的设备令牌（`deviceToken`，前缀 `wgd_`）与一对 X25519 会话密钥。主机侧由 `host/protocol/device-registry.mjs` 维护 `<WHALE_RUNTIME>/devices.json`（权限 `0600`），磁盘存 `brainId`、`brainKeyPair`、`relaySecret`、`tokenHash`（SHA-256）、`devicePub`、`relayAuthHash` 与 `lan`/`relay` 配置，不存明文设备令牌。

- **一次性配对与防爆破**：
  - 桌面端凭 `workKey` 调 `POST /gateway/devices/pair-ticket` 签发 120 秒有效、一次性消费的 8 位配对码与紧凑配对口令 `bloo1_...`（含 `relay`、`lan`、`brainId`、`brainPub`、`code`、`key`），同时生成二维码并按需拉起第二个 `0.0.0.0` 局域网监听端口（主监听保持 `127.0.0.1` 不变）。
  - 配对链接使用 URL fragment（`#pair=bloo1_...`），浏览器/WebView 配对完成立即通过 `history.replaceState` 擦除，口令不随 HTTP 请求发往静态服务器。
  - **公钥指纹核对**：`computeKeyFingerprint`（`relay-crypto.mjs`）与 `computeKeyFingerprintSync`（`device-registry.mjs`）对 X25519 公钥取 SHA-256 前 64 位（格式 `XXXX XXXX XXXX XXXX`）。桌面端「设置 → 通道 → 移动设备」展示主机指纹与各设备指纹，手机端「设置 → 连接」展示主机指纹与本机指纹，供用户肉眼核对防中间人篡改。
  - **内置相机扫码配对**：未配对页提供「扫码配对」入口（`QrScannerModal.tsx`），优先使用浏览器原生 `BarcodeDetector`，不可用时降级为 `<canvas>` + `jsQR`；识别到配对链接或口令后立即释放摄像头并自动完成配对。
  - 防爆破按来源地址（`callerKey`）独立滑动窗口计次（120 秒内失败 5 次返回 `429`），不作废主人手中有效的配对码。
- **权限分界**：
  - `deviceToken` 可读写对话、动态、事项、记忆、只读资料与查询运行态。
  - 凡涉及主机目录挂载、本地路径注册、MCP/执行器驱动、通道配置、模型凭据修改、`/gateway/host/*` 透传、飞书配置、签发配对码、开关局域网/中继与吊销设备的接口一律 `ownerOnly`（只认桌面 `workKey`，`deviceToken` 返回 `403 OWNER_ONLY`）。
- **吊销即断流**：桌面端调 `POST /gateway/devices/revoke` 后，本机 SSE 当场关闭，Gateway 通过 `brain_sync_devices` 通知 Relay，Relay 立即向该设备发 `auth_error(DEVICE_REVOKED)` 并以 `4403` 关闭连接，重连一律拒绝。
- **非回环必鉴权（fail-closed）**：来源地址非 loopback 且未配置 `secret` 时拒绝一切请求；配置了 `secret` 时，除 `OPTIONS`、`GET /gateway/health`、`POST /gateway/devices/pair` 及非 `/gateway/*`、非 `/whale/*` 的静态前端资源外，全部要求有效 `workKey` 或未吊销的 `deviceToken`。
- **媒体流式响应**：`/gateway/file/*`（有界 LRU + O(1) 路径索引）与 `/gateway/feed-media/*` 使用流式读取并支持 HTTP `Range`（`206 Partial Content`）。

---

## 4. 零知识端到端加密中继（`relay/`）

- **共享密码原语（`host/protocol/relay-crypto.mjs`）**：仅用 Web 标准全局 `crypto.subtle`（X25519 + HKDF-SHA256 + AES-256-GCM），前后端与 Relay 零第三方依赖。每帧将 `v1|brainId|deviceId|kind|streamId|seq|clientMsgId` 写入 AES-GCM AAD，篡改任一头字段或密文均解密失败。
- **零依赖 WebSocket 编解码（`host/protocol/ws-codec.mjs`）**：基于 Node 内置 `http`/`https`/`crypto` 实现 RFC 6455，兼容 Node 20/22/24。
- **中继服务端（`relay/`）**：
  - 部署于阿里云 `https://happy.paper2any.com/bloo-relay`（systemd `bloo-relay.service`，监听 `127.0.0.1:18795`，Nginx 反代 WSS）。
  - 仅识别路由信封（`role=brain|device|pair`），原子 JSON 存储于 `/var/lib/bloo-relay/`（只存 `brainSecret` 哈希、`relayAuthHash` 与离线密文收件箱，永不见 `pairKey`、`deviceToken` 或明文消息）。
  - 手机发出的离线消息（`inbox_push`）一律先持久化到离线密文收件箱（单 Brain 最多 100 条、TTL 7 天、按 `deviceId::clientMsgId` 去重，气泡标记 `queued_offline`）；若主机在线同时转发 `inbox_deliver`（AAD 校验原 `kind: 'inbox_push'`），仅在主机完成回写并发送 `inbox_ack` 后才从收件箱删除，手机收到 `inbox_flushed` 后才清理本地暂存队列。无法解密的毒帧直接回 `inbox_ack` 丢弃，防止死循环重放。
  - 隧道解包后强校验 `Authorization: Bearer wgd_...` 与外层已认证 `frame.deviceId` 一致（缺失或错配均拒绝），且宿主内部写入路由（如 `/gateway/approval/present`、`/gateway/outbound`、`/gateway/observe`、`/gateway/cron`、`/gateway/events`、`/gateway/tasks/progress`、`/gateway/pause`、`/gateway/card-state`、`/gateway/presence`、`/gateway/body/register`、`/gateway/body/cue`）强制 `ownerOnly`（设备返回 `403 OWNER_ONLY`），`GET /gateway/status` 对设备隐藏 `hostUrl`。
- **双通道快路径**：持有 `lanUrl` 且当前运行时允许探测（`http:` 页面或 Android 壳）时，客户端先做 200ms `/gateway/health` 探测，可达则走局域网直连，不可达自动走 WSS 加密中继。

---

## 5. Android 原生壳与 Web/PWA 托管

- **Web/PWA 入口**：`app/dist/`（`base: './'` + `manifest.webmanifest`）托管于 `https://happy.paper2any.com/bloo/app/`，支持手机浏览器打开与桌面/扫码直接配对。
- **Android 壳（`android/`）**：使用原生 `WebView`（`aapt2 + javac + d8 + zipalign + apksigner` 构建，无需 Gradle/NDK），默认构建 Release 签名包 `dist/bloo-android.apk`（`debuggable=false`，禁用 `debug_url` 与 WebView 远程调试），`./scripts/build-android.sh --debug` 构建调试包 `dist/bloo-android-debug.apk` 供真机 E2E 使用。发布包分发于 `https://happy.paper2any.com/bloo/bloo-android.apk`。
  - 支持 `ACTION_SEND` / `ACTION_PROCESS_TEXT` 分享与划词直达输入框（`window.__blooReceiveShare`）、`bloo://pair` 深链、文件选择上传、受信任源相机权限放行（用于内置扫码配对，仅允许 `https://happy.paper2any.com`、回环、`.local` 及私网地址的 `RESOURCE_VIDEO_CAPTURE`）、系统返回键接入 `escape-stack`（`window.__blooAndroidBack`）。
  - 开启 `MIXED_CONTENT_COMPATIBILITY_MODE` 以兼容 HTTPS 页面探测局域网 HTTP 网关。
  - 通过 `BlooAndroid` JS 桥提供原生消息通知与可选前台保活服务（`BlooKeepaliveService`，默认关闭，不依赖 Google FCM）。

---

## 6. 写入去重（`clientMsgId`）

`/gateway/inbound`、`/gateway/card-action`、`/gateway/actions` 与 `/gateway/react` 接受客户端生成的 `clientMsgId`（`host/protocol/idempotency-cache.mjs`）：

- 内部键按 `(actorId, clientMsgId)` 隔离，防止不同设备相互撞键。
- 并发到达的同一键共享同一个执行中的请求；已成功时返回首次结果并附 `deduplicated: true`。
- 同一键携带不同请求体指纹时返回 `409 IDEMPOTENCY_CONFLICT`。
- 失败结果（`ok: false`、HTTP `>= 400` 或抛出异常）不写入缓存，允许客户端立即重试。
