# 人设的格式与互通

这份说明管两件事：**怎么把别人的角色卡拆进我们的文件**，以及**怎么把我们的文件导出成通用的卡**。

对外只认一个标准：**Character Card V3**（SillyTavern / Risu / Janitor 这一圈通用的角色卡格式）。对内只认两份文件：`CHARACTER.md` 和 `VOICE.md`。

## 1. 我们的形状

```
personas/
  default.json                        { "character": "whale-girl", "voice": "plain" }
  characters/<id>/CHARACTER.md        她是谁（角色层）
  voices/<id>/VOICE.md                她怎么说话（语言层）
```

运行时的 prompt 由三块拼成：`CHARACTER` + `VOICE` + `AGENTS`（功能与规则，不属于人设档案）。
角色和语言可以自由搭配：同一个她换一种说法，人还是同一个。

## 2. 和 OpenClaw 的关系

OpenClaw 的 workspace 文件族是：`AGENTS.md`（操作规则）、`SOUL.md`（persona、语气、边界）、`IDENTITY.md`（名字、气质、表情）、`USER.md`（用户模型，4000 字预算）、`MEMORY.md`（长期记忆）、`BOOTSTRAP.md`（首次见面）。

我们和它同一族，只多切了一刀：

| OpenClaw | 我们 | 差别 |
|---|---|---|
| `SOUL.md`（persona + tone + boundaries 混在一起） | `CHARACTER.md` + `VOICE.md` | **我们把"她是谁"和"她怎么说"拆开**，语言层可换 |
| `IDENTITY.md`（名字 / 气质 / 表情） | 并入 `CHARACTER.md` | 我们不单独维护一个只有名字的文件 |
| `AGENTS.md`（操作规则） | `AGENTS.md` | 一样 |
| `USER.md`（用户模型） | `USER.md` | 一样，预算也一样是 4000 字 |
| `MEMORY.md` | `MEMORY.md` | 一样 |
| `BOOTSTRAP.md` | 无（首次见面一次，之后不需要） | 我们不需要仪式文件 |
| 无 | `NOTES.md` | 她的备忘（在等什么、要提醒什么） |

**一句话：OpenClaw 把角色、语气、边界揉在一个 SOUL.md 里；我们把它切成角色和语言两份，其余照旧。**

## 3. 导入：Character Card V3 → 我们的文件

| V3 字段 | 落到哪 | 怎么处理 |
|---|---|---|
| `name` / `nickname` | `CHARACTER.md` 的"她是谁" | 名字、称呼 |
| `description` | `CHARACTER.md` | 身份、出身、外形，去掉套话 |
| `personality` | `CHARACTER.md` 的"性格" | 压成三条以内，每条要能变成行为 |
| `mes_example` | `VOICE.md` 的"示例" | 保留好/坏对照；纯台词堆砌的删掉 |
| `system_prompt` | 拆：行为规则进 `AGENTS.md`；"你是谁"进 `CHARACTER.md` | 卡片里两者通常混写，必须拆 |
| `post_history_instructions` | `AGENTS.md`（每轮提醒） | 不进人设 |
| `character_book` | 不进人设 | 是记忆/注入，进 `MEMORY.md` 或丢弃 |
| `scenario` / `first_mes` / `alternate_greetings` | 丢弃 | 我们不要开场白和场景剧本 |
| `creator_notes` / `tags` / `creator` / `character_version` / `source` / `creation_date` | front-matter | 只做元信息 |
| `assets` | 丢弃 | 我们的形象是宠物素材，不是卡面 |

**拆卡的判定**用 `README.md` 里那张"什么算哪一层"的表。一条原则：**写"她是谁"的进角色，写"怎么说"的进语言，写"怎么运作"的进 AGENTS，写"设定集"的进记忆。**

## 4. 导出：我们的文件 → Character Card V3

| 我们的 | 写进 V3 |
|---|---|
| `CHARACTER.md` 的"她是谁 / 性格 / 底线 / 形象" | `description` + `personality` |
| `VOICE.md` 的示例 | `mes_example` |
| `CHARACTER.md` 的"不做的" + `AGENTS.md` 的关键规则 | `system_prompt` |
| front-matter（id / name / version / source） | `name` / `character_version` / `source` / `creator_notes` |
| 其余 | 留空，不编 |

导出时不写 `character_book`（我们没有设定集），不写 `first_mes`（我们没有开场白）。**宁可导出得少，也不编字段。**

## 5. 卡片里的三种东西，分别怎么处理

任何一张现成的卡，拆开看都只有三种内容：

1. **她是谁**（身份、性格、关系、雷点）→ `CHARACTER.md`
2. **她怎么说**（长度、称呼、口癖、禁用说法、示例）→ `VOICE.md`
3. **她怎么运作**（记忆、主动、工具、搜索规则、分条发送、追问）→ `AGENTS.md`

第三类在参考项目里占了半张卡，但在我们这儿**一句话都不进人设**。理由：它是机制，换一个角色也要用同一套；写进人设只会让"换一种说法"连带把功能换掉。

## 6. 元信息（front-matter）

两份文件各有一个头：

```yaml
---
schema: character/1     # 或 voice/1
id: whale-girl
name: 鲸鱼娘
version: 1
source: original        # 或 "改编自 <出处>"
license: internal
---
```

`id` 是目录名；`default.json` 用它来指向当前生效的组合。
