# Universal export progress

Goal: full approved design in PR #254, including all 96 registered agents.
Status: active; initial internal archive-store milestone implemented.

## Evidence on 2026-12-01

- `pnpm typecheck`: exit 0.
- `pnpm build`: exit 0.
- `node --test test/archive.test.ts`: 8 passed, 0 failed.
- `pnpm test`: 83 passed, 0 failed after enabling loopback fixture listeners.
- `git diff --check`: exit 0.
- Independent security/correctness reviewer found merged-message overflow and
  missing fsync. Overflow regression was observed failing, then passing after
  validating merged snapshots before replacement. Writes now fsync file and
  directory. A further failing regression preserved normal token usage metadata
  while retaining credential redaction. No remaining demonstrated grant/path bypass.

## Decisions and constraints

- Core-only batch does not claim native export support or CLI/MCP availability.
- Snapshot size is limited to 64 MiB per source and 100,000 messages per conversation;
  exceeding either must preserve the last readable snapshot. Scalable storage is
  required before large histories can satisfy the full goal.
- Root must be private and operator-owned. OS aliases in ancestor directories are
  canonicalized; links inside archive paths are rejected. Malicious same-user
  concurrent filesystem mutation is outside this core's threat model.
- Interrupted writer locks require explicit operator inspection; automatic export
  recovery belongs to the export-job batch.
- Coverage document lists all 96 registrations as pending native-reader investigation.

## Next operations

1. Open and verify the core milestone PR and its required CI; integrate only when
   all gates are met. Scope documentation remains a separate PR (#254).
2. Investigate native Codex/Claude/Pi session formats and Grok reference source;
   preserve source provenance and define source adapters from actual schemas.
3. Implement native readers, portable conversation Markdown/JSONL, attachments,
   resumable export jobs, shared CLI/MCP orchestration and offline query endpoints.
4. Finish remaining coverage rows; independent review and whole-goal audit.

The deepseek-super-agent orchestration state is not changed: this work is in the
separate bridge-anything repository and does not schedule that project's loop.

## Native local-reader batch on 2026-12-01

Core PR #255 merged normally as main commit 0cfc406 after all CI checks passed.
Scope/design PR #254 also merged after user design confirmation and green CI.

The next batch adds Pi v3, Codex rollout and Claude transcript readers; portable
Markdown/JSONL/raw views; five conditional CLI/stdio/HTTP MCP tools; safe per-file
errors; offline paginated queries. Native fixture provenance is in EXPORT_COVERAGE.

Independent whole-branch review identified three defects. Regression tests were
observed failing, then passing after: file-scoped conversation IDs preserve
multiple rollouts/subagent files sharing a native ID; canonical source/archive
overlap is rejected; Pi custom, bash execution and summary text is projected.
The native ID and all original parsed records remain in raw metadata.

Validation after fixes: `pnpm typecheck` exit 0; `pnpm build` exit 0;
`pnpm test` 98 passed, 0 failed; `git diff --check` exit 0. Typecheck caught a
response-typing issue in the HTTP fixture, corrected with the MCP result schema.

No live history or account was accessed. Only 3/96 registrations have readers,
with fixture-only verification and no extracted attachments. Remaining native
readers, Grok online export, attachment downloads, scalable storage, durable
export jobs/cancellation, and full native/live acceptance remain unfinished.
Next: create and integrate this batch after CI; then implement Grok Bot/chat
source and attachment flow using the reference tool's actual source contracts.

## Integration checkpoint

PR #256 merged normally as main commit 16306b3 after all CI and native
interoperability checks passed. Main includes the three native readers and five
conditional CLI/stdio/HTTP archive tools. Integration typecheck passed.

Current branch: codex/grok-history-export, based on 16306b3. Next action:
implement the Grok online reader/attachment plan in
2026-12-01-grok-history-export.md, starting with HTTP fixture tests and fixed-origin
request validation. The reference protocol was inspected directly; no live
cookie or account history has been accessed. Goal remains active and incomplete.
