# Published archive fragments and exact search implementation plan

> For agentic workers: use subagent-driven-development, independent task reviews,
> same-implementer fixes and a fresh whole-branch security review.

Goal: safe current-published text/raw fragments and exact bounded UTF16 search.
Architecture: extend existing query through focused internal reader/matcher modules,
scoped sealed chunks and compact signed numeric progress. No schema/API lifecycle
redesign. Tech stack Node22 TypeScript node:sqlite/node:test, existingdependencies.

## Global constraints

Binding design docs/superpowers/specs/2026-12-01-archive-search-design.md gives exact
API/limits/security/tests. Approved universal shared-engine design already authorizes
this slice; no new user permission gate. Target separate bridge-anything checkout,
not original deepseek state. Base main6d97a300c4c1e67aa592a4e36b6e6104a94e21c4,
branch codex/archive-search. Native11/96 unchanged; CLI/conversion/projections/Gemini
and all remaining platforms are later required work. Do not claim fullgoalcomplete.

- No new dependencies, source readers/v1/CLI/source identity/credential policy edits.
  No native histories/settings/auth/models/network test sideeffects. Frozen catalog
  six tables/ten schema cells and chunks three tables/five cells unchanged.
- Public lifecycle stays command/stage/query. New reads prove current published
  conversation/message membership; arbitrary sealed UUID is not membership/grant.
  Owner staged/private job output must not leak through published query paths.
- Current principal/project/source authorization and location checks before/after
  each metadata batch/chunk and after event-loop yield. No writerlease or checkpoint
  writes for query. Short synchronous read snapshots end before body I/O/await;
  final head check reads outside any old snapshot; changedhead rejects stale_cursor.
- Every selected stored cell SQL type/size gated before JS transfer, including numeric
  SQLite-affinity TEXT/BLOB. Reject oversized/unsafe rows with bounded errors, never
  load full content/raw. Existing unknown DB/WAL/source entries remain unchanged.
- Selector IDs<=4096 UTF16 validUTF8/noNUL; do not narrow. Opaque signed cursors<=65536B,
  fixed numeric internal progress, exact revision/selector/query/operation/principal/
  effectivebudget binding. Never serialize transcript/needle/longID/overlap in cursor.
- Response actualJSONbytes default131072/max262144. No silent truncation or nonadvancing
  success pages. Text default16384/max32768units/min1; raw default32768/max65536B/min1.
  Base64 raw byte fragments, text may split surrogate pairs and concatenate exactly.
- Exactsearch JS UTF16 first indexOf match/message, includes retained records in
  lexicalconversation then(grp,pos,id) order, known membership carried. Needle1..4096
  UTF16units permitsNUL/lonesurrogates; no regex/normalization/casefold. KMP bounded
  prefix table; scanbytesdefault262144/max1048576/min2 (odd floor tocodeunits), newly
  processedunits*2 only, logicalwork notphysicalI/O claim. Metadata native returned
  rows<=64 incl anchors/empty advances. Yield boundedsteps, withinbody continuation
  offset+matchedprefix no rewind. Zero-hit advancing pages meaningful until nullcursor.
- One codewriter only, controller owns docs/spec/plan/ledger. Preserve others' edits.
  Owned code/tests commit only, no push/PR/merge. Reports contain actual RED/GREEN
  commands/output/logs/base/head/selfreview/limits. Sameimplementer fixes then scoped
  independent rereview; freshwholebranchsecurity/PR/currentheadCI/normalmerge follows.

## Task 1: Safe chunk projections and published text/raw fragments

Own src/archive/chunk-store.ts narrow cell-gating changes, src/archive/catalog-types.ts
union/reply/errors, small catalog.ts dispatch/context seam, new catalog-reader.ts and
focused catalog-read-rows.ts extraction if needed, test/archive-fragments.test.ts,
chunk regressions/helper children. Do not implement search union/algorithm yet; Task2
will add it after this independent review. No generalized SQL/profile framework.

Consume actual ArchiveChunkStore stat/readText/readRaw and catalog protected readonly
scope/head/key/location/membership. Add query text/raw exactly as binding design.
Text selects published conversation+message; raw optionalmessage selects conversation
raw otherwisemessage raw. Errors record_not_found/raw_unavailable bounded. Emptyhead
still validates args/cursor/budget. Text/raw response types and limits exactspec.
Build internal read context only inside ArchiveCatalog; no new public injectable key/
SQL/root/refvalidator. Share small row decoding/projection policy without cloning it.
Chunkguard helper must not import catalog into chunks; focused chunks-local gate or
neutral extraction only if warranted. All production stored projections checked for
same concrete pretransfer risk, preserving errors/DDL/header identity.

- [ ] RED actual new query via real begin/stage/checkpoint/publish/sealedrefs; capture
  unsupported query failure. RED actual4MiB TEXT/BLOB in numeric chunkfields through
  StatementSync interception proving materialization before fix, not guessed exploit.
- [ ] SQL type/safeinteger/byte gates before output; bound invalidsentinel, reject
  unsafe_store. Check all chunk SELECTs for same concrete projectionrisk. Chunk
  schema/identity approved header guarantees remain unchanged. Actual intercepted
  returnedcells must be bounded for numeric bytes/count and relevant text/data fields.
- [ ] Add exact text/raw unions/responses/errors; safe currentpublished selectors,
  no arbitraryblob read. Bounded shortmetadata snapshots, pinnedhead finalfresh check,
  currentgrants/path aroundreads. Small focusedreader seam, no lifecycle rewrites.
- [ ] Compact authenticated numeric selectorrowid+offset cursors bound exacteffective
  maxlimits+source/principal/revision/selector. Validate phase/safeints/wrongrevision;
  worst MAXSAFE tuple proof below64KiB even escaped4096 IDs remain in binding only.
- [ ] Bytefitbounded fragments: choose <=requestedrange and actualJSONbudget including
  cursor; never split/drop byte/codeunit silently. Emptybody EOF, oneunitcannotfit
  budget_exceeded, missingraw code distinct. Raw base64 concatenation exactacross
  multibyteUTF8/JSONescape; texts UTF16/lonesurrogate exactconcatenation.
- [ ] Tests currentpublished vs sealedunpublished/privatejob, wrongsource/kind/unsealed,
  owner vs sharedauthorizedprincipal, rawconversation/message selection, revokedgrants,
  stalehead between boundedreads/yields/finalfreshsnapshot, changedselector/budgets/
  operation/principal/cursor tamper. Preserve unknown DB/WAL bytes/entries tests.
- [ ] ActualmanyMiB text/raw generated refs fully paged/hash/tail under boundedchild
  heap; no fullbody concatenation. Reuse helper with Task2 later; realfragment/reopen
  compiledsmoke. Keep resourceobservations honest, not nativefidelity proof.
- [ ] Focused iteration node --test test/archive-fragments.test.ts test/archive-chunks.test.ts;
  final typecheck/build and fullpnpmtest once lastchange (syntheticloopback escalation),
  actualcoveringcounts/output logs, diffcheck/selfreview then ownedcommit. Lintabsent.

Example real API acceptance shape (adapt actual fixture helper, no fake opener):
```ts
const body=await chunks.putText(scope,(async function*(){yield 'A\ud800B'})())
const job=await catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'0',manifest:{history:true,raw:false,attachments:false}})
await catalog.stage(scope,job.job,(async function*(){
 yield {type:'conversation',id:'c',title:'title'} as const
 yield {type:'message',conversation:'c',id:'m',role:'user',timestamp:null,content:body.id} as const
 yield {type:'conversation-end',id:'c',semantics:'snapshot-retain'} as const
 yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true} as const
})())
await catalog.command(scope,{type:'publish',job:job.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
const first=await catalog.query(scope,{type:'text',conversation:'c',message:'m',maxCodeUnits:1})
assert.equal(first.content,'A'); assert.ok(first.nextCursor)
// Repeated signed continuation yields the exact original UTF16 units, including lone surrogate.
```
Full report .superpowers/sdd/2026-12-01-archive-search/task-1-report.md.

## Task 2: Exact bounded search with within-body continuation

Fresh implementer after Task1 approval, consume actual Task1 reader/guard seam/report
and interfaces. Own catalog-reader.ts, new catalog-matcher.ts (pure UTF16 KMP), narrow
catalog-types.ts/catalog.ts dispatch, test/archive-search.test.ts and focused bounded
resource/crash-free query helper. Preserve prior fragment/chunk tests. Controller
will append exact Task1 commit/API handoff before dispatch.

- [ ] RED actual querysearch through publishedcatalog, then add exactdesign unions:
  SearchQuery PageRequest+text+scanBudgetBytes; SearchHit conversation/message/content
  ref+offsetCodeUnits+knownflag; SearchPage revision/items/nextCursor/scannedBytes/
  scannedRecords. Matchtext only, one firsthit/message, retained/order semantics.
- [ ] Pure KMP prefix/feed, boundedneedle1..4096codeunits inclNUL/lonesurrogates,
  exact String.indexOf expected on boundedfixtures; no wholebodySQLinstr/LIKE/blobload.
- [ ] Numeric tuple phases<=5 binding queryhash notneedle, stable revisionboundrowid
  anchors reread actuallexicalconv/(grp,pos,id) order key. Metadata returnedrows<=64
  including anchors/emptyadvances, no unboundedrevfilteredscan. Actualrowinstrumentation.
- [ ] scanbudget counts processedUTF16units*2, read<=min16384units/remainingbudget/body,
  withinbodyoffset+KMPprefix continuation acrosssmallpages. No bodybeginningrewind;
  logical vs physicalI/O documented. Zero-hitpages advance evenmanyemptyrecords.
- [ ] Responsefit can rollcursor to savedpremessage-callstate onlyboundedworkrepeats,
  firstunfittablehit budget_exceeded; stop atlimit without scanningnextunreturnablemsg;
  no falsenullcompletion atrowbudget. Everyprogressphase rejectsimpossiblecursor.
- [ ] Tests overlap/repeatedprefix/firstlast/querylonger/empty/NUL/surrogates/needle4096,
  crosschunk/pagepair, small2/oddbudgets, manyzerohitpages to tailhit, maxescapedIDs,
  delta/snapshotknownflags/order/insertionorderdifferent, row/scan actualinstrumentation,
  tamper/rebind/stalehead/revocation/badchunk visiblefailure; no mixedsnapshotresults.
- [ ] Sharedrealresourcehelper >=8Mi UTF16units text with known early/tail/crossquery
  hits, >=8MiBraw; fullfragment count/hash/tail and manylowbudgetsearchpages under96Mi
  V8heap. Expectedhash/offset incremental, log heap/RSS/logicalscan/readcounts, no
  wholebody/output collection. No12min old17kcopy rerun unlesscopy/storage changed.
- [ ] Focused tests then finaltypecheck/build/fulloffline once lastchange, compiled
  actualsearch/fragment/reopen smoke, diffcheck/selfreview and ownedcommit. Report
  .superpowers/sdd/2026-12-01-archive-search/task-2-report.md. Independentreview/fix/
  rereview thenfreshwholebranchsecurity/PR/currentheadCI/normalintegration bycontroller.
