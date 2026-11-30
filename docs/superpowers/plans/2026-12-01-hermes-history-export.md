# Hermes native history export

Approved scope: shared archive engine and explicit read-only native adapters.
This cohort delivers Hermes physical history, not all 96 agents or native media.

## Global constraints

- Authorize project/source before opening a source or creating a snapshot.
- Never open the native SQLite store; query only snapshotDatabase output.
- Hermes state.db contains multiple sessions. Preserve physical messages ordered
  by integer messages.id, including hidden, rewound and model-only flags. Do not
  label physical ALL rows a deduplicated DISPLAY view.
- Epoch seconds include fractions. Decode NUL-json content without losing raw
  fields; malformed encoded content remains text with an explicit warning.
- Preserve arbitrary roles, tool linkage, reasoning and replay fields. Select
  only session/message tables; never export the DB, policy receipts or auth stores.
- Parse model_config before sanitization; redact nested configuration credentials
  and opaque malformed values. Preserve safe token counters and lineage. Omit
  metadata endpoints/operational credential references. No live user data access.
- Bound sessions/messages/bytes explicitly; fail visibly rather than truncate.
  Existing bounded archive limitations remain unfinished full-goal requirements.
- CLI/MCP callers choose configured source IDs, never arbitrary paths or SQL.

## Task 1: Native adapter, integration and fixture acceptance

Add a database conversation-page adapter and actual Hermes implementation.
   Query fixed state.db snapshots, inspect required tables/columns, validate native
   identity and derive stable source/session/message IDs. Bind page cursors to
   source snapshot revision. Always dispose snapshots, including errors/cancellation.
   Preserve raw selected rows, parsed configuration and physical-view provenance.

Integrate Hermes into asynchronous exportPage and CLI source validation without
   sending SQLite through JSONL inventory. Share save/error/result behavior with
   current local readers. Leave sync run's existing local contract explicit.

Actual SQLite fixture tests: WAL-only history, multiple sessions, insertion
   order despite reversed times, arbitrary roles, compaction flags, encoded content,
   tools/reasoning, malformed config redaction, safe counters, repeat export dedup,
   stale cursor, authorization-before-I/O, source immutability, cancellation/limits.
   Observe failing tests before implementation, then full checks.

## Task 2: Independent review and integration

Independent spec/code/security review; fix findings with regression evidence.
   Update per-platform coverage with fixture-only boundaries, create PR, wait for
   required CI, integrate normally and verify merged main. Do not mark goal complete.

## Evidence

Pinned schema and writer sources: docs/inventory/native-history-schemas.md.
Hermes researcher additionally traced model_config: standard writers avoid keys,
but storage accepts arbitrary JSON and resumes preserve unknown existing fields.
Thus opaque model_config text is never safe to export as-is.
