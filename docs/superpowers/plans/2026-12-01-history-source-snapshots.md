# History source snapshot implementation plan

> **For agentic workers:** Execute inline with executing-plans and TDD. Independently review source filesystem access, WAL correctness and cleanup before integration.

**Goal:** Provide a coherent read-only SQLite history source primitive needed by Hermes/OpenCode, preserving committed WAL data without mutating native stores.

**Architecture:** Copy an operator-selected database and optional WAL to a generated private temporary directory, validating source root/path and file identities before/after copy. Open/query only the copy. Return snapshot revision and explicit disposal. This is a prerequisite, not delivered Hermes/OpenCode support or full export-job persistence.

**Tech Stack:** Node.js 22+ filesystem promises, crypto and node:sqlite; no dependency.

## Evidence and constraints

See docs/inventory/native-history-schemas.md. Preserve WAL-only commits. Never use
immutable=1 on live source or invoke native migrations. Never copy credentials,
arbitrary companion files, or SHM. Source reads must reject links and path escapes.
Only the selected history DB and its fixed -wal companion may be copied. Temporary
files/directories are private and generated; dispose only owned snapshot paths.

## API and files

Create src/archive/sqlite-snapshot.ts and test/sqlite-snapshot.test.ts.

`await snapshotDatabase(root, databaseName, options?)` returns
`{ path: string, revision: string, bytes: number, dispose(): Promise<void> }`.
Options include AbortSignal, bounded copy size/retries and a progress callback
with byte counts (not source text/credentials). Database name is a single safe
path component, never supplied by MCP callers. Revision binds selected source
identity and copied byte digests. Snapshot files use fixed local names.

## Steps

1. Write failing actual SQLite/WAL fixtures: keep writer open with uncheckpointed
   commits; copied snapshot must query those rows, and source file bytes/entries
   must remain unchanged. Never write a fake JSON object and call it SQLite proof.
2. Test traversal/link refusal, missing WAL, read/copy failure cleanup, changed
   source during copy, cancellation and size-limit failure. Use the real progress
   callback to trigger controlled concurrent source changes, not sleep races.
3. Implement asynchronous bounded-chunk copy with no-follow file descriptors;
   capture path/descriptor stat identities before and after, detect WAL creation,
   deletion or replacement, retry at most the configured count. Keep operation
   responsive to cancellation and clean failed-attempt temporary state.
4. Verify stable snapshots can be read after source writer appends more rows;
   distinct source changes yield distinct revisions. Disposal is idempotent and
   cannot remove unrelated files.
5. Run typecheck/full tests/build/diff check; independent review and RED/GREEN
   regressions for findings; PR/normal CI integration.

## Next architecture steps

Use the schema evidence to add a conversation/page source adapter abstraction
that can represent SQLite sessions and Kimi directory bundles, not only one JSONL
file per conversation. Preserve native ordering and raw records with view flags.
Add scalable archive storage and durable jobs that pin snapshots across pages;
then implement Hermes/OpenCode/Kimi readers and their native media handling.
Keep all remaining registrations and live/native verification visible in coverage.
