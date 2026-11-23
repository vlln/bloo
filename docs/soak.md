# Real DSH soak

Set `WGB_DELIVERY_TEST_IMAGE` and `WGB_DELIVERY_BROWSER_IMAGE` to locally available
digest-pinned verifier images to include supplied-code reviews: one initial new-app
review, then Node/browser candidates among the ordinary tasks. The driver generates
patches and actual TAP reports; the normal `deliver` path independently reruns them
and browser testers exercise the app. These are synthetic user-supplied candidates,
not claims that the Worker implemented or ran them. Verification coverage is reported
separately by the checker. Use `--fault-every 5m` to leave time for browser verification
between faults (default remains 90s). `run.json` records the image pins and cadence.

Requires Linux (`/proc` RSS/fd sampling), Node 24.9+, the DSH CLI and the SDK
development link described in AGENTS.md. Install root dependencies **before**
linking `node_modules/@deepseek-ai`. This makes paid real DeepSeek calls.

```sh
# Supply the key through your execution environment, never a file or CLI argument.
# In Devin exec: env={"DEEPSEEK_API__KEY":"secret:personal:DEEPSEEK_API__KEY"}
node scripts/soak.mjs --duration 15m --seed 42 --pace 12s \
  --run-dir "$HOME/wgb/soak-runs/smoke"
node scripts/soak-invariants.mjs --run-dir "$HOME/wgb/soak-runs/smoke"
node --test tests/soak.test.mjs
```

`--duration` defaults to `4h`; `--pace` to `30s`; bare numbers mean seconds.
Compound durations such as `2h30m` are accepted.
`--quiet-tail 30m` appends 30 minutes of the same paced workload without injected
faults, then the usual drain. The default tail is zero. RSS analysis excludes the
first three samples of each process PID, including after restarts, before selecting
the analysis window. Fewer than three stable samples are reported as unexercised.
The seed controls workload/decision choices, not model nondeterminism or OS timing.
The run directory must not exist. Default: `~/wgb/soak-runs/<timestamp>`.
Each run creates independent main/Worker DSH and content homes plus a separate
Gateway data directory. Only main loads the product bundle; Worker is an ordinary
web-profile DSH. Both use deepseek-official/deepseek-chat. Pairing is saved under
**main/dsh**, and a real model `work_list` result must see the host before load.
The Gateway discovers the main through a run-local ui.json link, including after
restart. Quiet hours are disabled in the isolated overlay so short promises can fire.
No desktop or deployment scripts are started.

The driver sends authenticated Gateway chat/work requests, answers questions,
reviews deliveries with 70/30 accept/request_changes choices, approves its own
memory-revocation confirmations, and requests memory mutations/promises through
chat. Only `remember`/`revoke` confirmations are approved; capability grants and all
other or malformed confirmations are rejected, with the decision recorded in the
ledger. This workload does not register capabilities or exercise grant lifecycle
coverage; use the extension-grants tests for that.
Rejection instructions normally vary per revision. On a subsequent rejection of
the same Task, a seeded 15% choice deliberately repeats the previous instruction
to exercise repeated-finding escalation; the ledger records `deliberateRepeat`.
Read-only RemoteTarget calls observe model turn completion and Worker session
identities; they do not dispatch Tasks or mutate memory. Tasks use tiny arithmetic
to avoid filesystem permission approvals. Some ask the Worker to ask a native question.
Promise requests are independent reminders, with no Task or Worker. One is always
registered before random load; others are seeded workload choices, due two minutes
later. The ledger records each reminder's actual promise ID and deadline. Snapshots
correlate its queued wake request to the completed reply turn; the checker requires
both wake acceptance and a reply naming the correct reminder marker within 60 seconds
of its deadline (or the next notification window when quiet hours apply).

Gateway payload history retains 1,000 live records and fewer than 2,000 JSONL rows;
the live recent-ID cache retains 1,000 IDs. A SQLite index retains fixed-size SHA-256
delivery fingerprints for exact restart deduplication outside that cache. This index
necessarily grows with unique deliveries: arbitrary old ID replays remain supported.
Main outbox compaction retains the newest 1,000 records plus all unacknowledged rows.
The Gateway persists its upstream cursor before acknowledging it. Inbox compaction
retains the newest 200 rows plus pending rows beyond its committed watermark.
Pending backlogs are not discarded just to meet a cap. Lifecycle diagnostic logs
rotate at 1 MiB, retaining two backups each; they are not recovery journals.
Reply dedup uses bounded per-session cursor IDs and durable event sequences, not an
ever-growing process-global ID set. V8 heap metrics are not collected: the existing
host has no cheap heap-stat endpoint; RSS/fds remain available without enabling an inspector.

Faults cycle main, Worker, Gateway; the first cycle uses SIGTERM, the next SIGKILL.
Spacing is min(90 seconds, duration/7), at least 20 seconds, measured after the
previous restart. Faults are serialized and never intentionally stop multiple
services together. `--no-faults` disables them. Chat is serialized and may delay a
scheduled fault until its 90-second turn budget finishes; workload pace is a minimum
gap after the previous response, not a requests-per-second guarantee.
After load, a 90-second drain handles cards without adding work. SIGINT/SIGTERM
stops load and cleans up only child PIDs the driver owns, with bounded TERM→KILL
escalation. Hosts are restarted with the same homes and ports; no global pkill.

## Evidence and checks

- `ledger.jsonl`: every requested chat/expectation, observed dispatch identity,
  successful card decision, confirmation, fault and process lifecycle/error.
- `metrics.jsonl`: one sample/minute plus initial/final; per-process PID/RSS/fds,
  every regular file size beneath each home, top 20 files, durable state/queue counts.
  Profile dependency symlinks are not followed. Chat model-turn latency is recorded
  for every message in the ledger and batched into metrics samples, not confused
  with HTTP admission time.
  Completion waits for the RPC-tagged user message to be consumed and that turn
  to finish, not merely for queued inbox admission or an unrelated Worker wake.
  `counts.activeWorks` distinguishes actively monitored runs from retained history.
  FD series are keyed by role and PID; do not concatenate them across restarts.
- `snapshot.json`: last read-only state/views/Worker inventory while services are
  live; the standalone checker uses this saved observation after clean shutdown.
  A system/message observation captures the latest rendered system prompt when
  the SDK exposes it; otherwise bootstrap coverage is explicitly SKIP.
- `main.log`, `worker.log`, `gateway.log`: retained process diagnostics; key values
  and URL query strings are redacted. Homes still contain normal DSH authentication
  state. Treat the entire run directory as private; do not include it in patches.
- `check.json`: driver final report. The checker prints a table and JSON numbers;
  exit 0 = no failures, 1 = invariant/operational failures, 2 = invalid input/harness
  setup error. SKIP coverage is not a passing exercise of that behavior.
  Ledger entries newer than `snapshot.at` are excluded from live checks. Expected
  blocked originals and pending root-cause investigations are counted separately;
  duplicate investigations for the same original and normalized finding fail.

Cards are checked against current Task/run identities (there is no stored card
publication-revision field). Historical memory versions are not mistaken for
multiple currently active versions. Due promises may be delivered, withdrawn,
superseded or have a durable wake receipt; absence of a requested promise is a
separate failure. An unaccepted delivery can legitimately leave a live Task.
The checker intentionally flags unflushed replies and unmatched requested Tasks
after drain, including effects of injected faults: failures are evidence, not
automatically product bugs. Idle/finished Worker sessions still count as live if
the original indexed active run and remote session exist. This is not a liveness
proof that a model will eventually resume them.

Memory expectations match a stable fact marker and value on the same rendered
line, allowing the model to paraphrase surrounding prose. Corrections also require
the old value to disappear from both rendered files and the captured bootstrap.
Only the latest version of each ledger record is current; duplicate active records
for the tracked logical marker fail even when they have distinct IDs.

Growth uses least-squares bytes/minute over the last 10 samples, default thresholds
5 MiB/min per file and 10 MiB/min RSS. RSS fits only samples of the latest PID, never
across restart discontinuities. Fewer than three overall samples are marked SKIP.
Override with `--window N --file-mb-min N --rss-mb-min N --latency-ratio N`.
The last-quarter p95 latency is flagged above 3× the first-quarter p95; both p50
and p95 are reported. Short runs/restarts weaken slope evidence; inspect sample
counts, raw metrics and operational errors before attributing a failure.
