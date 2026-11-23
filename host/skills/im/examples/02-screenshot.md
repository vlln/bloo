# 例子二：一张截图加一句话

场景：她跑完一次检查，屏幕上有一张图，要连图带话送过去。走钉钉。

**发出去的样子**

先来一句话：

> 桌角跑起来了，没闪。

紧接着一张图。

**命令**

```sh
node "$_S/send.mjs" --channel dingtalk image \
  --to p2p:20485232151259267 \
  --file /tmp/whale-shot.png \
  --caption "桌角跑起来了，没闪。"
```

**回来的东西**（实测）

```json
{"sent":true,"kind":"image","mediaId":"@lALPM2MGE6Tx9XXNAQDNAQA"}
```

`--caption` 是先发那句话，再发图；图在后面，所以他先看到字再看到图。不想配字就把
`--caption` 去掉。

**规矩**

- 图片消息本身带不了文字，所以配的字永远是一条独立的文字消息。
- 图走「先上传拿 `media_id`，再发图片消息」两步。上传失败是
  `{"sent":false,"code":"upload-…","message":"…"}`，不会静默。
- 私聊 `p2p:<userId>`；群里要 `group:<openConversationId>`，而且那个群得先有这个机器人。
- 文件同一个样子，换子命令：`node "$_S/send.mjs" --channel dingtalk file --to … --file 报告.pdf`。

**还有一条路**：在她自己的一个回合里（有人正在跟她说话），把文件交给 `dsh_im_return_file`
工具，图会跟着那条回复一起发，不用另跑脚本。那条路只在触发她的那条消息的会话里有效，
而且只在代码里看到过，没有真发过。

参考：[references/dingtalk.md](../references/dingtalk.md)。
