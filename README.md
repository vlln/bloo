<p align="center">
  <!-- MEDIA: 主视觉 1280×640（深海蓝底 + Bloo 3D 定妆照），完成后替换本注释 -->
</p>

<h1 align="center">Bloo · 蓝莓鲸</h1>

<p align="center">一个和你共用事项板、住在桌面上的个人 Agent。</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.12.1_beta-4f6bed" alt="version">
  <img src="https://img.shields.io/badge/platform-macOS-1f2a44" alt="macOS">
  <img src="https://img.shields.io/badge/built_on-DeepSeek_Harness-4f6bed" alt="DeepSeek Harness">
  <img src="https://img.shields.io/badge/license-AGPL--3.0-1f2a44" alt="AGPL-3.0">
</p>

<!-- LANG: English 版完成后在此加 中文 | English 切换 -->

<!-- MEDIA: 60 秒宣传片（GitHub 附件链接） -->

Bloo 是一条住在你电脑里的小鲸鱼。你交给她的事，会写在你们共用的事项板上；她做完交给你看，你点头才算完。桌面、桌宠、飞书，找的都是同一个她。

## 安装

| | |
|---|---|
| **macOS** | <!-- RELEASE: Bloo.app 下载链接 --> 下载 `Bloo.app`，首次打开「右键 → 打开」（未签名） |
| **依赖** | Node.js 与 dsh：`npm install -g @deepseek-ai/dsh`。没装时首次启动会给出指引 |
| **源码** | `./scripts/build-app.sh && ./scripts/install-app.sh` |

应用使用独立的 `DSH_HOME`（`~/Library/Application Support/whale-girl`），不会动你日常的 `~/.dsh`。

## 她做什么

<table>
  <tr>
    <td width="50%" valign="top"><b>一起管事。</b><br>事项板是你们俩的：你写，她也写。她做完提交给你，你勾上才算完成。</td>
    <td width="50%" valign="top"><b>到哪都是她。</b><br>在飞书说一半，回到电脑接着说。所有通道接的是同一段对话。</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>知道自己在哪。</b><br>问她某个设置在哪，她给你一个链接，点开就到。</td>
    <td width="50%" valign="top"><b>有身体。</b><br>桌角那只 3D 小鲸鱼就是她。忙的时候、等你的时候，看一眼就知道。</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>后台有人。</b><br>耗时的活派给执行器；空闲时有心跳，夜里会整理记忆。每个后台 Agent 是什么唤醒的，都看得见。</td>
    <td width="50%" valign="top"><b>你说了算。</b><br>只有你能办的事，她不替你打勾。对外发送、删除、接入新能力，都要先问你。</td>
  </tr>
</table>

<!-- MEDIA: 事项板截图（含一条待验收交付） · 桌宠动图 -->

## 原理

```mermaid
flowchart LR
  D[桌面] --> G[Gateway]
  P[桌宠] --> G
  F[飞书] --> G
  G --> H((HEAD<br/>唯一的她))
  H <--> M[事项板]
  H --> W[执行器]
  W -- 交付 --> H
  R[心跳 · 记忆整理 · 做梦] --> H
```

所有出口经 Gateway 汇到同一个主会话 `HEAD`。会话太长或隔夜时，她会悄悄换一个干净的窗口，并交接最近的对话。不在你眼前发生的工作统称「后台活动」，执行器、定时任务和例行活动都是它的一种配置。

详见：[事项](docs/3-architecture/matters.md) · [运行时](docs/3-architecture/hyperagent-runtime.md) · [通道](docs/3-architecture/gateway-and-channels.md) · [系统自述](docs/3-architecture/system-manifest.md) · [桌宠协议](pet/docs/protocol.md)

## 接下来

<!-- SKELETON: 实现后移入「她做什么」 -->

- **随手投递**：在任何 App 里按快捷键呼出浮窗，一句话交给她。
- 应用内更新、多模型配置、更多后台 Agent（元思考、反思）。

完整计划见[路线图](docs/ROADMAP.md)，每个版本的变化见 [CHANGELOG](CHANGELOG.md)。

## 开发

```sh
npm test                                            # 宿主单元 + 集成测试
cd app && npm run build && node --test *.test.mjs   # 前端构建 + SSR 测试
```

从[工程职责地图](docs/project-layout.md)和 [AGENTS.md](AGENTS.md) 开始；文档总入口是[文档导航](docs/README.md)。目前只在 macOS 上验证过。

## 致谢

角色原型是 DeepSeek 社区自发诞生的「鲸鱼娘」，最初的形象灵感来自 B 站 [夜渊梦](https://space.bilibili.com/404096975)。Bloo 是在此基础上的 chibi 化形象，3D 模型由 vlln 制作。本项目是个人开源项目，与 DeepSeek 官方无关联。

<!-- TODO(作者确认): 3D 模型（app/public/pet-vrm/）的授权条款 -->

## 许可

[GNU AGPL v3.0](LICENSE)（`AGPL-3.0-only`）· vlln
