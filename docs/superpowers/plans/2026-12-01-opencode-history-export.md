# OpenCode native history export

Spec: ../specs/2026-12-01-agent-export-design.md (approved). Execute after the
Hermes source-page contract is reviewed and integrated; use the resulting shared
adapter interface instead of another parallel export orchestration path.

## Global constraints

- Native first-party pin and exact blobs are recorded in
  docs/inventory/native-history-schemas.md. No live user history, settings,
  credentials or native migrations may be touched during implementation/testing.
- Source IDs select operator-configured roots. Database names, if configurable,
  are operator configuration only and must be single path components; callers
  cannot provide paths, SQL, processes or endpoint overrides. An explicitly
  selected databaseName is exclusive: if absent, report it unavailable; only
  automatic mode without databaseName may fall back to legacy JSON.
- Inspect fixed schema on private DB/WAL snapshots. Never open native SQLite
  stores or use immutable=1 as a shortcut for live WAL.
- Support current split V2, embedded V2, V1 SQLite and legacy JSON explicitly.
  Unknown schema must produce an error, never a successful empty archive.
- Current V2 physical columns are authoritative: messages ordered by seq;
  assistant content is split parts ordered by ordinal followed by inline content.
  Preserve both; neither choosing one nor deduplicating them reproduces native
  history. Preserve raw parts and native unknown/synthetic/ignored flags.
- V1 IDs come from columns even when JSON omits them; time_created/id ordering.
  V2 wins overlapping session IDs during migration. Supplement V1-only sessions
  until migration.v1-v2 phase is completed; then ignore V1. Do not combine stale
  legacy JSON after finding a recognized migrated database.
- SQLite identities must survive node:sqlite conversion exactly. Carry bounded
  BLOB bytes until strict UTF-8 validation, reject anomalous identities explicitly,
  preserve valid Unicode/BOM, and match foreign keys bytewise. Read selected TEXT
  fields without NUL truncation and preserve original BLOB/invalid-UTF8 bytes and
  storage types in raw before normalized projection. SQL byte preflight must
  precede payload materialization. These are regression lessons from Hermes.
- Times are epoch milliseconds. Part ordinals without IDs need explicit stable
  source/session/message-scoped derived identities, not timestamp identity.
- Authorized history tables only; never copy auth/config databases or arbitrary
  referenced files/URLs. Media references remain visible as pending extraction
  until content-addressed blob/blob_ref validation is implemented and tested.
- Preserve explicit size limits, errors and partial status; existing archive/job
  limits cannot be presented as full large-history completion.

## Task 1: Four-layout native reader and fixture acceptance

Use the shared source/page interface and CLI/MCP exportPage. Detect layout by
required table/column contracts. Implement all four formats from pinned serializers
and real-schema fixtures; preserve session metadata, message/part order, tools,
reasoning, raw events and source view provenance. Bind cursors to source revision
and account/root identity, check authorization before I/O and dispose snapshots on
all paths. Inventory legacy paths with existing link/depth/size guards.

Actual SQLite fixtures must cover WAL-only commits, two sessions, V1-to-V2 overlap
in progress/completed, split+inline content, column-only IDs, ordering independent
of timestamps, unknown part types, malformed data and schema refusal. Legacy JSON
fixtures must use the actual native directories/schema, including messages and
parts. Shared export repeat/dedup, stale cursor, cancellation, offline queries and
CLI config acceptance tests are required. Observe RED before implementation.

## Task 2: Independent review, coverage and integration

Run typecheck, complete offline tests, build and compiled CLI smoke check. Independent
spec/code/security reviews must assess source isolation, migration/view correctness
and fidelity against pinned schemas. Fix findings with regression evidence.
Record fixture/native/live/media boundaries per OpenCode registration, create PR,
verify CI and approvals, merge normally and verify merged main. Continue remaining
registrations and scalable archives/jobs; do not mark the universal goal complete.

## Discovered prerequisite

An actual native V1-to-V2 migration can insert a synthetic message between
existing IDs. The source reader returns correct native order, but ArchiveStore's
default delta upsert retains first-archived order. This is reproduced by
/private/tmp/opencode-refresh-repro.ts and independently verified in
/private/tmp/archive-order-contract-report.md. Complete ordered snapshots need
an explicit save contract, preserving previously archived missing messages as
separately marked retained history. A shared-store prerequisite PR will add that
contract and local-source integration before OpenCode acceptance/integration.
