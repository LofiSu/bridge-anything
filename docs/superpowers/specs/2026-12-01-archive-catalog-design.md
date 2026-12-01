# Concrete v2 catalog prerequisite

Binding catalog design; implementation and evidence are tracked in the catalog execution plan and task reports. Based on main c2b46a6 archive chunk contracts, ARCHIVE_CHUNKS.md and archive-scale/synthesis.md. Keep chunks.sqlite schema/version/profile unchanged. New catalog.sqlite lives beside it under the same validated project/source namespace. No CLI, conversion, projections, adapters or native reads in these PRs.

## Interface

Three catalog methods plus the existing independent ArchiveChunkStore methods. Job creation/resume is a command, not an open JS transaction. Scope is the actual validated ChunkScope shape and is copied/validated on every call: principal/project/source are bounded valid Unicode strings, no NUL. project/source define physical identity; principal defines current access and job ownership, never a third partition. Constructor accepts the current authorize callback and the existing chunk store, plus a trusted archive attachment verifier; none of those are caller commands.

```ts
import type { ChunkScope } from './chunk-store.ts';
type BlobId = string; // UUID-v4 validated; never accepted as proof by itself
type JobId = string; // bounded base64url({rev,nonce}); nonce UUID-v4
type Revision = number; // positive safe integer; allocated monotonically, never reused
type Cursor = string; // bounded opaque token, contains no transcript text
type Resume = string; // bounded opaque token, owner/scope/base/checkpoint-bound
type ExistingAttachment = {
  id: string; fileName: string; sha256: string; size: number;
}; // no path; verifier must find private immutable archive bytes by digest

type Begin = { type:'begin'; sourceFingerprint:string; adapterVersion:string; startPosition:string;
  manifest:{ history:boolean; raw:boolean; attachments:boolean } };
type Command = Begin
 | {type:'resume'; job:JobId; token:Resume; sourceFingerprint:string; adapterVersion:string}
 | {type:'cancel'; job:JobId}
 | {type:'resume-token'; job:JobId}
 | {type:'publish'; job:JobId; completeness:'complete'|'partial';
    sourceFingerprint:string; inventoryComplete:boolean};
type RecordInput =
 | {type:'conversation'; id:string; title:string; raw?:BlobId}
 | {type:'message'; conversation:string; id:string; role:string;
    timestamp:string|null; content:BlobId; raw?:BlobId;
    attachments?:readonly ExistingAttachment[]}
 | {type:'conversation-end'; id:string; semantics?:'delta'|'snapshot-retain'}
 | {type:'failure'; code:string; record:string}
 | {type:'missing'; capability:'history'|'raw'|'attachments'; code:string}
 | {type:'checkpoint'; position:string; sourceFingerprint:string; inventoryComplete:boolean};
type Status = {
 job:JobId; base:Revision|null; revision:Revision|null;
 state:'preparing'|'staging'|'paused'|'recovering'|'cancelling'|'cancelled'|'conflict'|'published'|'failed';
 checkpoint:number; leaseActive:boolean;
 counts:{conversations:number; messages:number; failures:number; missing:number};
 completeness:'unknown'|'complete'|'partial';
};
type Receipt = Status & { resume:Resume|null };
type ResumeResult = { status:Receipt; checkpoint:{ epoch:number; position:string; sourceFingerprint:string; adapterVersion:string } | null };
// checkpoint is owner-only adapter state, returned only by command(resume).
type PageRequest = {cursor?:Cursor; limit?:number; maxBytes?:number};
type Query = ({type:'list'} & PageRequest)
 | ({type:'records'; conversation:string} & PageRequest)
 | ({type:'facts'; job:JobId; kind:'failure'|'missing'} & PageRequest)
 | {type:'status'; job:JobId};
type Conversation = {id:string; title:string; raw?:BlobId; messageCount:number;
 sourceMessageCount?:number; retainedMessageCount?:number};
type Message = {id:string; role:string; timestamp:string|null;
 content:BlobId; raw?:BlobId; attachments:readonly ExistingAttachment[];
 inLatestSource?:boolean};
type Page<T> = {revision:Revision|null; items:readonly T[]; nextCursor:Cursor|null};
type Replies = {list:Page<Conversation>; records:Page<Message>;
 facts:Page<{code:string;record?:string;capability?:string}>; status:Status};
interface ArchiveCatalog {
 command<C extends Command>(scope:ChunkScope, input:C, options?:{signal?:AbortSignal}):Promise<C['type'] extends 'resume' ? ResumeResult : Receipt>;
 stage(scope:ChunkScope, job:JobId, records:AsyncIterable<RecordInput>,
   options?:{signal?:AbortSignal}):Promise<Receipt>;
 query<Q extends Query>(scope:ChunkScope,input:Q):Promise<Replies[Q['type']]>;
}
```

Every metadata record including its serialized attachments stays below 65536 UTF8 bytes; retain v1 conversation/message IDs up to4096 Unicode code units with valid UTF8 round-trip (no NUL), rather than narrowing to256; limit other metadata fields explicitly, bounded role/title/timestamp/checkpoint strings and bounded attachment count. Reject unsafe counters before incrementing beyond Number.MAX_SAFE_INTEGER. SQL integer values must be checked before conversion from bigint. Identity permits existing 4096-code-unit scope IDs exactly as chunk store; conversation/message IDs retain the same 4096-code-unit bound. Fingerprints are bounded opaque hashes/verified adapter identity, not caller-controlled filesystem paths. APIs neither trust a full supplied ChunkRef nor content byte counts/hashes: stat(scope, UUID) verifies sealed kind and returns authoritative digests. Raw refs require raw-json; content requires text. No content materialization. Publication rechecks existence/sealed identity in bounded reference batches; no deletion/GC is introduced.

A query for exact substring text is deliberately reserved for the next PR, not a supported union branch yet: add `{type:'search';text:string;scanBudgetBytes?:number}` with PageRequest returning message refs and match code-unit offsets, including zero-hit continuation pages. This extends query without changing other lifecycle methods or whole-message loads. Search scans chunkStore.readText preserving UTF16 JS includes semantics, query.length-1 overlap and one hit per message.

## Fixed concrete SQL schema

DDL below defines six tables, three automatic indexes and one explicit index: ten sqlite_schema cells. Initial profile expected identity root2, head3, jobs4, conversations5/autoindex6, messages7/autoindex8, facts9/autoindex10, message_order11; those root numbers are a hypothesis until proved with the exact Node22 SQLite build, not permission to accept another layout. Avoid extra implicit UNIQUE/CHECK constraints that unexpectedly create schema/index cells. All runtime values validated against explicit typed row decoders as well as SQL constraints. Metadata strings/JSON never evaluated as SQL.

```sql
CREATE TABLE identity(version INTEGER NOT NULL,scope TEXT NOT NULL);
CREATE TABLE head(id INTEGER PRIMARY KEY,revision INTEGER,next_revision INTEGER NOT NULL);
CREATE TABLE jobs(rev INTEGER PRIMARY KEY,nonce TEXT NOT NULL,owner TEXT NOT NULL,base INTEGER,state TEXT NOT NULL,fingerprint TEXT NOT NULL,adapter TEXT NOT NULL,checkpoint INTEGER NOT NULL,position TEXT NOT NULL,manifest TEXT NOT NULL,counts TEXT NOT NULL,complete TEXT NOT NULL,resume_hash TEXT NOT NULL,checkpoint_counts TEXT NOT NULL,recovery TEXT NOT NULL,control INTEGER NOT NULL,lease TEXT NOT NULL);
CREATE TABLE conversations(rev INTEGER NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,raw TEXT,state TEXT NOT NULL,semantics TEXT,known INTEGER NOT NULL,count INTEGER NOT NULL,source_count INTEGER,seen_count INTEGER NOT NULL,next_pos INTEGER NOT NULL,epoch INTEGER NOT NULL,PRIMARY KEY(rev,id));
CREATE TABLE messages(rev INTEGER NOT NULL,conv TEXT NOT NULL,id TEXT NOT NULL,role TEXT NOT NULL,stamp TEXT,content TEXT NOT NULL,raw TEXT,attachments TEXT NOT NULL,logical TEXT NOT NULL,grp INTEGER NOT NULL,pos INTEGER NOT NULL,seen INTEGER,latest INTEGER,epoch INTEGER NOT NULL,PRIMARY KEY(rev,conv,id));
CREATE TABLE facts(rev INTEGER NOT NULL,kind TEXT NOT NULL,seq INTEGER NOT NULL,data TEXT NOT NULL,epoch INTEGER NOT NULL,PRIMARY KEY(rev,kind,seq));
CREATE INDEX message_order ON messages(rev,conv,grp,pos,id);
```

Identity is immutable version2 plus exact JSON(project,source); initialize identity before any data, bounded by existing scope validation. head has only row1, next_revision allocates a never-reused safe integer. jobs.rev doubles as prospective revision; nonce is caller JobId. Look up commands by `(rev from validated authenticated token, nonce)` or a bounded index-free scan is unacceptable: JobId must encode rev plus random nonce rather than the simplified UUID comment above. **Concrete correction:** JobId is an opaque bounded `base64url({rev,nonce})`, nonce UUID-v4; decode/validate both, indexed jobs.rev lookup and constant nonce comparison. No public user-supplied unchecked revision selection. This avoids a fifth index solely for job lookup.

counts/manifest JSON are fixed bounded shapes and never contain lists. facts rows hold paged failures/missing entries; arbitrary error objects or source paths/credentials are prohibited. Counts must be transactionally maintained/checked from typed rows, never supplied by producer. Head publication returns counts derived from final catalog state, not source claims. No per-record SQL schema/version changes.

## Header approval must be proved before implementation acceptance

Reuse only bounded sparse-copy/WAL validation mechanics, with two trusted compile-time profiles: existing chunks exact five cells and new catalog exact ten cells. Keep catalog DDL small enough to fit one leaf schema page and each SQL payload under a fixed per-cell bound; identity leaf has exactly one bounded cell at root2, identity overflow stays within first32 pages. No arbitrary caller profile or extensible registry. If exact DDL does not fit, shorten column names/DDL or reduce schema, then remeasure; do not relax to generic arbitrary schema traversal. Catalog SQL rows are validated from a sparse private probe before opening the real SQLite DB, so unknown DB/WAL cannot create SHM or be mutated first.

PR acceptance must actually create this DDL with maximum escaped scope strings, confirm sqlite_schema root/cell count, identity overflow pages <=32, user_version2, page_size4096/reserve0/no autovacuum. Verify same profile after many revisions and growth. Commit exact approved SQL text/root map; variation fails closed. Test malformed interior schema, oversized payload claims, relocated roots, unknown tables/indexes, committed cold WAL, bad checksum/partial frames, and original unknown sidecars/bytes/entries unchanged. Existing chunk tests must prove its frozen profile remains unchanged. The required layout proof is implemented in test/archive-catalog.test.ts: maximum escaped identity initializes23pages with10schema cells/root2identity, retaining fixed roots after growth. Review and integration evidence remain separate gates.

## Disk-based revision and merge algorithm

Choose full immutable **metadata** snapshots per revision initially. Blob bytes remain referenced, never copied. This deliberately spends O(total catalog metadata) disk and copy I/O per publication to avoid chain resolution, version-range correctness traps and unbounded JS merge state. No long-running transaction spans parser work. SQL transaction/batch limits apply to each bounded row and <=64 rows per batch, including base copy.

begin allocates a jobs.rev, base=head.revision and owner; state preparing. Copy base conversations/messages using indexed keyset pages, keeping all prior message order by `(grp,pos,id)` and rewriting each conversation's old order into grp0/pos sequential. Persist internal preparation progress in the compact recovery tuple; job.position remains the original adapter producer position. Readers remain on old head. Base is immutable while copying. Copy counts and resume cursor commit together; no JS collection grows with archive size. Preparing can be cancelled/resumed just like staging. Explicit source/project identity and current grants checked on each batch, including internal copy.

After copy, state staging. Conversation frame changes only its staged row (state=open); raw omitted preserves previous conversation raw exactly as v1, explicit null is not offered. Message frame verifies sealed refs and attachments before row transaction. messages.seen is null for copied old rows, source arrival ordinal for new/updated records; a second nonnull seen for same ID is duplicate-source-ID failure, caught by indexed lookup. Delta defaults when omitted. New message pos uses per-conversation monotonically allocated next-position, updated in the same transaction; existing pos survives replacement.

The DDL's conversation row must persist that ordinal/next-position bookkeeping: **add columns `seen_count INTEGER NOT NULL,next_pos INTEGER NOT NULL` to conversations before freezing profile**. seen_count increments on accepted unique source messages; next_pos tracks appended old-order positions. These are two columns, no new schema cells. New jobs cannot accept concurrent stage calls: hold a source-local catalog writer lease for stage command duration, release normally; unknown stale lock is not stolen. A source-level writer lease is simpler than optimistic per-job interleaving and still allows chunk writes under the distinct existing chunk lock. Do not hold catalog transaction/lock while invoking arbitrary producer callbacks beyond the documented producer lease.

Same-record attachment inheritance compares role, timestamp, text sha256/codeUnits and raw tokenSha256 (absent distinct from present); `logical` is a versioned bounded fingerprint of these values. Raw byte hash is not semantic identity because serializer chunk boundaries can differ. Explicit attachments=[] replaces prior; omitted inherits only when logical unchanged; otherwise empty. Existing attachment verifier checks source-scoped immutable file metadata/digest with no path caller input and no fetching/network. Constructor verifier cannot be an untrusted function obtained from MCP.

conversation-end records exact incoming membership. Delta sets known0/source_count NULL; all messages grp0 sorted by preserved pos, matching existing insertion order. Snapshot sets known1/source_count=seen_count, updates all rows in indexed bounded batches: accepted rows grp0,pos=seen and absent retained rows grp1,pos=old pos. Retained rows keep prior archive order, not invented chronology. Partial normalization can pause between batches, with staged row state=finalizing and durable cursor; no partial row becomes visible. End changes conversation state=complete only after all batches and counters finish. Empty snapshot is valid and retains everything as grp1. A new source traversal may not open a conversation twice in one job; conversation state records detection on disk.

The catalog cannot trust adapter source EOF from record iteration alone. Successful stage EOF durably pauses/stages but does not publish. Explicit publish requests source-end, verifies no open/finalizing conversations, current source fingerprint matches begin, all requested capability/missing/failure accounting and current grants, and each reference batch is valid. `complete` requires failures=0, missing=0 and an adapter-confirmed completed inventory; a source fingerprint equality is not proof of inventory completeness. Include a bounded `inventoryComplete:boolean` in publish command. The module cannot independently discover omitted native sources: it records this trusted adapter assertion while enforcing structural completeness. `partial` is explicit policy, never inferred success; incomplete conversations must be restored from base by bounded row copy or publication rejected. Initially reject partial with any open conversation; callers discard/restart that job rather than accidental membership loss. Completed conversations plus explicit failures can publish partial, retaining untouched copied conversations. Never infer source-wide conversation deletion.

## Publication, counters and recovery

After all preparatory validation, source-local writer lock plus BEGIN IMMEDIATE: confirm job owner/state, head==base, immutable identity/source key unchanged, recomputed fixed counters ready, and final authorize/signal; update head.revision and mark job published/completeness in the **same catalog transaction**. namespace fsync required before this commit; no fallible post-success namespace work. Catalog DB WAL/FULL durability mirrors chunk module. No ATTACH or claim of atomic multiDB commit: every blob seals before catalog reference acceptance; catalog failure leaves only safe unreachable blobs. No GC in either PR. Storage I/O uncertain COMMIT outcome requires status query, never unconditional retry as if rollback proven.

Sourcebase mismatch marks conflict without changing head. Do not silently rebase or duplicate merge against a new source head; begin another job, with explicit staged work reuse only later. A reference UUID is neither grant nor lease. Cancel/status/resume require current authorization AND ownerprincipal==job.owner; another principal sharing source can read published history but cannot inspect/mutate another owner's private job facts/checkpoints. Owner-bound job IDs are not durable access grants. No owner override endpoint now.

AbortSignal causes pause/cancelled receipt after last committed checkpoint; do not mark a finished job cancelled. Explicit cancellation and failed runs remain resumable through the binding correction below. Cancel is durable state change, idempotent for unfinished jobs, and does not delete blobs/stage rows. Published job cancel refuses; unknown IDs do not leak another owner's job. An interrupted lock requires existing explicit operator recovery, not automatic stale lock theft; receipt resumability does not promise such lock recovery has been implemented. Kill-safe row checkpoints plus a manually verified stale-lock clear are sufficient initial operational semantics, documented honestly.

Resume token binds owner, project/source identity, base revision, job nonce, checkpoint number, adapter version, fingerprint and durable producer position. Generate HMAC key privately per catalog installation or persist random token hash in job metadata; avoid adding an unbounded token table. Concrete minimal choice: add bounded `resume_hash TEXT NOT NULL` to jobs, rotate random token each checkpoint, compare hash; owner/source/job binding additionally validated from the job. Store token itself nowhere except returned receipt; missed receipt after crash is recoverable via owner status returning a fresh rotated token atomically. Status therefore mutates token state if a fresh token is requested: **keep query(status) read-only and add `{type:'resume-token';job}` command instead**. Resume invokes a bounded adapter checkpoint contract; replay from preceding durable record if parser state cannot be resumed. Catalog never stores unfiltered raw source snapshots.

Declarations above incorporate JobId revision+nonce, publish inventoryComplete and resume-token. No additional methods are needed.

## Query/cursor protocol

Only head revision is queryable initially. A page pins head revision and immutable row key positions. Every subsequent query reauthorizes principal/project/source, validates cursor owner/scope/operation/conversation/limit-policy binding, and rejects if head changed. Cursor payload contains bounded keys and revision with HMAC authentication using a private operator-owned key or a module constructor-injected trusted key, never transcript fields. This avoids a cursor table and allows exact keyset reads; principal binding is required despite shared physical data. Empty archive revision=null, empty pages, null continuation.

list uses conversations PRIMARY KEY(rev,id), records uses message_order(rev,conv,grp,pos,id), facts uses PRIMARY KEY(rev,kind,seq). Fetch <=limit+1 rows and bounded serialized maxBytes (default smaller than64KiB tool-independent envelope); no .all() over unknown cardinality. Each stored metadata row <64KiB and decoder refuses forged oversized values with SQL bounded substr/length checks before returning bodies. If configured maxBytes cannot hold one bounded metadata row, return explicit budget_exceeded instead of infinite zero-row continuation. No content previews/chunk text embedded in catalog metadata. Consumers use existing chunk methods to read content/raw; scope checked again there. Counts/source membership are emitted only for complete published rows.

## Two independently testable PRs

1. **Catalog format, owner jobs, bounded refs and base copy.** Fixed profile proof first; minimally reuse sparse header mechanics with two internal profiles, retain existing chunk profile tests. Add six-table catalog, runtime metadata validation, sealed scope/kind reference tests, trusted attachments, owner job state/status/checkpoints/resume-token/cancel, indexed batched base copy and list/records of explicitly test-seeded published data through the real publication seam (do not create a test-only permissive public opener). Test grants between pulls, owner isolation while principals share published source, wrong source UUID, unsealed ref, unchanged source identity, unsafe paths/unknown WAL and crash checkpoints. If publication is needed for meaningful external tests, include simple new-conversation atomic publish here; no delta/snapshot claim yet and reject nonempty base modifications.
2. **Disk merge, atomic full publication and integration evidence.** Implement delta/snapshot-retain over existing revisions, logical attachment inheritance, complete/partial/failure accounting, sourcebase conflict, revision-bound keyset cursors. Tests: source order vs retained order, delta clears membership, empty snapshot, duplicate-ID failure, large deterministic multi-conversation metadata (>aggregate legacy cap without giant JS arrays), small fixed RSS envelopes, 8MiB individual content/raw refs unchanged, surrogate/chunk-independent raw identity attachments, missing/failure pages, stale cursors, cancellation during finalization and kill before/after head commit. Reopen cold WAL and prove head/counters/job state agree; incomplete conversation cannot publish; sourcebase CAS loser cannot change head. Required offline typecheck/lint/test and independent review before catalog prerequisite marked complete.

Neither PR claims scalable native exports, search completion, 96-agent acceptance, v1 migration or public activation. Biggest deliberate tradeoff is full metadata revision copying; optimize with structural sharing only after measured need, with a separately reviewed persistence design. The bounded format proof is a hard acceptance gate, not an inferred property of six tables.

Earlier preliminary layout experiment, before added recovery/epoch columns (not final Node22 approval): Python SQLite 3.51.0 created the exact DDL above in memory, inserted maximum 4096-code-unit scope identifiers containing escaped controls, and reported 10 schema cells, 23 total initialized pages; roots [('table', 'identity', 2), ('table', 'head', 3), ('table', 'jobs', 4), ('table', 'conversations', 5), ('index', 'sqlite_autoindex_conversations_1', 6), ('table', 'messages', 7), ('index', 'sqlite_autoindex_messages_1', 8), ('table', 'facts', 9), ('index', 'sqlite_autoindex_facts_1', 10), ('index', 'message_order', 11)]. This supports the32-page target but does not replace Node22 file/WAL/leaf-cell/overflow profile tests. No archive or repository database was opened or written.

## Normative refinement: acknowledged epochs and actual adapter resume

This section supersedes any earlier loose checkpoint/pause wording. Schema above now includes jobs.checkpoint_counts/recovery, conversations.epoch, messages.epoch and facts.epoch: still six tables and ten schema cells. Keep the Node22 exact DDL/schema-leaf/32-page proof a hard gate; the earlier measured SQL is superseded.

**Identifier compatibility.** Conversation/message IDs retain v1's nonempty <=4096 code-unit contract and require UTF8 round-trip validity; no implicit256 cap. Serialized metadata row remains strictly <65536 bytes; large attachment arrays or their combination with maximum IDs can explicitly fail budget_exceeded. This is a visible row budget, not silent ID truncation. Query/resume opaque cursor envelopes must accommodate worst-case escaped4096-code-unit keys (e.g. trusted64KiB envelope ceiling), or use key hashes plus SQL row positions; a legacy2048-byte cursor ceiling is not valid here. Since raw cursor exposure is internal until CLI work, choose <=65536 bytes with exact serialized bound checks. Tests cover4096 IDs, controls, multibyte sequences and keyset continuation.

**Meaning of checkpoint.** jobs.checkpoint is the last acknowledged epoch, initially0. jobs.position is the durable producer position associated with that epoch (bounded string), and checkpoint_counts is the fixed counter snapshot at that epoch. Initial checkpoint0 represents producer start, not end of base copy; preparing has its own recovery cursor. An adapter knows its start position at begin: add `startPosition:string` to Begin, initially persisted as position. Resume result returns `{status, checkpoint:{epoch,position,sourceFingerprint,adapterVersion}}` only after completed preparation and recovery. `checkpoint:null` means not ready to feed a producer, never an empty valid producer position. Public status exposes epoch/counters/state but no producer position, fingerprint or adapterVersion. Command(resume) verifies all those against current supplied fingerprint/version and owner, and is the only method returning internal producer cursor. `resume-token` returns an owner token with an owner Receipt, no source cursor.

Every mutation after acknowledged epoch E is tagged E+1. Since a conversation cannot be opened twice in a job, a conversation touched in E+1 has no previously acknowledged modifications in that same job. That invariant makes restoration from immutable base exact. Reject reopening any previously acknowledged conversation; do not reuse its row as an unacknowledged update. Facts in E+1 carry that epoch; copied baseline rows have epoch0. Every new/updated message has E+1, while the conversation marker E+1 remains the authoritative touched-conversation recovery marker, including empty snapshots.

`checkpoint(position,fingerprint)` is accepted only with no conversation open or finalizing, after all preceding catalog changes are durable and state staging. Validate supplied fingerprint==job fingerprint, owner/current grants/base still valid, and position bounded. In one short transaction increment acknowledged epoch to E+1, store position, capture fixed counts into checkpoint_counts, and rotate the resume token hash. That transaction acknowledges all E+1 conversation/fact work. A stage call may process many completed conversations before a checkpoint; all are replayed on resume if not acknowledged. Adapters should checkpoint after each complete conversation or small group. Completion/end of iterable alone does not acknowledge, publish, or imply source EOF.

**Crash-safe resume sequence.** Validate owner/current authorization/source identity/fingerprint/adapter version and authenticated latest token; check head==job.base before recovery. Under the source catalog writer lease, transactionally set state=recovering and store recovery `{phase:'scan',afterConversation:null,afterFact:null}`. Keep checkpoint, position and checkpoint_counts unchanged. If recovery already exists, continue it; do not initialize or reset its cursor. Each of the following batches checks authorization/base and commits its row changes together with its cursor:

1. Keyset scan conversations in job revision by ID for epoch>E, with a persisted scan key, using bounded SELECT rows and filtering on disk. No extra epoch index/table or archive-sized JS set. Choose the next affected conversation and persist phase delete-messages and its ID.
2. Delete that staged conversation's messages in <=64-key batches, including unchanged copied rows, persisting last deleted primary-key ID. Reissuing a deletion after kill is harmless; updating cursor and deletes is atomic.
3. If base contains that conversation, restore its complete metadata and every message from base in message_order keyset batches, with grp0 sequential pos exactly as initial preparation. Store bounded numeric anchors/counts in the compact recovery tuple each batch, rereading the immutable base-order key through its validated anchor. Use UPSERT UPDATE preserving original rowid, never REPLACE for an anchor row; cursor/count advance with it. Restore conversation known/source_count/raw/title and next_pos/seen_count/state copied baseline values, epoch0, messages.seen=NULL. Membership is derived from the copied published known/groups, not from defaulting all restored rows to latest: base initial-copy contract must preserve latest flags using a separate per-message `latest INTEGER` column.
4. **Schema clarification incorporated below:** add messages.latest INTEGER (0/1/NULL). Published membership uses latest; stage ordering uses grp/pos. Initial base copy flattens order to grp0/pos but copies latest and conversation known/source_count unchanged. Delta finalization sets latest=NULL; snapshot finalization sets latest=(seen IS NOT NULL). Restoring from base copies latest exactly. This avoids erasing known source membership while normalizing order.
5. If no base conversation exists, delete the staged conversation after its messages are gone. Advance scan cursor past the restored/deleted conversation only in the same transaction as phase completion. Re-kill at any phase is resumable; no partial restoration is eligible for staging/publication.
6. Delete facts with epoch>E in bounded primary-key batches with durable phase/cursor. Their sequence allocator resumes at saved acknowledged per-kind counters in checkpoint_counts; no silent duplicate fact/skip.
7. Set counts=checkpoint_counts, clear recovery, rotate resume token, state=staging in one transaction, then return ResumeResult with the acknowledged producer cursor. Adapter starts strictly after that position and supplies frames again. The repeated unacknowledged messages now have seen=NULL or no rows; they cannot trip the duplicate-source-ID rule. True duplicate IDs within one replayed source segment still fail.

There is no all-or-nothing transaction over the entire restore; recovery status makes incomplete restore invisible, and head stays unchanged. A crashed adapter does not need to know which records committed after its checkpoint. Acknowledge boundary and row-tagging rules provide the missing replay contract. Chunk blobs sealed in abandoned epochs remain harmless orphans; no GC now.

**Publish requires acknowledged finality.** Publish rejects any unacknowledged E+1 rows/facts, open/finalizing/recovering/preparing state, or missing explicit inventoryComplete. Adapter must checkpoint the final completed boundary first, including an otherwise empty source. Complete/partial counters must reflect that checkpoint. A normal stage EOF returns paused, without source-end or publication; no automatic checkpoint. `stage` can continue an orderly paused job using its owner token via resume; resume performs rollback of any unacknowledged work just as crash recovery does. This intentionally may reparse complete-but-unacknowledged conversations, trading bounded replay cost for exactness.

**Abort, failure, cancellation, conflict and tokens.** AbortSignal rolls back only the currently open short SQL transaction, leaves committed unacknowledged epochs, records paused if possible, and returns/throws bounded cancelled operation outcome with owner-readable durable paused status. It does not make the job terminal-cancelled. Explicit command(cancel) retains stage and checkpoints, invalidates old tokens and permits owner retry through recovery as specified in the binding correction below. Validation/duplicate failure records resumable failed with bounded code; storage/kill may leave prior state and status must be queried after uncertain commit. Sourcebase mismatch marks terminal conflict, never rollback/rebase into the new head. Published is terminal and cancel refuses. Auth revocation cannot authorize any best-effort state write: stop and preserve last durable state if authorization fails. Regrant can later resume if source/base/owner still match. A source-level stale lease remains an explicit operator recovery condition, not automatically stolen by resume.

Token hash rotates atomically at acknowledged checkpoints and successful recovery completion; stage returns the latest token only in owner receipts. A checkpoint commit whose response is lost invalidates the prior token, so owner command(resume-token) authenticates with current grants+owner identity and rotates/reissues without requiring the lost token. It cannot return producer position. command(resume) may accept the new token, then return the exact durable cursor; current fingerprint/version/base checks still mandatory. Status is read-only, cannot rotate, and never exposes resume secrets to another principal. In a crash during recovery, a resumed call with old already-consumed token must first obtain a fresh token through the same owner flow. Head/base checks happen before each recovery batch and again at publish; ownership comes from the immutable job owner row, never caller assertion.

**Additional required tests.** Crash after message commit before checkpoint, after conversation-end before checkpoint, after fact insert before checkpoint, and immediately before/after checkpoint commit. Resume must return old or new producer cursor consistently with durable ack, produce exactly one logical record after replay, preserve true duplicate detection and preserve all earlier acknowledged conversations. Kill in every restore phase and after last batch before final state flip; repeat resume yields identical content refs/order/membership/counters/facts. Exercise base conversation with known source/retained membership to catch flattening bugs; unack new conversation, unack empty snapshot and delta metadata replacement; max4096 IDs and64KiB row/cursor limits; token response loss/reissue, revocation mid-restore, base conflict mid-restore, abort vs durable explicit cancel and retry, stage EOF without publish, no checkpoint with open/finalizing conversation, and publish refusal with unacknowledged epoch. All tests use synthetic sealed blobs, no native/user histories.

Type clarification: query(status) returns Status without a resume token; command and stage return Receipt (Status plus newly issued token when applicable). ResumeResult wraps an owner Receipt and the internal producer checkpoint. Persisted token hashes cannot reconstruct old tokens, so read-only status never pretends to return one.

Updated exact-DDL preliminary Python SQLite 3.51.0 experiment after all recovery/latest columns: 10 schema cells, 23 initialized pages with maximum escaped identity; roots unchanged2–11. Node22 file/WAL/schema-leaf proof remains a hard gate.


## Binding correction: cancelled/failed runs remain resumable

The approved universal export design requires cancelled and failed runs to remain resumable. This section supersedes every earlier statement calling those states terminal or refusing resume. Exact persisted job states are preparing, staging, paused, recovering, cancelling, cancelled, failed, conflict, published. Only published/conflict prohibit retry within the same job. Cancelled/failed preserve the acknowledged checkpoint, producer position, checkpoint counters and all required restoration metadata; retry uses the same epoch rollback/recovery protocol. Deterministically invalid input can fail again after replay. Changed adapterVersion/sourceFingerprint or source base requires a new job, never a silent rebase. Owner/current grants/source identity/sealed refs remain required.

Add jobs.control INTEGER NOT NULL (monotonic safe-integer control generation, initially0) and jobs.lease TEXT NOT NULL (bounded random active lease nonce, empty when acknowledged idle). These columns add no schema cells. Existing source filesystem writer lease still serializes stage/preparation/recovery producers; SQL lease nonce records which known producer may acknowledge control state. It does not authorize stealing an unknown stale lock.

**Independent cancellation control path.** command(cancel) must not acquire the producer filesystem lease. After owner/current authorization it opens the already-approved catalog through the bounded safe profile and executes a short BEGIN IMMEDIATE transaction: reread job state, owner, lease/control, reject published, leave conflict unchanged, otherwise increment control, invalidate resume_hash, and set state=cancelling when lease nonempty or cancelled when idle. Return truthful status. Repeated cancelling/cancelled requests are idempotent and preserve checkpoint. SQLite lock contention uses bounded busy/retry handling; cancellation can wait for a bounded active SQL batch, never for the async producer or whole metadata-copy operation. This is a control-state write only, not a second catalog producer.

An active stage/copy/recovery captures lease nonce and control generation. Before each bounded write transaction, after every producer await, before iterator pull, and immediately before publication, check job owner/state/lease/control in that transaction. Mismatched control or cancelling prevents data mutation/publication, rolls back the current uncommitted batch, and initiates producer cleanup. The handler's acknowledgement transaction CASes its exact nonce, sets cancelled when cancelling, clears lease and preserves acknowledged checkpoint/rollback cursors. Only after the filesystem lease is released may resume acquire a new producer lease. An idle SQL lease is not evidence that a filesystem lock has disappeared; check both. No cancellation path unlinks an unknown stale filesystem lease.

Cancellation while awaiting a producer must not await that producer's eventual next() or return(). The active stage races next() against a control notification. In-process instances sharing a catalog key use a bounded single-control notification per active source; another process is observed by a bounded periodic control read while next() is pending (e.g. <=250ms, no daemon). Only one next() may be outstanding. Detach a rejected/late result with a handled promise, never process it, and request iterator.return() best effort without blocking lease release. Late producer callbacks have no catalog write capability; any separately started chunk writes still enforce their own grants/cancellation and can at worst leave sealed orphans. Stop the temporary polling/notification subscription when the operation finishes. Tests must hold next() indefinitely and prove cancel becomes cancelled and producer lease releases without resolving that next(). No background scheduler or CLI is introduced.

Metadata copying/finalization/recovery checks control every bounded batch and yields the event loop between batches so same-process cancellation can run. If a process dies after durable cancel request, state remains cancelling with a stale lease: this is truthful, not falsely cancelled; explicit verified lease recovery is still required before owner retry. Cancel does not promise immediate process interruption or revoke producer code's external behavior, only prevention of subsequent catalog writes and publication.

**Retry/token rules.** Cancel invalidates old resume tokens but preserves all checkpoint state. Owner command(resume-token), authenticated by current grants plus immutable job owner, can issue a fresh token for cancelled or failed jobs without changing them to staging and without exposing source cursor. command(resume) requires old producer SQL/filesystem lease fully released, valid token, matching owner/source/fingerprint/adapterVersion/base, then transitions cancelled/failed/paused to recovering with a fresh lease nonce/control snapshot and performs acknowledged-epoch restore. Return adapter checkpoint only when recovery completes. Validation failures set failed, clear their known lease on cleanup and preserve resume state; failed token can be reissued through owner control path. Revoked permission prohibits cleanup writes; status may retain a previous active-looking state until trusted recovery, and no success is fabricated. Aborted operation remains paused unless a durable explicit cancel request won the control CAS, in which case it acknowledges cancelled.

**Interleaving linearization.** Publish and cancel serialize on BEGIN IMMEDIATE and recheck control in the commit transaction: cancel first means no head publication; publish first means immutable published and cancel refuses. Cancel after a stage checkpoint retains that checkpoint; cancel before it increments control so checkpoint transaction refuses and recovery replays the previous epoch. Cancel racing validation-failure cleanup takes precedence when control changed; stale producer CAS cannot overwrite cancelling/cancelled with failed/paused or clear a newer lease. Resume racing cancel acquires/rechecks state/control transactionally; either it refuses cancelling/active lease, or cancel increments control of the newly resumed lease and that producer stops. Owner status is read-only and reports persisted states, counters and lease-active boolean only; no source position or lease secret.

Required tests add cancellation during unresolved producer await, base copy, finalization, recovery and publish; same-process and independent-instance control paths; cancellation-vs-checkpoint/failure/lease-cleanup CAS; retry cancelled/failed after unacknowledged writes with exact rollback and producer cursor; repeated deterministic failure; source/version/base mismatch refusing retry; old-token invalidation and owner reissue; stale unknown lease left intact. No new public methods/tables/indexes, daemon, source access or GC.

## Requested raw completeness clarification

When manifest.raw is true, every exported conversation and message must have a
validated raw-json ref for complete publication. For initial-source jobs there is
no inherited raw metadata. Missing requested raw requires explicit raw capability
missing or corresponding failure accounting for partial publication; it must never
silently become complete. A job-level missing fact for raw can cover this absence;
no undocumented per-row code/string convention is required. manifest.raw=false
alone does not create a missing capability. Existing-source fallback is Task 2.

## Review-driven recovery representation correction

Task1 review reproduced aggregate state overflow for accepted max escaped IDs.
Use a versioned compact internal recovery tuple with validated positive safe-integer
conversation rowid bound to exact revision, not redundant long conversation/message
IDs. Each delete batch may delete the first64 remaining rows without a persisted
message-ID cursor. Producer lease prevents concurrent staging. Recovery progress
and mutations commit atomically and remain idempotent after kill. Existing-source
restore must preserve the original scan ordinal through progress commit (or keep
rowid stable); deletion/reinsertion must not cause scan skipping/rescanning.

This changes encoding, not native IDs, producer position, public API or frozen DDL.
Prove aggregate save/read bounds including all previously accepted owner/fingerprint/
adapter/position values, worst-case counts/control/lease and recovery tuple. Compact
fixed-shape counts/manifest encodings in existing columns are allowed if versioned
and validated. Do not narrow previously accepted inputs to make recovery fit. If
this cannot be proved, resolve representation before acceptance; facts-table job
state is not implicitly authorized. SQL projections must type/size gate every cell,
including numeric-affinity/head/recovery/seq fields before transfer to JS.

Recovery scan work is bounded by taking a global rowid window of at most64 keys
first, then selecting exact-revision rows inside that fixed ordinal window. Commit
its high-water progress even if no rows match. Filtering revision before LIMIT is
not a bounded-work proof because unrelated historical revisions can be skipped in
one SQL step. Preserve exact rev binding on all row reads/deletes, crash-safe cursor
progress and cancellation yields. Traversing history remains bounded-window I/O,
not an O(current-job) claim without an additional index. No index/DDL change here.

## Existing-source preparation lifecycle

For a nonempty base, begin promptly returns a durable preparing receipt with the
owner job ID and token. stage refuses preparing. Existing owner command(resume)
performs/continues indexed bounded preparation, then returns the actual start
checkpoint only after copy completes. This makes explicit command(cancel) usable
during copy without a new method, callback or background scheduler. Initial empty-
base begin remains staging. Public status never exposes copy or producer cursors.
Persist copy phase/progress in the compact recovery tuple, not producer position.
Only completed preparation atomically establishes baseline checkpoint_counts.
Cancelled/failed preparation retains resumable progress, current grants/base checks,
known lease/control CAS and exact immutable source/version checks.

Task2 may extend the existing five-cell numeric recovery tuple with bounded copy,
restore and finalization phases, stable validated conversation/message rowid anchors
and exact revision bindings. UPSERT UPDATE preserves anchors. Reprove actual worst
encoding across all expanded phases and accepted job values; no additional variable
native ID cursor or DDL/index change. Reread immutable base order key through its
bounded last-row anchor rather than storing long order keys in the job row.
