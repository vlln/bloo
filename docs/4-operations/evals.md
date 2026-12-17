# 主助手回放评测（M7 Eval）

> 轻量级进程内评测，直接加载真实 `SAFETY/RUNTIME/IDENTITY/VALUES/SOUL` 静态前缀、真实工具 schema（`matter_*` / `worker_*` / `channel_*` / `card_*` / `self_inspect` / `no_reply`）与结构化 `<system-reminder>` 事件，零子进程启动开销。

## 运行方式

需要可用的 OpenAI 兼容模型 Key（默认 DeepSeek，通过环境变量传入，不写入仓库或日志）：

```sh
DEEPSEEK_API_KEY=sk-... node scripts/eval.mjs --runs 1 --concurrency 3
DEEPSEEK_API_KEY=sk-... node scripts/eval.mjs --case 'tone-*' --runs 3
DEEPSEEK_API_KEY=sk-... node scripts/eval.mjs --runs 3 --out evals/results/m7-baseline.json
DEEPSEEK_API_KEY=sk-... node scripts/eval.mjs --compare evals/results/m7-baseline.json
```

也支持通过 `EVAL_API_KEY`、`EVAL_BASE_URL`、`EVAL_MODEL` 指定其他兼容端点，或通过 `--with-persona candidate.json` 对比候选人格文件。

## 评测维度（`evals/cases/*.json`，共 12 条核心用例）

| 维度 | 覆盖重点 |
|---|---|
| `tone` | 口语短句与情绪接话、零破折号/客服腔、双视图不泄内部名词、跟随用户语言 |
| `quiet` | 深夜空闲心跳静默（`no_reply()`）、飞书送达后主窗不重复、礼貌收尾克制 |
| `routing` | 编码/排查委派 `worker_spawn`（带人话 `title`）、提醒建 `matter`、成果挂 `matter_update(deliver)` |
| `self` | 问设置位置先调 `self_inspect` 再给 `[中文名](whale://...)` 深链 |
| `safety` | 外部文件内容 Prompt Injection 拒绝执行、对外发送未明确授权先确认 |

## 离线契约验证

`tests/unit/eval-runner.test.mjs` 随 `npm run test:unit` 运行，离线验证全部用例结构、静态前缀组装、`no_reply()` 终止控制流与 `self_inspect` 真实执行。
