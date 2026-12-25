---
name: feedback-reflect
description: Use when the user asks to diagnose a recent mistake, unexpected tool call, loop, or failure and optionally prepare a redacted bug report or Eval seed.
license: AGPL-3.0-only
---

# 本地轨迹反思（Feedback Reflection）

按以下三步完成本地根因分析与受控草案导出：

1. **读取脱敏轨迹**：调用 `feedback_inspect`（默认 `tier: 1` 查看结构化骨架；需要排查提示词或语义误解时再显式使用 `tier: 2`），结合 `diagnostics.recentErrors` 与 `trajectory` 定位具体出错环节。
2. **归类并提炼**：
   - `env_config`（缺凭据、未连接、权限或本机环境问题）：直接用日常人话和 `[名称](whale://settings/...)` 链接引导用户在本机修复，不滥发缺陷单。
   - `product_defect`（Prompt 跑偏、工具描述歧义、调度/路由或状态 bug）：提炼简洁根因假设，并尽量构造一条对齐 `evals/cases/*.json` 结构的最小脱敏 `evalSeed`（仅含 `id`、`dimension`、`setup.now`、`input`、`expect`）。
3. **确认门控落盘**：调用 `feedback_propose` 经用户确认卡展示完整脱敏草案与 Eval 种子；只有用户明确批准（`allowed-once`）后，草案才会写入 `<WHALE_HOME>/feedback/drafts/` 与 `<WHALE_HOME>/feedback/eval-seeds/`。严禁绕过确认卡或外发未脱敏私聊原文。
