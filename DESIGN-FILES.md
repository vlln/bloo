# 文件结构与可替换性

> 文档角色：局部内容布局与升级合并方案。产品定位以[产品基准](docs/product-baseline.md)为准，现有职责见[工程职责地图](docs/project-layout.md)。
> 本文中的文件布局不是完整任务状态协议；“她家可写”是内容层描述，不授予任意文件写入或自修改权限，具体操作仍受宿主权限与审批约束。

"可成长、可替换"不是一句理念，是一组文件名和一套覆盖规则。这份文档定的是：什么东西放在哪儿、文件名是什么、谁能改、升级时怎么合并。

没有这层，换一种说法、加一个动作、她自己改一句习惯，都要动代码。

---

## 1. 两层

| 层 | 在哪儿 | 谁写 | 升级时 |
|---|---|---|---|
| 出厂层 | 包内 `personas/` | 我们 | 换新的 |
| 她的家 | `$WHALE_DATA/workspace/` | 她和用户 | 按 §5 合并 |

出厂层永远只读。她的家永远可写。运行时读的是合并后的结果。

---

## 2. 目录

```
whale-girl-bot/personas/            出厂层
  characters/<id>/CHARACTER.md        她是谁
  voices/<id>/VOICE.md                她怎么说话
  motions/<id>/                       她的动作库
    rig.json                            身体分区
    clips/*.json                        片段
    assets/*.png                        逐帧素材
  seeds/<id>/                         第一次见面时的种子
    USER.md  MEMORY.md  NOTES.md  DREAMS.md
  packs/<id>.json                     组合：引用上面四个
```

```
$WHALE_DATA/workspace/             她的家
  IDENTITY.md                         她是谁（= CHARACTER）
  SOUL.md                             她怎么说话（= VOICE）
  AGENTS.md                           操作规则（插件拥有）
  USER.md  MEMORY.md  NOTES.md  DREAMS.md
  memory/YYYY-MM-DD.md                日记，只追加
  motion/clips/*.json                 她自己长出来的动作
  pack.json                           当前这套的快照
  pack.lock.json                      出厂文件的 hash 清单
```

她的家里是**拍平的文件名**，不再套一层 id 目录。理由：她改的就是那三份文件，多一层目录只是让路径变长。

---

## 3. 名字就是契约

这九个文件名是固定的。改文件名 = 改契约，意味着所有读它的地方一起改。

| 文件 | 是什么 | 谁拥有 | 她能改吗 |
|---|---|---|---|
| `IDENTITY.md` | 她是谁：来历、关系、脾气、底线、样子 | 出厂 + 她 | 能改，写完就生效；宿主通知用户，用户可一键撤回 |
| `SOUL.md` | 她怎么说话：句子长短、称呼、语气、示例 | 她 | 能改，写完就生效；宿主通知用户，用户可一键撤回 |
| `AGENTS.md` | 操作规则：怎么写记忆、怎么用工具 | 插件 | 不能 |
| `USER.md` | 她以为你是谁 | 记忆合并 | 自动 |
| `MEMORY.md` | 她以为发生过什么 | 记忆合并 | 自动 |
| `NOTES.md` | 她手头在等的事 | 她 | 能 |
| `DREAMS.md` | 她整理记忆时留下的判断 | 记忆合并 | 自动 |
| `memory/YYYY-MM-DD.md` | 当天流水 | 她 | 能，只追加 |
| `motion/clips/*.json` | 她的动作 | 她 | 能，加新片段 |

---

## 4. 组合：一份 pack.json

```json
{
  "schema": "pack/1",
  "id": "whale-girl-default",
  "character": "whale-girl",
  "voice": "childlike",
  "motion": "whale-girl",
  "seeds": "whale-girl"
}
```

换一套人 = 改一行。混搭 = 角色 A + 语言 B + 动作 C，各自独立。

出厂层里 `personas/packs/*.json` 是备选的几套；她的家里 `pack.json` 是她现在用的那一套的快照。升级时不覆盖她的选择。

---

## 5. 覆盖与升级

`pack.lock.json` 记着每个出厂文件在自己家那份的出厂 hash：

```json
{
  "IDENTITY.md": {"from": "characters/whale-girl/CHARACTER.md", "sha": "…"},
  "SOUL.md":     {"from": "voices/childlike/VOICE.md",        "sha": "…"}
}
```

升级时逐个文件判断：

| 情况 | 做什么 |
|---|---|
| 她家没有这个文件 | 从出厂拷一份 |
| 她的 hash == 出厂旧 hash（她没动过） | 换成新版，旧版存 `.bak-时间戳` |
| 她的 hash != 出厂旧 hash（她动过） | **保留她的**，新版存成 `<文件>.new`，日记写一行「有新的说法，我没换」 |
| 这个文件从来只有她（日记、NOTES、motion/clips） | 永远不碰 |

这一条是"可成长"的地基：她改过的东西，升级不会冲掉；她没碰过的东西，跟着版本走。

---

## 6. 成长落在哪

她要"自己变"，落盘只有三条路：

| 她想做的 | 写到哪 | 闸门 |
|---|---|---|
| 改自己说话的习惯 | `workspace/SOUL.md` | 写完就生效；宿主只查不为空、不超长、没有密钥，每次都通知她告诉用户，用户可一键撤回 |
| 给自己编一个新动作 | `workspace/motion/clips/<id>.json` | 校验通过就生效 |
| 改自己的来历、底线、样子 | `workspace/IDENTITY.md` | 同上；没过检查就放回原样，她只能告诉用户想改什么、为什么没生效 |

三条都要求同一件事：日记里有那一行。没有来处的改动，不算成长，算漂移。

人设两份文件和她自己写的用法是同一条规则（`docs/memory-ledger.md`「Her own persona changes」）：改动写完就生效，不等回放；
宿主记下改之前的内容并通知用户，用户在「设置 → 记忆 → 文件」里一键撤回；撤回后宿主告诉她这是用户的决定，不要再写回去。不管用什么工具改的都算她的改动。用户自己在那一页的编辑是他的，不记成她的改动。

---

## 7. 校验

`pack` 和 `clip` 都要能被机器验一遍，不靠人眼看。

**id**：`^[a-z][a-z0-9-]{1,31}$`（片段用下划线：`^[a-z][a-z0-9_]{1,47}$`）

**文件**：

- `CHARACTER.md` / `VOICE.md` 必须有 front-matter，`schema` 是 `character/1` / `voice/1`，有 `version`。
- `clip.json` 的 `id` 必须等于文件名（`finish_wide.json` → `"id": "finish_wide"`）。
- `clip.json` 的 `slot` 必须在 17 个槽位里（`DESIGN-UI.md` §5.3）。不在的一律拒绝，不静默忽略——槽位拼错是最容易犯又最难发现的错。
- 同一个目录里两个文件同 id = 拒绝启动。
- 未知字段忽略；未知 slot 报错。
- `pack.json` 引用的每个 id 都必须存在。

**入口**：`python3 motion/verify.py`（或 `pet.py --check`）。输出一张表，任何一条不过就退出码非零。

现在的缺口：`SOUL.md` / `IDENTITY.md` 还没有 schema 校验；她自己的改动只有三项便宜检查（§6）加事后撤回，不是 schema。

---

## 8. 不变量

1. 出厂层只读，她的家可写。
2. 文件名固定九个，路径固定两层。
3. 她没动过的文件跟着版本走；她动过的文件永远不被覆盖。
4. 每次她改动自己的文件，日记里有一行。
5. 片段 id = 文件名，槽位必须在表里。
6. 换角色、换语言、换动作是改一行 `pack.json`，不改代码。
