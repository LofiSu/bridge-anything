# Published archive fragments and exact bounded search

Read-only architecture refinement against main `6d97a300c4c1e67aa592a4e36b6e6104a94e21c4`
(PR268), actual catalog/chunk/query code and the approved universal/scale design.
No repository source edits, native histories, settings, credentials or network.
The inherited deepseek AGENTS/MODULES/MASTER_PLAN were read, but this task targets
a separate bridge-anything repository; its module numbering/state is not changed.

## Evidence and minimal direction

The current architecture is sound for this extension: the catalog owns published
membership/revision and the chunk store owns bounded sealed body ranges. Keep that
direction. `catalog.ts:568-629` currently exposes metadata only; `chunk-store.ts:254-262`
already supplies UTF16 text and raw byte ranges. `catalog.ts:553-566` already signs
revision/query-bound cursors. No new database schema, index, canonical store or
public lifecycle method is necessary.

Two viable interfaces were considered:

1. Extend `ArchiveCatalog.query` with published fragments/search. It can prove
   membership before delegating blob reads and shares current scope/cursor policy.
2. Add a public reader service wrapping catalog+chunks. That would need a second
   membership/cursor contract or public/internal revision capability to avoid a
   check-then-read race, duplicating the same boundary.

Choose (1), with the actual implementation in a focused internal reader module.
Do not expose a public `{blobId,offset}` catalog query. Chunk UUIDs can refer to
unpublished/private staged-job output even when sealed; current source access is
not published membership.

## API additions (same three public methods)

Add these `Query` union branches and matching `Replies` entries:

```ts
type SearchQuery = PageRequest & {
  type:'search'; text:string; scanBudgetBytes?:number
};
type TextQuery = {
  type:'text'; conversation:string; message:string; cursor?:string;
  maxCodeUnits?:number; maxBytes?:number
};
type RawQuery = {
  type:'raw'; conversation:string; message?:string; cursor?:string;
  maxDataBytes?:number; maxBytes?:number
};
type SearchHit = {
  conversation:string; message:string; content:string;
  offsetCodeUnits:number; inLatestSource?:boolean
};
type SearchPage = {
  revision:number|null; items:readonly SearchHit[]; nextCursor:string|null;
  scannedBytes:number; scannedRecords:number
};
type TextFragment = {
  revision:number; content:string; offsetCodeUnits:number;
  totalCodeUnits:number; nextCursor:string|null
};
type RawFragment = {
  revision:number; encoding:'base64'; data:string; offsetBytes:number;
  totalBytes:number; nextCursor:string|null
};
```

Search returns the first match per message, in existing published conversation
lexical order then message `(grp,pos,id)` order. It searches message text only,
including retained messages; known latest membership is carried as in metadata
queries. No title/raw/attachment/fulltext ranking/regex/case folding is implied.
`content` is the published text blob UUID reference, not a text snippet. A later
snippet feature must retain its own explicit response budget; do not add one now.

Text selects a current published message. Raw selects the conversation's own raw
when message is absent, otherwise that published message's raw. Both initial reads
start at offset0; continuation uses the signed cursor. Arbitrary random seek can be
a later explicit request; it is not needed to deliver bounded fragments now.

Missing source/head/selectors: search empty page with revision null and null
cursor; fragment queries `record_not_found`. Missing raw on an existing record:
`raw_unavailable`. Add these bounded CatalogError codes. Wrong source/principal,
stale/tampered cursor and unsafe stored references retain current error semantics.
Validate all request fields/budgets even on empty source; cursor on no current head
is invalid_cursor. Never return private/staged metadata to explain a missing row.

## Exact limits and validation

- Existing native selector IDs: nonempty, no NUL, valid UTF8 roundtrip, <=4096 UTF16
  units. Preserve this existing contract, do not narrow it.
- Search needle: nonempty JS string, <=4096 UTF16 units. Unlike metadata strings it
  explicitly allows NUL and lone surrogates: UTF16 exact includes semantics cannot
  reuse the existing UTF8-roundtrip/no-NUL metadata `string()` validator. No Unicode
  normalization or regex. Validate length before allocating the matcher prefix table.
- Search `limit` default20/max100; response `maxBytes` default131072/max262144,
  positive integer. Whole serialized JSON response, including cursor, fits it.
- `scanBudgetBytes` default262144/max1048576/min2; positive safe integer. It counts
  newly processed UTF16LE bytes, exactly2 per consumed code unit. Odd budgets process
  floor(budget/2) units. This is a logical scan-work budget, not an assertion that
  physical SQLite I/O equals it: a bounded chunk/header validation can read more.
- Independently cap metadata traversal per query at64 selected message or conversation
  rows, including empty-conversation advances and numeric-anchor lookups. A named
  internal counter must bound actual native row results, not just returned hits.
  This prevents millions of empty/empty-body records bypassing the byte budget.
  It may return a zero-hit continuation page after consuming metadata work.
- Text `maxCodeUnits` default16384/max32768/min1, raw `maxDataBytes`
  default32768/max65536/min1. `maxBytes` is the response-envelope budget above,
  distinct from raw data bytes. Trim the bounded returned range to fit actual JSON
  bytes; never truncate metadata IDs/cursors or silently lose a code unit/byte.
- Empty text/raw can return empty content/data and null continuation. If even the
  empty envelope or one available next unit/byte cannot fit, budget_exceeded.
- Raw bytes are base64, not Uint8Array-as-JSON numeric arrays or decoded partial
  UTF8. Document that clients concatenate decoded byte ranges then stream-decode
  UTF8/JSON; text fragments may split surrogate pairs and concatenate exactly.

## Cursor representation and binding

Use existing HMAC source key/signature machinery with an operation/version-specific
binding digest. Bind principal/project/source/current revision, operation, selector
IDs or needle hash, all effective limits and scanBudgetBytes. Never include needle,
transcript text, caller paths or an overlap string in cursor payload/status/errors.
The token authenticates progress only; current authorization is checked separately.

Use fixed-size numeric tuples with a version and explicit phase. A search cursor
contains only conversation rowid, message rowid, processed UTF16 offset, matched
needle-prefix length and phase. All numeric values are nonnegative safe integers;
actual rowids are positive and every dereference binds the exact pinned revision.
Examples of phases: start, before-first-message-of-conversation, active-message,
after-message, after-conversation. Use at most5 phases; document exact valid tuples
in code and reject impossible combinations as invalid_cursor. Zero rowid is only a
sentinel in phases that permit it. Do not use a negative offset sentinel.

The numeric anchor is not traversal order: reread its bounded immutable row and
use its actual conversation ID or `(grp,pos,id)` key in the existing indexed next
lookup. Message dereference also proves it belongs to the anchored conversation.
No global `WHERE rev=? AND rowid>? LIMIT` scan or source-sized filter is needed.
Published revisions are immutable and there is no GC; a missing/wrong-revision
anchor rejects. This stays correct for retained reordering, nonmonotonic native
IDs, and row insertion order differing from archive order.

Text/raw cursor contains fixed numeric target rowid(s) and next range offset;
selector IDs remain only in request-binding digest. Conversation raw may use a
conversation rowid with message rowid0 in its distinct signed operation. No native
IDs are serialized into progress. This removes the combined escaped4096-ID overflow
class rather than merely raising the64KiB token cap. Prove worst encoded tuple with
MAX_SAFE integers plus source binding/revision and HMAC stays below65536 bytes.

## Streaming exact search

Use a small pure UTF16 KMP matcher, prefix table bounded by needle length4096.
A prefix-table entry and match progress are code-unit indices, not code points.
The matcher carries only matched-prefix length across chunks/pages. This is exact
JS `String.prototype.indexOf` first-match semantics, equivalent to overlap scanning
without placing sensitive overlap text in a cursor or rereading query.length-1 units
on every continuation. Prefix table is recomputed from the authenticated request
needle on each call; it is bounded, not persisted.

For each active message:

1. Resolve published immutable metadata and scoped sealed text ref; obtain validated
   total code units. Never trust supplied reference hashes/size or arbitrary blob ID.
2. Read at most min(16384, remainingLogicalScanBytes/2, remainingBodyUnits) through
   scoped `chunks.readText`. Check current catalog grants/head/path before and after
   the bounded read. Verify returned kind/ref identity/offset/length contracts.
3. Feed code units into matcher until the first hit, EOF or budget. On hit return
   first match offset `processedAfterMatch - needle.length`, then advance after the
   message without scanning the rest (one hit/message). A second match is irrelevant.
4. At nonmatching EOF reset prefix0 and advance through existing indexed order.
   At budget exhaustion persist exact offset+matched-prefix; no body rewind/skip.
5. Yield event loop between body chunks/bounded metadata steps. Check grants/head
   again after yielding so another process publishing or permission revocation can
   stop further reads. There is no producer or background scheduler involved.

A row budget or byte budget may yield `items:[]` with a nonnull advancing cursor.
Null cursor alone proves the pinned source is exhausted, not zero matches. Counters
are per response and bounded. Do not query/collect all candidate IDs or call SQL
LIKE/instr on whole bodies. Search never materializes a full huge string.

If a found hit cannot fit the response after earlier hits, return a cursor at the
saved scan state immediately before working on that message in this call. At most
this call's bounded scan work may repeat; never reset to the body beginning after
it was already paginated. If the first hit cannot fit by itself, explicitly fail
budget_exceeded. Never emit an empty nonadvancing page for response sizing. Stop at
limit without scanning an unreturnable next message. Exact EOF can use a bounded
metadata peek if row allowance remains; otherwise one final empty advancing page
is acceptable, never a false null-complete assertion.

## Snapshot, revocation and module seam

The current metadata query starts one read transaction at catalog.ts:581 and closes
it at method exit. Do not put the new body scan inside that long snapshot. Pin the
head/revision/key at start; use short synchronous transactions for bounded metadata
selections. End each before `await`/yield/chunk I/O. Published rows are immutable,
so no long reader transaction is needed. Before returning results, perform a new
head read outside the prior transaction; a same-connection head read inside an old
snapshot cannot detect a new publication. If head changed, fail stale_cursor and
do not return mixed generations. A publication after the final fresh check is a
normal linearization boundary, not something a grant/cursor can prevent forever.

Keep one bounded readonly catalog connection per query if safe. Revalidate the
captured location and current grants around every selected batch/chunk. Strict
unknown/corrupt/mutating DB/WAL failures retain existing safe errors. Do not weaken
format validation or cache approval across arbitrary inode/WAL mutation merely
for query speed. Do not acquire writer lease or perform checkpoint writes.

Suggested ownership/files:

- `catalog-types.ts`: union/reply/error additions only.
- `catalog.ts`: validate/dispatch new branches before existing metadata BEGIN;
  construct a narrowly typed INTERNAL read context, reuse source key/cursor signing,
  head/scope/location callbacks; no new public dependency injection option.
- `catalog-reader.ts`: published selector and indexed numeric-anchor traversal,
  bounded short snapshots, response sizing and text/raw/search orchestration.
- `catalog-matcher.ts`: pure bounded UTF16 KMP prefix/feed state only.
- If needed, `catalog-read-rows.ts`: focused existing typed row projection/decoder
  extraction shared by catalog and reader (no duplicate guard policy, no arbitrary
  SQL/profile registry). Existing stored-cell SQL guards remain mandatory.
- Focused tests and one bounded-resource child helper. No v1/CLI/adapters/schema
  edits; docs describe internal scope and actual limits.

Internal context may include readonly db/scope/chunks and trusted functions for
check+location, fresh-head assertion and signing/decoding. It must be built only by
ArchiveCatalog; no caller-injected SQL, key, root, revision or ref verifier. Avoid
extracting all job/lifecycle internals merely to share a small published decoder.

## Important dependency risk found in actual code

`chunk-store.ts:224` currently projects stored `blobs.bytes,count` directly, though
SQLite INTEGER affinity permits oversized TEXT/BLOB. `metadata()` rejects afterward
at line226. This is the same pre-transfer materialization class already repaired
in catalog-sql.ts; a read path should not rely on eventual JS rejection. This was
identified by code inspection, NOT a new exploit/reproduction or failure claim.

Include narrow prerequisite hardening in this PR or a preceding focused commit:
SQL CASE typeof/safe-integer gates for those numeric blob metadata fields and a
bounded invalid sentinel before StatementSync returns. Retain frozen chunk DDL/
header/identity and public return/error semantics. Actual forged4MiB TEXT and BLOB
regression must intercept StatementSync output and prove no oversized value crossed
into JS, then assert safe rejection. Check any remaining numeric direct chunk reads
for the same concrete risk; do not introduce a generic storage framework. Re-run
existing chunk/cold-WAL/private-format regression when touching this helper.

## Single-task implementation acceptance brief

Implement new published text/raw/search query branches and focused helper modules
above. Base main6d97a30, fresh codex branch; one code writer, controller docs/ledger
only. No source readers/v1/CLI/native histories/auth/model/network/new dependency.
Use actual ArchiveCatalog commands/stage/publish and real ArchiveChunkStore refs,
not fake opener or guessed membership. Before coding, capture actual RED for new
query operation and dependency materialization reproduction. Commit owned code/
tests with full report/RED/GREEN/log paths; independent task review then fresh safety
review and normal PR/current-head CI/merge/main verification. Whole goal remains open.

Required tests:

- Text/raw actual published selector, source0, empty record, exact concatenation,
  byte/codeunit offsets/tail, raw base64 splitUTF8/JSON escape, lone/split surrogates,
  response budgets down to exact envelope/one-unit failure; max args invalid;
  malformed or private staged refs never accessible through arbitrary blob ID.
- Conversation raw versus message raw, absent raw, nonexistent selectors; another
  authorized principal shares published read but cannot use private job output;
  wrong-source/scope/ref kind/sealed state and revoked grants fail.
- Search compare expected `indexOf` on bounded fixture matrix: start/end, overlaps,
  repeated prefixes, query longer than body, empty bodies, NUL, lone surrogates,
  surrogate pair split across both chunk and page boundary, needle4096, missing
  hit, onehit/message, delta/snapshot-retained source flags and existing order.
- scanBudgetBytes2 and odd values, below needle byte length, multiple zero-hit pages
  within one multi-MiB body followed by a cross-page hit; repeated requests must
  advance offset, never skip/rescan body from0. Actual readText instrumentation
  verifies <=budget newly processed units and bounded total selected metadata rows.
- Many empty conversations/messages bound row work and preserve exact final count;
  no false exhausted page. Max escaped4096 conversation+message IDs, compact signed
  cursor worst size and hit envelope limits. Tampered cursors, changed needle/limits/
  selector/operation/source/principal, changed published revision all reject.
- Grant revoke or head publication between actual chunk reads/yields; fresh head
  check outside old snapshot; no partial/mixed response. DB/WAL/unknownfile invariants
  and oversized stored-cell TEXT/BLOB projections continue to reject before transfer.
- Body read error/corrupt chunk fails visibly, never empty false-success search;
  all promises/connections close on errors/revocation/stale cursor.

Meaningful bounded-resource acceptance: generator-seal >=8Mi UTF16-unit text with
known cross-chunk/cross-query-boundary needles at early and near-tail offsets, raw
>=8MiB containing split multibyte/escape data; publish real message/conversation,
then text/raw fragment full count/hash/tail and search through many low-scan-budget
zero-hit pages to exact hit/exhaustion under a96MiB V8 heap child. Generate/check
expected digest/known offsets incrementally, do not concatenate giant bodies/results.
Report heap/RSS/read counts/logical scannedBytes and actual final tail/ref checks,
not an absolute proof. No need to rerun the12minute17kmetadata-copy scale because
this adds body-read/search semantics; existing full regression plus focused new
large-body acceptance covers changed paths. If implementation changes copy/storage
algorithms materially, reassess evidence rather than rely on this exemption.

Run focused new/query/chunk/parser/order tests while iterating; final typecheck,
build, full offline suite once after last change; compiled actual query/reopen smoke,
diffcheck, retained command outputs. Lint script absent, do not claim one passes.
No claim native coverage beyond11/96, CLI/MCP/Gemini activation, conversion/portable
views or full goal completion. Those remain explicit subsequent deliverables.

## Guard prerequisite scope and recommended task split

The stored chunk projection inventory is finite (`rg prepare/SELECT`):

- chunk-store.ts:112/115: sqlite_master name/sql/type/rootpage. Schema text is already
  substring-bounded and fixed leaf/root-approved; rootpage/type are generated SQLite
  schema metadata. Preserve exact format rejection; no generalized schema opener.
- :118: identity.version is directly projected; its approved root2 cell payload is
  already capped by the sparse validator, so it cannot be a multi-MiB transferred
  value through that path. Nonetheless gate integer type/safe range before return
  for consistent pretransfer numeric validation, without changing identity format.
- :224: blobs.bytes/count are the concrete unbounded dynamic-cell concern. Gate
  each before transfer (typeof integer + safe range; invalid bounded sentinel), and
  retain metadata's current exact kind/hash/count/byte consistency checks afterward.
- :246: chunk data uses substr(...,65537), hash substr(...,65). These are bounded
  returned values, but TEXT data can count characters rather than UTF8 bytes and
  have the wrong type. Prefer a CASE typeof(data)='blob' AND length(data)<=65536
  check before returning data, with a bounded invalid sentinel, retaining exact
  per-chunk expected length/hash verification. TEXT/BLOB hash and kind projections
  must be bounded/type-checked, never replaced with unbounded originals.
- PRAGMA outputs are generated scalars. Writes have no RETURNING projection.

Input offsets/lengths are checked safe integers and maxima at :237 before Buffer
allocation (:242) or chunk SQL; preserve that ordering. The SELECT uses equality
on validated UUID plus internal safe ordinal, returns one indexed row. WHERE/LIMIT
limits row count, NOT a selected cell's byte size—do not cite it as the fix. SQL
may still read/validate physical SQLite pages; the guarantee is bounded returned
cells/cache/ranges, not immunity to arbitrary huge-corrupt-file I/O. No full body
SQL aggregation/CAST-to-string is introduced.

Do not import `catalog-sql.ts` into chunks: that reverses the intended blob ->
catalog dependency direction and throws CatalogError in the lower layer. For this
small finite projection set, use narrowly explicit chunk SQL guards preserving
ChunkStoreError, or extract genuinely shared neutral projection-string builders
only if reuse is demonstrably simpler. A neutral helper cannot know catalog/job
policies and must not become a caller-controlled SQL registry.

Recommended delivery is TWO implementation tasks in one narrow PR:

1. Chunk projection hardening + published text/raw fragments and internal reader
   seam, with membership/current-head/response/auth tests. Independently review.
2. Exact streaming search on that seam, KMP/progress/cursor/row-budget tests and the
   new large-body acceptance, then task review and whole-branch safety review.

This keeps the primitive membership/range boundary independently reviewable before
adding search state. Task1 does not enable arbitrary blob reads or declare search
complete. Existing query signatures remain backward compatible in both tasks.
At Task2's start re-use Task1 public fragments/internal seam; do not redesign it.
Controller can generate each extracted brief from the binding sections above.
