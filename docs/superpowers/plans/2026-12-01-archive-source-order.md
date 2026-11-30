# Preserve native order across complete export refreshes

Spec: ../specs/2026-12-01-agent-export-design.md (approved).
Prerequisite for OpenCode: actual V1-to-V2 migration inserts a synthetic message
between known IDs; current ArchiveStore delta Map leaves it at the end.
Evidence: /private/tmp/opencode-refresh-repro.ts and
/private/tmp/archive-order-contract-report.md. OpenCode commits71e9952/54fdc08
are preserved on codex/opencode-history-export. This branch starts at cc9ce84.

## Global constraints

- Keep default delta upsert behavior, stable-ID deduplication, existing limits,
  grant checks, private/atomic persistence and attachment reconciliation intact.
- Complete snapshots must preserve incoming order and must not silently delete
  previously archived messages missing from the new source snapshot.
- Distinguish current-source membership from retained archive history explicitly;
  never imply retained messages occurred after current messages in native time.
  Source membership means the adapter's physical projection, not UI ACTIVE view.
- No automatic union of obsolete attachments onto edited messages; preserve
  existing unchanged-record references and omitted-message history behavior.
- No live histories, models, network sources, credential stores or settings in
  tests. This is an ordering contract fix, not scalable storage/durable jobs.

## Task 1: Explicit ordered snapshot retention

Own src/archive/store.ts, src/archive/export.ts, src/archive/mcp.ts and focused
archive/service/CLI tests. Add optional fifth save argument
`{messageSemantics?: 'delta' | 'snapshot-retain'}` with delta default. Reject
invalid runtime modes. Delta retains existing order/upsert union behavior.

Snapshot-retain reconciles records/attachments by ID as before, then emits
incoming messages in their supplied order, followed by existing-only messages
in prior stored relative order. Derive optional stored `sourceMessageIds` from
incoming IDs, never trust a caller-supplied membership claim. Validate persisted
membership is unique and a subset of stored message IDs. Empty complete snapshots
retain all prior messages as historical. Applying delta invalidates membership
rather than making stale completeness claims. Old v1 archives without this
optional metadata remain readable; no destructive migration or version loss.

Archive list summaries report sourceMessageCount/retainedMessageCount when known.
Archive read preserves local sourceMessageIds; shared tool read returns counts
and per-message inLatestSource flags only (not an unbounded ID list). Search
matches carry the same optional membership flag. Legacy/delta archives omit
these additions instead of guessing membership. Include flags in response byte
accounting. Cursors still bind to the full persisted revision.

Portable JSONL adds inLatestSource only when membership exists. Markdown renders
latest-source and retained-history sections distinctly and labels retained order
as archive order, not native chronology. index.md/AGENTS.md explain membership and
counts. Conversation raw source data remains unchanged by order metadata.

Opt in existing complete local JSONL conversations and Hermes successful full
conversation pages in ExportService; leave remote/delta callers unchanged until
complete assembly is source-backed. OpenCode will opt in after its branch rebases.
No user-controlled snapshot/delta override is added to CLI/MCP inputs.

Observe RED then GREEN using actual temporary archives and service exports:
default delta/disjoint union; prefix/middle insertion; pure reorder; missing
messages with attachments retained and flagged; empty snapshot; unchanged/edited
attachment behavior; forged/invalid membership; subsequent delta invalidation;
restart; Markdown/JSONL ordering; stale cursor; offline read/search/counts and
authorization. A local Pi v3 fixture refresh can insert a middle event with stable
IDs to prove the product service chooses snapshot semantics. Preserve existing
Grok identical-text/failed-attachment retry tests. No timestamp-based sorting.

## Task 2: Review and integration

Independent spec/code/security review of membership validation, portable/tool
fidelity, authorization and backwards compatibility. Fix findings with regression
evidence; run typecheck/test/build/compiled CLI/diff checks. Create focused PR,
wait required CI/review gates, merge normally and verify merged main. Then rebase
OpenCode commits and add its native migration regression with snapshot mode.
Document 64 MiB/100k limits and remaining full-goal work; do not mark universal
export complete or claim lossless historical revisions/edited attachment lineage.
