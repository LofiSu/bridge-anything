# Private archive chunk store implementation plan

> For agentic workers: use subagent-driven-development, independent task review and final security review.

Goal: persist/read individually large text and sanitized raw JSON in bounded chunks
under source-scoped private SQLite, as the first actual version2 storage module.
Architecture: standalone internal ArchiveChunkStore, new v2 namespace only, sealed
immutable blobs plus non-readable partial staging; existing v1/store/readers/CLI are
unchanged. Future archive catalog/order/membership/manifests/jobs/query integrations
consume this module. It alone is not scalable archive/Gemini/fullgoal completion.
Basea01a1487fb9b191c3b152b4099713bc0f1f895b2; branchcodex/archive-chunk-store.
Spec approved ../specs/2026-12-01-agent-export-design.md; scale decision and synthesis
.superpowers/design/archive-scale/synthesis.md describe full subsequent acceptance.

## Global constraints

- Existing v1 archive.json/artifacts remain byte-for-byte untouched on all operations.
Do not change old store schemas/limits, readers, configured source identity, tools,
clean policy, attachments or source capabilities. Currentcoverage11/96 unchanged.
- Root supplied by trusted operator, existing private directory. Scope principal/
project/source IDs are data, never paths. Hashproject/hashsource/v2/chunks.sqlite
is generated. Private0700 dirs/0600 regular files, expecteduid, no symlink ancestors/
roots/entries/dangling links/hardlinked mutable DB/sidecars; validate identity and
safety before/after opening and batches. Node path APIs assume trusted same-user
ownership; do not claim raceproof malicious same-user confinement.
- Current authorize(scope) callback before any scoped filesystem/DB I/O, before
pulling/after receiving each producerchunk/token, before sealing and before reads.
A handle/cursor is never authorization. Revoked grants stop consumption/publication.
Abort/error/return closes upstream/SQLite/ownedlock; abortreason/upstream/SQL text
must not echo source payload or secrets. Stable typed error codes.
- No document/body-sized allocations, arrays, Sets, Buffer.concat, SQL whole body BLOB
or body TEXT retrieval (bounded header TEXT is allowed). Chunkrows<=65536B; textproducerchunks<=16384 UTF16codeunits.
SQLitecache bounded, mmapdisabled; fixedindexed queries, boundvalues, no caller SQL.
No unbounded sorting in memory; never create unfiltered raw spools/source copies.
- Text stores UTF16LE bytes preserving lone surrogates/codeunits exactly. Text
positions explicitly codeunits; raw positions explicitly bytes. RawJSON uses merged
parse/clean/serialize stream module, credential filtering BEFORE durable chunks;
invalid full grammar/late errors never produce a sealed readable blob. Original
stringvalues stayliteral; no arbitrary embeddedJSON parsing or plaintextscrub.
- Stored-byte SHA256 and perchunkhash verify actual bytes. Raw tokenfingerprint must
be independent of string/input/outputchunk boundaries, including split surrogatepairs;
numberlexemes/keyorder/duplicatekeys remain explicit tokenidentity, not a claim of
all JSON numeric/last-wins equivalence. Do not use emitted-bytehash as raw sameRecord
identity: semantically equal strings can serialize different escapes acrosschunks.
- Sealed blobs immutable/readable only. Failed/incomplete chunks stay private and
unreadable; no unknown stale-lock stealing/automatic repair/adoption. One source
writer, SQLite durable staging/seal transactions, previous sealed blobs readable
through cancellation/error/crash. Stage cleanup/recovery and full manifests/jobs are
later work; do not pretend partial blob stage is already durable export resumption.
- No user/native history/settings/auth/models/network/source DB/CLI. Tests synthetic
and offline only, no new dependency. Existing shared SQLite/default-temp policy not
changed. Work only assignedmodule/tests; controller owns docs/masterprogress.

## Task 1: Bounded source-scoped blob persistence and read interface

Own new src/archive/chunk-store.ts (optional focused chunk-store-fs.ts/fingerprint
helpers), test/archive-chunks.test.ts and test/helpers/archive-chunks-{memory,crash}.ts.
Consume existing JsonToken/cleanJsonTokens/serializeJsonTokens and isCredentialField
policy without modifying them unless concrete required defect is reported first.

Interface names/units exact; equivalent typed overloads allowed if simpler:

```ts
export interface ChunkScope { principal: string; project: string; source: string }
export interface ChunkStoreOptions {
 authorize: (scope: Readonly<ChunkScope>) => boolean
 maxBlobBytes?: number // default8*1024**3, positive safeinteger operatorbudget
 maxWalValidationBytes?: number // default64*1024**2, positive safeinteger validation I/O budget
}
export interface ChunkRef {
 id: string // opaque generated UUID, no filesystempath
 kind: 'text' | 'raw-json'
 bytes: number
 codeUnits?: number // textonly
 sha256: string // storedbytes
 tokenSha256?: string // rawtokenidentity; sourcechunkindependent
}
export class ArchiveChunkStore {
 constructor(root: string, options: ChunkStoreOptions)
 putText(scope: ChunkScope, chunks: AsyncIterable<string>,
   options?: { signal?: AbortSignal }): Promise<ChunkRef>
 putRaw(scope: ChunkScope, tokens: AsyncIterable<JsonToken>,
   options?: { signal?: AbortSignal }): Promise<ChunkRef>
 stat(scope: ChunkScope, id: string): ChunkRef
 readText(scope: ChunkScope, id: string, request?: {
   offsetCodeUnits?: number; maxCodeUnits?: number; signal?: AbortSignal
 }): { ref: ChunkRef; content: string; offsetCodeUnits: number;
       nextOffsetCodeUnits: number | null }
 readRaw(scope: ChunkScope, id: string, request?: {
   offsetBytes?: number; maxBytes?: number; signal?: AbortSignal
 }): { ref: ChunkRef; bytes: Uint8Array; offsetBytes: number;
       nextOffsetBytes: number | null }
}
```

DefaultreadText16384codeunits/max32768, default/maxreadRaw65536B. Positive safe
integer requestlimits, nonnegative safe offsets, eof==total returns empty/end,
out-of-range rejects. Runtimevalidate identifiers<=4096UTF16units/nativeUTF8-roundtrip
and noNUL; idgenerated UUID syntax. Check currentauthorization before lookup; refs
are looked up in scopedDB, never trust caller-supplied refbytes/hash/kind. Errorclass
with bounded code such as forbidden/invalid_input/unsafe_store/write_conflict/
blob_not_found/budget_exceeded/invalid_json/cancelled/storage_failed; no sensitive
payload/path/SQLite diagnostic echo in publicmessages. No open DB handle exposed.

- [ ] TDD: add actual failing tests before implementation for text/raw persist/reopen,
source/grant isolation, large text and malformed raw notseal. Root exists private,
source paths generated/hashbound, preexistingv1files unchanged on success/failure/read.
- [ ] Implement privatepath/DB setup in v2namespace. Internal chunks-format version1
and exactproject/source identity validated, unknownformat/schema fails without
migration/adoption. NewDBcreation exclusive/nofollow0600, safeSQLite WAL/SHM/journal
sidecars, pragmas trusted_schemaOFF/foreignkeysON/WAL/FULL/cachebounded/mmap0. Fixed
schema: small blobmetadata/status and indexed bounded chunkrows with ordinal/hash.
Validate existing format/identity/schema without write pragmas first; unknown files
remain byte-identical on rejection. Initialization only for DB explicitly created by this operation; do not silently
adopt malformed/empty unknownexistingfiles. Cleanup only knownownedidentity artifacts.
- [ ] One source .chunk-writer lock with privateidentity; stale/unsafe locks fail.
Readsealedblobs does not need writerlock. Write staging chunks in bounded transactions
(max16chunks per batch); status becomes sealed only after full source iteration,
validation, size/count/hash and lastauthorization/cancel check. On failure mark
non-readable stage best-effort without deleting unknown/swap paths. Partial stages
may remain for later explicit recovery/GC; report this limitation. Never overwrite
sealed content, even on caller repeated IDs (caller does not choose writeID).
- [ ] putText validates string chunks before allocation, UTF16LE encoding and hash
across chunks; maxBlobBytes counts actualencodedbytes. putRaw drains validatedshared
cleanJSON tokens into bounded serializedbytes; incremental rawtokenfingerprint is
framed token kinds plus bounded UTF16hex/stringdata independent of stringchunk
segments (no chunkmarkers inside a string), exactnumberlexemes and orderedkeys.
Use explicit fingerprintformat prefix, no ambiguous concatenation/cross-kindcollision.
Perchunksha256 stored and checked on reads, storedwholeSHAcomputed streaming atseal.
- [ ] Readchunks indexed byordinal/range and bounded buffers only. Textchunk bytes
are even-length and roundtripUTF16LE including lonehalves; arbitrary chunk boundary
may split validpair but combinedcontentexact. Rawbytechunks may splitUTF8/JSONescapes;
caller must streamdecode/parse. Detect storedmetadata/chunk corruption with bounded
errors; never return missing/gapped/wrongsize/wronghash chunk as complete data.
- [ ] Tests: all relevant sourcechunksizes/surrogate boundaries produce identical
textbytes/tokenfingerprints; rawstoredbytehash may differ but logicaltokenidentity
must match. Huge numeric spelling/duplicate keys and literalJSONstringcontrols;
nestedcredentialcanaries absent from DB/queryraw while literalstrings unchanged;
late invalid token/oversize input/budget/revoke/cancel/throw never readable. Current
callback checks before pulling further unauthorized input and upstreamreturn runs.
- [ ] Unsafepath matrix: root/ancestor/sourcehash/v2/DB/WAL/SHM/journal/lock links,
dangling links, hardlink files, wrongpermissions/owner where testable, scope DBidentity
mismatch/unknownversion, corrupted/changedchunk. No chmod/repair of existing files.
Crashchild during stagedwrite leaves oldsealedreadable, newstageunreadable, writerlock
not auto-stolen; wait/kill only owned child. CorruptSQLite/inputfailure boundederrors
and cleanup no unexpected deletion, no partial readable publication.
- [ ] Largechild under fixedheap writes/reopens/streamreads syntheticbody>54MiB and
individualmanyMiB rawstring through shared parser, no source/outputcollection. Validate
full count/tail/hash, perchunkbounds, sampledexternal/ArrayBuffers/RSS and heaplimit
(evidence not absoluteproof). Include aggregate multipleblobs beyondold64MiBstorecap;
no constructor/facade integration claim. Querymetadata fixedcache, no archive-sizedsets.
- [ ] Finalfocused node --test test/archive-chunks.test.ts + relevant existingarchive/
parser tests, typecheck/build/full pnpm test once with approvedloopbackfixtures,
compiled actualprivatechunkwrite/reopen/read smoke, diffcheck. No lintscript.
Selfreview/commitownedfiles only, write report actualbase/head/RED/GREEN/logs/memory/
resource/securitylimitations. No push/PR/merge/docs/masterstate edits.

## Task 2: Independent review and normal integration

- [ ] Fresh spec/quality/security review including chunkindependentrawidentity,
sourceauthorization and midstreamrevocation, DB/sidecar/lock safety, boundedallocation,
sealedvisibility/crash behavior, UTF16/codeunit fidelity and accurate gaps. Original
implementer fixes findings with regressions and scopedrereview.
- [ ] Controller exactformat/API/budget docs and fullgoal acceptance map; fresh
wholebranchsecurityreview, requiredchecks/focusedPR/attach/current-headCI/normal
expectedSHAmerge/merged-mainverification. Module stillnot actualversion2archive,
sourcecatalog/retention/manifests/jobs/search/conversion/CLI/Gemini integration remains
required, count11/96 and fullgoalactive. Never substitute unusedcore for finalgoal.

### Task-review required fixes: write-free approval and directory durability

Independent review proved direct readonlySQLite unknownWAL query createsSHM before
rejection. DefaultOSVFSexclusive stillcreatesSHM, nolockWALfails, forcedfilesystem
reflinkclone unavailableENOSYS. Controller accepts private sparse header validation:
fixedfirst32 SQLitepages (<=2MiB), newDB page_size4096 beforeWAL creation, streamed
salt/checksum/endianness/commit-aware WALoverlay onlycommitted relevantpages, no
wholeDBcopy perread. This is fixedinternalformat validation, not arbitrarySQLite
recovery. maxWalValidationBytes operatorbudgetdefault64MiB, no source capacitycap.
Unsupported relocated/headerlayout/corruption/overbudget states fail explicitly.
UnknownsourceDB/WAL/SHM/journal and directoryentries unchanged onreject; no ignored
WAL/immutable-stale-snapshot proof. Owned validation snapshots privategenerated names
and identitycleanup; actualcoldWAL sealed records/concurrentsealedreads maintained.
Newhelper chunk-store-header.ts allowed. Fsync each creatednamespace parent and
DBentry safely beforeacknowledgement; injectedorder regression distinguishes this
from actualpower-loss verification (notperformed). Allsharedv1paths remain untouched.
