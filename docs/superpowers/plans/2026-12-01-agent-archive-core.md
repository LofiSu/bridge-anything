# Agent archive core implementation plan

> **For agentic workers:** Execute inline with executing-plans and test-driven-development. Obtain a fresh whole-branch review before integration.

**Goal:** Deliver a versioned, private, resumable archive engine as the first implementation batch of the approved universal export design.

**Architecture:** Source adapters supply normalized conversation pages. ArchiveStore binds all reads and writes to a project and configured source, persists immutable conversation snapshots, and publishes a manifest only after successful durable writes. CLI/MCP wiring and native readers are subsequent batches, not claimed by this batch.

**Tech Stack:** TypeScript, Node.js 22.18+, node:test, filesystem and crypto standard libraries.

## Global constraints

- Preserve the full goal, including all 96 registered agent targets; this batch alone cannot complete it.
- No live model dependency in tests. No credentials in archive records.
- No arbitrary user-selected paths in future MCP tools. Every operation must check current grants.
- Source paths, archive roots and account/profile selection belong to operator configuration.

## Task 1: Versioned archive store

**Files:** Create `src/archive/store.ts`; test `test/archive.test.ts`.

**Interface:** `new ArchiveStore(root, grants)`; `save(principal, project, source, conversation)` returns a normalized snapshot; `list(principal, project, source, limit, cursor)` returns bounded conversation metadata; `read(principal, project, source, id)` returns a snapshot; `search(principal, project, source, query, limit, cursor)` returns bounded matches. Conversation objects preserve IDs, title, messages, timestamps and raw records. Root directories are operator-created private directories; generated hashed path components never use source IDs as filenames.

- [ ] Write behavioral tests using real temporary directories for two projects, repeated/edited messages, pagination and offline search.
- [ ] Run `node --test test/archive.test.ts`; observe missing implementation failure.
- [ ] Implement authorization before filesystem access, stable message deduplication with last-write-wins updates, atomic snapshots and manifest, and source-bound opaque cursors.
- [ ] Test traversal-like IDs, symlinked roots/components, permissive existing roots and credential field exclusion. Reject unsafe paths and insecure roots.
- [ ] Run archive tests, typecheck, full test suite and build; inspect every output.
- [ ] Commit the engine and evidence. Obtain independent review before a PR is integrated.

## Task 2: Native source evidence and next batch

**Files:** Create `docs/EXPORT_COVERAGE.md` from `docs/inventory/magpie-agents.json`.

- [ ] List every built-in target with separate native export status; start unknown targets as pending investigation.
- [ ] Record the core's actual behavior and exclusions rather than marking targets supported.
- [ ] Verify each native source schema from upstream code or local application evidence before adding its adapter; group only proven common formats.
- [ ] Continue with native readers, attachments, resumable export jobs and CLI/MCP integration in following branches.

## Verification evidence

Record exact commands, totals, known failures and review results in PR descriptions. Do not mark the goal complete until the remaining native-reader and integration batches meet the approved design.
