---
name: im
description: Use this skill when something has to leave the machine through a chat channel — a message, a screenshot or a file going to a person or a group. Covers what all channels share: what an address is and where it comes from, what "sent" does and does not mean, and how a failed send looks. Read one reference file for the channel being used; read none to reason about channels in general.
license: MIT
metadata:
  author: vlln
  version: "0.2.0"
---

# 通道

> `$_S` — 这个 skill 的目录。

**这一页只写所有通道都成立的事。** 某个平台长什么样、能发什么、怎么失败，在 `references/` 里，
按通道各一份，用的时候读那一份：现在只有 [references/dingtalk.md](references/dingtalk.md)（钉钉）。

---

## 0. 最短路径（先跑这个，别先读文档）

主动发一条，就一条命令：

```sh
node "$_S/send.mjs" --channel dingtalk chats          # 先拿地址（收件人）
node "$_S/send.mjs" --channel dingtalk text --to <地址> --text "……"
node "$_S/send.mjs" --channel dingtalk image --to <地址> --file 图.png --caption "……"
```

跑通之前**不要**去读 `references/`、不要去翻 dsh-im 源码、不要自己拼 HTTP 请求。
只有脚本失败、或者要解释"为什么发不出去"时，才去读对应通道的 reference。
失败时它会打 `{"sent":false,"code":…,"message":…}`——原样转述，不要猜。

---

## 1. 一条话要出门，只有两种情形

- **有人正在问**：回合里的回复顺着来信自带的回信地址回去，不需要另找地址，也不需要跑脚本。
- **没人问（主动）**：得自己拿一个**地址**发出去。地址是这个 skill 唯一要外部给的东西。

两种情形走的是不同的路。回复那条路顺，主动那条路要地址、要凭据、要自己判断有没有送到。

## 2. 地址从哪来

- 世界给两样东西：**收件人**和**凭据**。凭据通常已经在这台机器上，收件人不是。
- **地址的形状由通道定，跨通道不通用。** 一个通道的 `p2p:…` 在另一个通道里什么都不是。
- 地址**不靠自己拼**：从通道自己记下来的对话里取（`chats` 子命令就是干这个的），
  或者从对方最近一条消息里取。拿不到就说明这个通道上还没有对话——先去说一句话，再回来取。

## 3. 怎么确认发出去了

- 脚本成功时打一行 `{"sent":true,…}`，退出码 0。**这行只说明平台收下了请求**，
  不代表送达、不代表已读、也不代表对方看得见。
- 平台**不给回执**。真正能确认的只有对方回话。
- 失败时退出码 1，打 `{"sent":false,"code":…,"message":…}`。`code` 是平台原文，
  不是翻译过的分类——看不懂就原样转述，别猜。
- 脚本**不重试**。所以同一条命令跑两次就是两条消息；分条发送也没有事务，
  前面几条已经出门，后面那条失败不会撤回。

## 4. 读哪一份 reference

判据是**按目标通道读一份**，不是全读：

- 已经知道要走哪个通道 → 只读那一份。
- 还不知道有哪些通道 → `ls "$_S/references"`（或者把 `--channel` 写错，错误里会列出全部）；别把每个都读一遍。
- 只想弄清"通道"这件事 → 这一页够了，一份都不用读。

理由很实在：每份 reference 记的是那个平台自己的坑（谁能收、什么形态会被吞、失败时返回什么），
互相矛盾的地方比通用的地方多，全读只会把两个平台的规则混在一起。

## 5. 命令形状

```
node "$_S/send.mjs" --channel <通道> chats
node "$_S/send.mjs" --channel <通道> text  --to <地址> --text "……"
node "$_S/send.mjs" --channel <通道> image --to <地址> --file 图.png --caption "……"
node "$_S/send.mjs" --channel <通道> file  --to <地址> --file 报告.pdf
```

- 渠道名写错 → 退出码 1，并列出所有已知通道，不猜相近的名字。
- 地址格式写错 → 退出码 1，`message` 里说清这个通道要什么形状。
- 具体通道的地址长什么样、四个子命令都支持哪些，看那一份 reference。

## 6. 加一个通道的规矩

加一个平台 = **加一份 `references/<channel>.md` + 在 `send.mjs` 的 `channels` 里加一个分支**。
不新增 skill、不改这一页。这一页里出现平台名，就是加错了。
