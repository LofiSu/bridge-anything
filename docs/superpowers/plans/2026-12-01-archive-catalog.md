# Version2 archive catalog execution plan

> For agentic workers: use subagent-driven-development with independent task reviews and fresh final security review.

Goal: actual private durable catalog/job state and committed metadata queries over
sealed large-field chunks. Both initial publication and subsequent source retention
must be implemented before catalog completion; CLI/search/conversion/Gemini follow.
Architecture: separate catalog.sqlite under existing project/source/v2; six fixed
SQLite tables (ten schema cells) and owner-bound jobs with immutable revision head.
Existing chunks.sqlite format remains three tables/five cells. Metadata snapshots
copy on disk, blob bytes referenced. No source/adapters/v1/tools/capability change.
Basec2b46a6c1022d8f6d5f08d9ba5c310cace0b744a; branchcodex/archive-catalog.
Binding detailed design/types/SQL/resume algorithm:
../specs/2026-12-01-archive-catalog-design.md (controller-corrected latest refinement).
Original universal spec and scale-decision remain binding, goal11/96 active.

## Global constraints

- Do not modify v1 files/readers/CLI/source identity/clean policy or frozenchunkDB
schema. Scopeproject/source physicalshare, principal currentauthorization and jobowner.
Only jobowner can stage/resume/cancel/private-status/facts; published history shared
among currently authorized principals. Constructor callbacks trusted, no callerpaths.
- Reuse existing private SQLite path/sidecar/lock/inode/fsync/headerapproval policies.
Extract focused common helper only for these two real stores, preserve ChunkStore
public behavior and defaults. Trustedinternal profiles chunks5cells/catalog10cells;
no arbitrary SQL/profile registry or user-defined layout. ExactfinalNodeDDL must fit
one leafschema page and32pages including maximumscopeidentity, initialroot2immutable.
Original DB/WAL/SHM/journal/entries unchanged on unknownformat rejection.
- Private0700/0600 UID/nofollow/nlink rules, source-local exclusive catalog writer
lease, no unknownlock takeover/unknownempty adoption. Namespace syncfullchain before
visibility COMMIT, no propagating falliblework aftersuccess. DB/WAL cachebounded/mmap0,
no transaction across arbitrary producerawait, max64 metadata rows per commit batch.
- Metadata individualrecord<=65536 UTF8bytes; native conversation/message IDs<=4096
UTF16units validUTF8/noNUL, roles<=256, titles<=4096, stamps<=256, positions bounded
<=16384 units and finalrowbudget. Fixedcount/manifest/recoveryJSON, no unbounded lists.
No wholebody loads, archive-sized JS sets/maps/arrays, SQL bodyaggregation, source-
wide unbounded .all or memorysort. Keysetindexedbatches; source/scopedsealedref stat.
- Rawcontent refs are opaque validatedUUIDs, contenttext/raw-json kinds verified by
ChunkStore.stat for sameproject/source/currentprincipal, do nottrust suppliedrefhashes.
Logicalidentity uses authoritative textSHA/codeunits and rawtokenSHA, not rawbyteSHA.
Attachment descriptors contain no path, trusted verifier checks immutable bytes by
source-scoped digest; no fetch/dereference. Nonemptyattachments require that verifier.
- Explicit publishonly changes head; iterableEOF/checkpoint/blobseal never source-
completion. Complete requires finalacknowledgedboundary, inventoryComplete and no
failures/missing requested capabilities/open/finalizing/recovery states. Partial is
explicit; never publish incompleteconversation as latestknownmembership. Retain
untouched oldconversations, no source deletion inferred. Headbase compare prevents
lostupdates; no silentrebase. CrossDBatomicity is NOT assumed: sealedblobs first,
catalogtransaction is visibilitycommit. Orphans/GC/recovery explicit later.
- Resume realproducerposition returned only owner commandresume, publicstatus no
position/token. Queryreadonly, token reissue commandonly. Checkpoints only complete
conversation boundaries; unackepoch modifications/facts rolledback/restored from
immutablebase in bounded durable recoveryphases before returning producercursor.
Rejectreopeningacknowledgedconversation. No duplicate records after replay, no lost
oldmembership. Abort pauses if authorized. Cancelled/failed remain resumable through
acknowledged-epoch rollback; only conflict/published are terminal. Cancel uses an
independent owner-checked short control transaction, increments generation and
invalidates tokens; active producers acknowledge cancelling via lease/control CAS.
Pending next() must be interruptible without awaiting next()/return(); release known
lease, never steal stale locks. Owner token reissue enables retry only after prior
producer lease release and matching source/version/base. Revoked grants prohibit
cleanup writes. Binding design correction defines exact interleavings/tests.
- Cursor principal/project/source/revision/operation/query/limitbound, opaque and
sizebounded64KiB accommodating escaped4096 IDs. No transcript/cursorposition/secret
inpublicstatus. Currentgrants beforeI/O/pulls/batches/publication; staleheadcursor
rejects. Response actualJSONbytes bounded <=262144 with max100 metadatarecords.
- No user/nativehistory/settings/auth/models/network/newdependency. Tests synthetic
and existingrealmoduleAPI. Currentsourcecount11/96 unchanged. Do not call catalog
alone scalable exports/nativeGemini or goalcomplete. Allrequiredfollowups tracked.

## Task 1: Fixed format, owner jobs, real initial publication and durable resume

Own new src/archive/catalog.ts (focused catalog-{types,storage,recovery,control,query,sql,job-codec}.ts allowed),
common private-storage/helper extraction and existingchunk-store*.ts only as needed
for two trustedheader profiles/sharedfilepolicy, test/archive-catalog.test.ts and
focused catalog helper children. Controllerdocs/progress only. Do not edit source
readers/v1store/CLI. No overlappingimplementationwriter. Goalfirsttask is working
new-source catalog, no placeholder permissive testopener.

Interfaces: exact command/stage/query and domain types from bindingdesign; export
class ArchiveCatalog, options `{authorize, chunks: ArchiveChunkStore,
verifyAttachment?: trustedfunction, maxJobRecords?:number, maxWalValidationBytes?:number}`.
maxJobRecords default1000000 positive safeinteger operatorbudget (not aggregatearchive
cap), WALdefault64MiB. metadataquery defaultlimit20/max100, defaultmaxBytes131072/max
262144; ifonevalidrowdoesnotfit explicitbudget_exceeded, never nonadvancingcursor.
Stable CatalogError.code, no rawupstream/path/SQL/token/cursor echo.

- [ ] Add observed RED for actualmodule commandbegin/stage completeconversation/
checkpoint/publish/reopen/list/records; bodyrefs from real ChunkStore notfake.
- [ ] Copy exactupdated six-tableSQL (including checkpoint_counts/recovery, epoch,
latest, control and lease) and exactroots/indices profile. Initializeidentity beforedata at4096/none/
WAL/FULL; confirm finalNode22 schema10cells/root2 identity andmaxscope<=32pages.
Reuse approved sparseWAL mechanics with explicittwo internalprofiles; original5cell
chunk behavior/tests remainbyte/semanticallyunchanged. No engine opens unknownWAL
beforeprivateapproval. Prove alloriginalunknownsidecars/entries unchanged.
- [ ] Implement source-scoped cataloguefs/lease/currentauth safe policy, readonly
metadata queries. Persist source-scoped private cursor signing material safely (for
example head has bounded key column initialized once; no extra schema cell) and
resume_hash jobtoken. No token reconstruction in readonlystatus. HMAC/opaque tokens
bindmetadata withoutauthgrant, sourcebase/owner checked indexedjobrev+nonce lookup.
- [ ] beginforinitialsource capturesbase=head(null), owner/fingerprint/adapter/start-
position/requestedmanifest, createsstate staging; boundedcounters. This task may
explicitly reject begin against nonemptybase as notyetimplemented; Task2mustremove
that restriction before entireplancomplete. No falselysuccessfulupdates.
- [ ] Stagevalidates states/header IDs/rowbytes/sealedrefs/attachmentverifier and
processes metadataframes in shorttransactions. One source cataloglease acrosscall,
no SQLtx acrossproducerawait; recheckauthbeforepull/afterresult/batch. Duplicate IDs
withinsourceframe sequence fail; stagebadinput resumable failed boundedfacts ifstill
allowed. EOFpauseddoesnotack/publish. Messagecontent never materialized.
- [ ] Implement binding cancellation control path without producer lease acquisition:
short owner/current-grant checked control CAS, cancelling/cancelled state, old token
invalidation, bounded polling/notification during unresolved producer next(), best-
effort nonblocking return(), bounded batch yields and exact known lease cleanup.
Failed/cancelled retry preserves checkpoint and rolls back unacknowledged epoch;
owner token reissue and lease-release checks required. Test unresolved next(),
independent instances, cancel/checkpoint/failure/cleanup/publish races and stale lock.
- [ ] Initialnewconversations canend with explicitdelta/snapshot-retain semantics,
knownmembership/counts correct; no source reopening twice. Runtimecatalogmetadata
rowvalidator caps SQLtransfer/JSON beforeparse; explicitsafeintegers/counters.
- [ ] Epochcheckpoint onlywithnoopen/finalizingconv; acknowledgestouchedcomplete
conversations+facts atomically, storesproducerposition/checkpoint_counts androtates
resumehash. startPosition initialepoch0. Onresume epoch>E work is deleted fornew
conversations/facts in durableboundedbatches, preservingearlierackwork; jobrecovery
cursor persists, kill/re-resume repeatidempotently. Only commandresume returns
`{status,checkpoint:{epoch,position,sourceFingerprint,adapterVersion}}` afterrecovery.
No status leak/no lost-token deadend: ownerresume-tokencommandrotates/reissues.
- [ ] Publishinitialsource validatesallreferences/ack/finality/fingerprint/capability
facts/inventory andcurrentgrants; switcheshead+jobpublished sameCOMMIT afternamespace
sync. Unpublishedrows invisible; publishedread principalsharing correct whilejob
privateowneronly. Complete/partial initialconstraints explicit, knownempty source
checkpoint canpublish. Cancelpublishedrefuses, revokedowner no statewrites.
- [ ] Keysetlist/records/facts/status throughrealpublication, source/revision-bound
signedcursors andactualbytesbudget, empty/missing/sourcecrossed/stale/tamperedcursor
cases. Querycontentonlyrefs, no fullbody/fakefixtures. Safeheader/objectcode errors.
- [ ] Tests actualcheckpointresponse-loss reissue/resume, epochunackmessage/conv/
facts rollback andexact replay/true duplicate failures; killduringdelete/recovery
phases andbefore/afterheadcommit, leaseleft requires explicitrecoverystepfixture.
Owner/revocation betweenpulls, wrongsource/unsealed/wrongkind refs, max4096 IDs,
row/token budgets, privatefiles/unknownWAL/coldWAL/formatchanges, chunk5profile parity.
- [ ] Runfocusednewcatalog+existingchunk/parser/order safety, typecheck/build/full
pnpmtest once final with approvedsyntheticloopback, compiled realbegin/stage/publish/
reopen/query smoke, diffcheck. Report tests/RED/hash/limits/base/head. Commitownedcode/
tests only, no push/PR/merge/controllerdocs/state. Independenttaskreview next.

## Task 2: Existing-source disk merge, complete retention and publication recovery

Freshimplementer afterTask1review; own catalogmodules/tests only, optionalneeded
sharedhelper fixes with existingChunkStore regressions. Consumes exactTask1 API,
SQLprofile andreport, no anewframework orpublicmethod redesign.

- [ ] beginagainstcurrenthead copies immutablebase metadata in <=64-row indexed
batches, storespreparingcursor atomically andallows abort/resume; no contentcopy or
JSfullsets. Preserveold per-message latest flags in latestcolumn independently of
flattened oldarchiveorder. Completecopies become staging; ownerbase/currentgrants
checked eachbatch. No silent CASrebase. Jobs.rev neverreused safeinteger.
- [ ] Incomingfirstsource message seenCount assignedarrivalordinal; copiedoldseenNULL,
secondincomingID duplicatefails. Delta preservesoldflatorder/upserts, appendsnew,
clearsknownmembership. Snapshot-end sourcegrp0 order=seen; absentretainedgrp1 oldflat
order. FinalizewithimmutableIDkeyset, NOT mutableorder index thatcouldrevisit/skip;
checkpointfinalization cursor durable, no partialknownmembershippublished. Empty
snapshotretainsall asnotlatest. Untouchedconversations copiedmembershipstaysknown.
- [ ] Attachmentomitted inherits onlymatchingrole/stamp/textSHA+units/rawtokenSHA;
changedrecordomitted empty, explicit[] empty. Scopeverifierrequiredfornewnonempty.
No rawbytefingerprintfalsechangesfromsplit surrogates. Conversationrawomitted old
fallback. ExactV1semantics fixtures includingknown/unknownmembership boundaries.
- [ ] Resumeunackepoch modifiedoldconversations restoresfrombase in durablephases:
scan affectedconv, deletemsgs bounded, copybaseorder/flags/metadata, thenadvance
recoverycursor; factsrollbackandcounters restored. Killateveryphase+laststateflip,
replayunackexactlyonce, preservetrue duplicates andearlierackconvs. ThisclosesTask1
base-null-only restriction. No open/finalizing checkpoint or unackpublishallowed.
- [ ] Finalcomplete/partialfacts/capabilities/counters/sourcebase validationandbatch
sealedref recheck, no entirearray .all; finalhead+manifest/jobstate atomic. BaseCAS
loserconflictleavesheadwinner; no ownerprivatejobfactleak. Unfinishedconvs prevent
partialpublish, untouchedbase retained. StageEOFdoesnotpublish. IOuncertainty query
status ratherthanassuming rollback; staleleases/recoverylimitations truthful.
- [ ] Syntheticmanyconversations/metadatarows >old64MiBaggregate plusmanyMiBindividual
content/rawrefs, boundedheap/nativecache/RSS evidence, fullcount/tail/reopen/keyset
query; don'tcollectgeneratedsource/output. No hugefixturecommitted. Querysum only
fixedcountersnotwholecontent. Markactualresourceobservations, no absoluteproof.
- [ ] Regression matrixV1delta/order/snapshotretained/sourceflags/attachments with
newengine, unknownidentity/privatepaths/coldWAL/epochrecovery/grants/sourceconflict/
signedcursor andseparatechunkformatstillgreen. Runcovering+typecheck/build/fullonce,
compiledexisting-source update/reopen/query smoke, reportandownedcommit. No push/merge.
Independenttaskreview/fix/rereview thenwholebranchfinalsecurityreview/CI/normalPR
integration percontroller. CoulddeliverTask1asfocusedPR ifintegrationconstraints
require, but thisplan/fullcatalognotcomplete untilTask2actualacceptancepasses.

## Integration and full-goal boundary

Controllerupdatesformat/API/progress afterevidence. Freshwholebranchsecurity review,
requiredlocalgates, focusedPR attach/current-headCI/reviews, expectedSHA normalmerge
andmerged-maincheck. Existingv1files/keys untouched, sourcecount11/96. Searchfragments,
portablegenerationviews, explicitv1conversion/unsafeprojectionrepair, actualCLI/MCP,
Gemini streaming+inlinebytes/real54MiB fixture andremaining85sources allstillrequired.
