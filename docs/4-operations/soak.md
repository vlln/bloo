# Real DSH 长程压测手册

> 本手册仅说明压测的运行条件、命令参数与结果判定方法。

## 1. 前置条件

- **平台与环境**：Linux（采集 `/proc` RSS/fd）、Node 24.9+、DSH CLI 及根 `AGENTS.md` 所述的 SDK 开发链接（先装根依赖，再建 `node_modules/@deepseek-ai` 链接）。
- **模型密钥**：压测会发起付费真实模型调用，密钥通过环境变量（如 `DEEPSEEK_API__KEY`）注入，严禁写入文件或命令行参数。
- **可选验证镜像**：如需在压测中开启代码复跑或浏览器核验，配置本地 digest-pinned 镜像环境变量 `WGB_DELIVERY_TEST_IMAGE` 与 `WGB_DELIVERY_BROWSER_IMAGE`（建议配合 `--fault-every 5m`）。

## 2. 运行命令

```sh
# 1. 启动隔离压测（run-dir 须为不存在的新目录）
node scripts/soak.mjs --duration 15m --seed 42 --pace 12s \
  --run-dir "$HOME/wgb/soak-runs/smoke"

# 2. 离线校验不变量并生成报告
node scripts/soak-invariants.mjs --run-dir "$HOME/wgb/soak-runs/smoke"

# 3. 压测回归单测
node --test tests/soak.test.mjs
```

## 3. 常用参数

| 参数 | 说明 | 默认值 |
|---|---|---|
| `--duration` | 总压测时长（支持 `2h30m` 等复合写法） | `4h` |
| `--pace` | 两次负载请求间的最小间隔 | `30s` |
| `--seed` | 工作负载与决策序列随机种子 | 随机 |
| `--run-dir` | 隔离运行输出目录（不可已存在，含私密状态勿入库） | `~/wgb/soak-runs/<timestamp>` |
| `--fault-every` | 进程故障注入间隔 | `90s` |
| `--no-faults` | 关闭故障注入 | 关闭 |
| `--quiet-tail` | 结束前追加无故障收尾负载时长 | `0` |

## 4. 输出与判定

- 检查器生成 `check.json`（与 `ledger.jsonl`、`metrics.jsonl`、`snapshot.json` 及脱敏日志同存于 `--run-dir`）：
  - 退出码 `0`：全部不变量通过。
  - 退出码 `1`：存在不变量或运行失败。
  - 退出码 `2`：入参或运行环境配置无效。
- 标注 `SKIP` 的覆盖项不计为通过。
