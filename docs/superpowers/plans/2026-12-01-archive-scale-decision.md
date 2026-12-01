# Scalable archive implementation decision

Approved universal export design remains binding; main6c35406 has11/96 readers,
196 tests. Existing v1 remains unchanged and readable. This is a prerequisite,
not completion of Gemini or the full96-agent goal.

## Evidence

Pinned Gemini first-party fixture60f8082 has56434129 bytes, SHA256
78908b3159fd6662d25a0430da9b89d1b041ce5a123839680420b0df5b99af41,
1472 messages; largest serializedmessage1283204B, largest content233104B,
compact allmessages42583254B. The32MiB source cap demonstrably rejects it.
Serialized-record size is NOT normalized-content size; neither the1MiB normalized
cap nor64MiB store failure has been proven for this fixture solely by these metrics.
Synthetic acceptance must separately cover oversized content and source aggregates.
Raising constants or only small fixtures cannot satisfy bounded streaming.

## Interface comparison and choice

Three independent read-only proposals considered exact current interfaces:
/private/tmp/archive-scale-minimal-design.md (SQLite truth/three entry methods),
/private/tmp/archive-scale-log-design.md (canonical append log/derived index), and
/private/tmp/archive-scale-portable-design.md (immutable chunk-tree truth/index).
All preserve grants, source identity, complete snapshot membership, default delta,
raw versus normalized semantics, explicit old-archive conversion, and bounded queries.

SQLite primary storage has the smallest persistence correctness surface for
transactional order/membership joins and staging. Choose this, with chunk rows for
large content/raw and immutable committed revisions, not whole BLOBs or source JSON.
Portable views are streamed generation projections and never mixed-generation truth.
The log alternative provides independently inspectable canonical history but adds
framing/recovery/catalog and compaction protocols. The immutable tree improves
portable independent truth but adds inode/hash/tree/GC complexity. Neither benefit
is required by the approved portable output contract. We will retain the useful
streamed token/body ideas from both without implementing a second canonical store.

## Delivery sequence and acceptance

1. Shared bounded JSON token parser/serializer and structural filtering, exact
existing credential predicate, numeric lexemes and string chunks. No source/store
cap changes; no new platform support claim. Independent parser/security gate.
2. Private version2 SQLite chunk staging, publish transactions, disk-based order/
membership joins, complete/partial manifests and durable checkpoint receipts.
Bound memory by inputchunk/parserstack/indexcache/response, not full source or one
huge string. Explicit operator job/disk/time budgets. Safe DB/WAL/SHM/temp ownership,
no-follow checks, single writer/base-revision conflict, failure/cancel/recovery tests.
3. Versioned offline list/read/content-fragment/raw/search, exact cross-chunk
substring semantics, bounded serialized responses, revision/query/principal-bound
cursors, grant checks on every operation/batch, portable generation projections.
Explicit v1 conversion/activation preserving original bytes and membership; no
silent old-artifact repair. Compatibility small-source APIs remain honest v1 paths.
4. Actual configured CLI/MCP/versioned storage integration plus Gemini streamed
legacy nested JSON and JSONL replay/patch/remove/order/rewind with indexed staging.
Physical events remain distinct from active replay, malformed/truncated capture
incomplete, overlap raw provenance preserved, unknown parts and inline media handled
only at declared source interfaces. Do not invoke native migration/resume/config APIs.
5. Native first-party small source cases plus synthetic >54MiB aggregate/many-MiB
individual strings/raw records in offline CI, bounded-memory child-process evidence,
real pinned54MiB/1472-record acceptance, content/raw tail and query completeness,
cancel/resume and offline reopen, independent reviews/current-head CI/normal merges.
Only actual integration closes this prerequisite. Remaining85 sources/custom paths,
other media/manifests/jobs/old-artifact/native-live work stays tracked in full map.

Ruling: no new user design gate for routine implementation choices inside the
already-approved shared archive engine; user authorized autonomous implementation.
No source settings/history/auth/models read. Native worktree backend request still
unresolved but Git inventory only original checkout: serial isolated branches,
one implementation writer, controller docs only; no duplicate creation request.
