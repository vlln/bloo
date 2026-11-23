# Unified memory ledger

`.facts.json` (schema 2) remains the only long-term memory store. Existing IDs,
revision history, evidence, tombstones and the per-service serialized write queue
are retained. `description`/`scopeId` remain compatibility fields for the Web API;
new records also expose `text`, `scope`, `kind`, `confidence`, `added`, `last_used`
and accumulated `sources`. `source` identifies the latest contributor. Old `user`
and `agent` source names normalize to `user_said` and `agent_inferred`.

## Migration

- Old unversioned facts get stable IDs and **medium** confidence. Versioned entries
  missing confidence also default to medium, except an explicitly recorded
  `user`/`user_said` source defaults to high. A legacy import is not evidence that
  the user explicitly requested a rule.
- USER/MEMORY Markdown entries are imported once with stable IDs. Explicit
  `source: user` becomes high; other existing Markdown memories become medium.
  Free-form non-heading lines are also imported. Subsequent edits to these files
  are not imported: they are regenerated read-only views, not another database.
- Unfinished NOTES checkboxes become Tasks if the provider receives a Task API.
  Stable Task IDs make retries safe. Without that API they become low memories;
  completed checkboxes are discarded and other NOTES text becomes low. NOTES
  is no longer injected, searched or writable as task state. The original file
  is left in place as migration input, not used as live state.
- Old Task/run scope identifiers remain valid API aliases, exposed as
  `project:<old-id>` in the new scope field. New entries accept user, global and
  project scopes. No real content home is required for tests.

## Confidence and use

Explicit user instructions (记住/以后都/从现在开始/别再 or remember/from now on/
always/never) are recognized from the calling Agent's latest human message, not
from model-provided provenance alone. `remember` requires `source=user` as well
to mark an entry user-sourced. Web edits are direct user corrections. Inferences, Worker/web content,
filesystem imports and RSI lessons start low, ignoring a requested high value.
Confirming an existing entry raises one level and preserves the new source;
the same reference cannot raise it again. Contradiction lowers one level and
revokes an already-low entry. Corrections replace the same ID, with old versions
remaining in history. Merges keep both source lists and revoke the merged ID.

Only active high entries are injected, including Worker snapshots/updates.
Recall includes confidence labels and durably refreshes `last_used` without
changing the content revision. At the 100-active-entry budget, eviction uses
`last_used`; a high entry with a user_said source is exempt (so the budget can be
exceeded). Creation and mutations reject likely secrets, OTPs and identity
numbers with host-side heuristics; these are deliberately conservative, not a
general-purpose secret scanner.

Dream supports low additions, confidence changes and source-preserving merges.
It cannot create a high entry or rewrite an existing user's correction. An old
update/delete dream proposal is treated as a contradiction, not a replacement.
RSI requires an explicit passing evaluation, and any applied result is still
agent_inferred/low. Delivery request_changes automatically records a low lesson
with its Task/card reference; retries do not duplicate it.

Daily journals remain raw history. The active daily file keeps the latest 200
nonempty lines; removed prefixes are appended to `memory/archive/<day>.md`, not
discarded. The recent-journal recall API is separate from long-term injection.

## Files he edits directly

`GET /whale/work/files` (Web: `/gateway/work/files`, owner key) lists four files:
`MEMORY.md` and `USER.md`, the two ledger views, and `IDENTITY.md` and `SOUL.md`,
her persona. `POST` with `{ id, content, revision }` saves one whole file;
`revision` names the content the page read, and a copy that moved on is refused
with 409 rather than merged. The Web page is Settings → 记忆 → 文件 (Files), with
a line at the top of each file saying what it is for.

The ledger stays the source of truth for memory. A memory file is served as one
line per active entry, `- text`, with ` [low]` or ` [medium]` appended while the
entry is not high; confirmation rules are not shown. A save is compared line by
line with the ledger and applied as ledger changes inside one mutation, so it is
all or nothing:

- a line left as it was, or only moved, changes nothing;
- a rewritten line corrects the same entry (same ID, old text kept in history);
- a line whose tag was removed is confirmed as it stands;
- a removed line revokes its entry; a new line creates one (`USER.md` in the
  `user` scope, `MEMORY.md` in `global`).

Every line he typed or confirmed ends at high with source
`user_said` / `web:files`, including a line that repeats an existing entry, which
confirms that entry instead of duplicating it. The secret heuristics above still
apply and name the refused line. The files on disk remain generated views; the
page shows the ledger's order, not the order he typed.

A persona file is written to the workspace as he left it. An empty file (400) or
one past its prompt budget (413) is refused, and the save is noted in her
journal. The prompt reads both files on every turn, so she has the edit from her
next reply; on a real host a conversation already under way kept its earlier
tone, and a new one followed the edit at once. A pack update keeps an edited file and stores the release next to it
as `<name>.new`, as before.

## Her own persona changes

What he saves from the files tab is his and takes effect at once. A change she
makes to `IDENTITY.md` or `SOUL.md` herself also takes effect at once: nothing
replays it first. The host only runs three cheap checks, tells him every time,
and keeps the text it replaced so he can undo it in one click.

Why no replay: a replay over the existing cases only shows that nothing in those
cases got worse, the cases are not a gold standard, and each change cost
minutes and model tokens. Replay eval stays as the developer's regression suite
(`scripts/eval.mjs`), run when code, prompts or the model change.

- **Written, then checked.** Her `write` / `edit` of either file runs as any
  other tool call. After every tool call, and before each prompt is assembled,
  `plugins/memory-workspace` compares the two files with the text in effect
  (`protocol/persona-changes.mjs`, records under `<content home>/persona/`). A
  file that differs is a change of hers, whatever wrote it: her own tool
  (origin `tool`), a Worker, a shell command or a patch (origin `direct`).
- **Cheap checks.** The new text must not be empty, must fit the file's prompt
  budget, and must not hold what looks like a key or password. These are the
  same three his own save is held to.
- **Passes.** The file stays as she wrote it. The change is recorded as
  `accepted` with the lines added and removed, and the text before it is kept
  as `changes/<n>.before.md`.
- **Fails.** The file is put back, the change is recorded as `rejected` with the
  reason (`empty`, `too-long`, `secret`), and the tool's result carries a line
  saying the write did not take effect and why (`PERSONA_REFUSED`). A refused
  secret is not stored in the record.
- **He is told.** For every accepted or rejected change the host wakes her in
  the main room and she tells him which file changed, what changed and why, or
  what she wanted and why it did not take effect. An accepted change also gets
  a line in her journal. The notice waits 4 seconds so several edits in a row
  reach him as one; a notice that could not be handed over stays due and goes
  out with the next one or when the host starts.
- **One change, not five.** Edits she makes before he has been told about the
  first are folded into the same change: one notice, and one undo back to the
  text before all of them. If she puts the text back herself in that window the
  change is dropped (`superseded`) and nothing is reported.
- **Undo.** `POST /whale/work/files` with `{"undo": <change id>}` puts back the
  text the change replaced and marks it `reverted`; her journal gets a line and
  the host tells her in the main room that he undid it and that she is not to
  write it back unless he asks. Only the change the file currently stands on can be undone
  this way: after a later change, his own edit, or a write from outside, the
  host answers 409 and he edits the file directly.
- **His edits.** A save from the files tab is recorded as the text in effect and
  is never listed as a change of hers.
- **Start.** Whatever is on disk before her first turn or tool call after the
  host starts (the seeded files of a first run, a pack update, an edit made
  while it was down) becomes the text in effect. A change an earlier release
  left waiting for its replay is settled at that point: it takes effect if it
  passes the checks and the file has not moved since, otherwise it is dropped.

`GET /whale/work/files` also answers `changes`: her changes newest first with
`id`, `file`, `state` (`accepted`, `rejected`, `superseded`, `reverted`; `pending`
and `blocked` only in records from an earlier release), `origin`, `undoable`
(the file still stands on this change), the lines added and removed (at most 12
each) and the reason for a refusal, never the whole candidate. The files tab
lists the newest four under each persona file, in Chinese and English, with an
Undo button on the undoable one. The last 40 settled changes are kept.

`scripts/persona-gate.mjs` is still there as a developer tool: it replays the
existing cases with one recorded change in place and prints a verdict. Nothing
in the host calls it.

## Checks

`node --test tests/*.test.mjs`; `npm run build` in `client/`.
`tests/memory-real-dsh.test.mjs` uses an isolated sdk-minimal DSH process and skips
unless DEEPSEEK_API_KEY is available. It exercises actual model tool calls, then
verifies the next Agent's contributed system-memory section. It does not start
the product host or desktop pet. No changes to the main Agent tool list are
needed for this storage migration.
