# Universal export progress

Goal: full approved design in PR #254, including all 96 registered agents.
Status: active; initial internal archive-store milestone implemented.

## Evidence on 2026-12-01

- `pnpm typecheck`: exit 0.
- `pnpm build`: exit 0.
- `node --test test/archive.test.ts`: 8 passed, 0 failed.
- `pnpm test`: 83 passed, 0 failed after enabling loopback fixture listeners.
- `git diff --check`: exit 0.
- Independent security/correctness reviewer found merged-message overflow and
  missing fsync. Overflow regression was observed failing, then passing after
  validating merged snapshots before replacement. Writes now fsync file and
  directory. A further failing regression preserved normal token usage metadata
  while retaining credential redaction. No remaining demonstrated grant/path bypass.

## Decisions and constraints

- Core-only batch does not claim native export support or CLI/MCP availability.
- Snapshot size is limited to 64 MiB per source and 100,000 messages per conversation;
  exceeding either must preserve the last readable snapshot. Scalable storage is
  required before large histories can satisfy the full goal.
- Root must be private and operator-owned. OS aliases in ancestor directories are
  canonicalized; links inside archive paths are rejected. Malicious same-user
  concurrent filesystem mutation is outside this core's threat model.
- Interrupted writer locks require explicit operator inspection; automatic export
  recovery belongs to the export-job batch.
- Coverage document lists all 96 registrations as pending native-reader investigation.

## Next operations

1. Open and verify the core milestone PR and its required CI; integrate only when
   all gates are met. Scope documentation remains a separate PR (#254).
2. Investigate native Codex/Claude/Pi session formats and Grok reference source;
   preserve source provenance and define source adapters from actual schemas.
3. Implement native readers, portable conversation Markdown/JSONL, attachments,
   resumable export jobs, shared CLI/MCP orchestration and offline query endpoints.
4. Finish remaining coverage rows; independent review and whole-goal audit.

The deepseek-super-agent orchestration state is not changed: this work is in the
separate bridge-anything repository and does not schedule that project's loop.

## Native local-reader batch on 2026-12-01

Core PR #255 merged normally as main commit 0cfc406 after all CI checks passed.
Scope/design PR #254 also merged after user design confirmation and green CI.

The next batch adds Pi v3, Codex rollout and Claude transcript readers; portable
Markdown/JSONL/raw views; five conditional CLI/stdio/HTTP MCP tools; safe per-file
errors; offline paginated queries. Native fixture provenance is in EXPORT_COVERAGE.

Independent whole-branch review identified three defects. Regression tests were
observed failing, then passing after: file-scoped conversation IDs preserve
multiple rollouts/subagent files sharing a native ID; canonical source/archive
overlap is rejected; Pi custom, bash execution and summary text is projected.
The native ID and all original parsed records remain in raw metadata.

Validation after fixes: `pnpm typecheck` exit 0; `pnpm build` exit 0;
`pnpm test` 98 passed, 0 failed; `git diff --check` exit 0. Typecheck caught a
response-typing issue in the HTTP fixture, corrected with the MCP result schema.

No live history or account was accessed. Only 3/96 registrations have readers,
with fixture-only verification and no extracted attachments. Remaining native
readers, Grok online export, attachment downloads, scalable storage, durable
export jobs/cancellation, and full native/live acceptance remain unfinished.
Next: create and integrate this batch after CI; then implement Grok Bot/chat
source and attachment flow using the reference tool's actual source contracts.

## Integration checkpoint

PR #256 merged normally as main commit 16306b3 after all CI and native
interoperability checks passed. Main includes the three native readers and five
conditional CLI/stdio/HTTP archive tools. Integration typecheck passed.

Current branch: codex/grok-history-export, based on 16306b3. Next action:
implement the Grok online reader/attachment plan in
2026-12-01-grok-history-export.md, starting with HTTP fixture tests and fixed-origin
request validation. The reference protocol was inspected directly; no live
cookie or account history has been accessed. Goal remains active and incomplete.

## Grok protocol and attachment milestone on 2026-12-01

Implemented grok-chat HTTPS readers and grok-bot WebSocket read-only RPC against
the inspected reference interfaces. Named operator sources use environment-only
cookies and an account/profile label; authorization runs before credential access.
Shared export_run now awaits remote sources and accepts textOnly. Archive queries
stay offline. Grok.com sources are distinct from pending Grok Build/App readers.

Bot attachment exports have private durable partial/checkpoint files, prefix
revalidation, per-chunk size checks, SHA-256 publication and archive/Markdown
links, including empty files. MCP request cancellation closes the connection;
a later export resumes a checkpoint. No real account or browser store was read.

Independent security/correctness review found three P2 defects: attachment link
loss on text-only/failed refresh, fixed history deadline preventing resumed
transfers from advancing, and unbounded aggregate history retention across
individually bounded responses. Each received an observed RED-to-GREEN regression.
Fixes preserve references only for unchanged source records, remove the shared
history deadline for attachment-enabled Bot calls, and enforce 8 MiB aggregate
record limits before decoding/duplication. Added regressions also preserve precise
string timestamps and decimal-string sequence ordering, sanitize stream errors
including failed-body cancellation, and support zero-byte attachments.

Ruling: attachment-enabled Bot exports use caller cancellation and per-RPC
15-second timeouts instead of the fixed overall history deadline. Full remote
prefix revalidation could otherwise consume every retry without forward progress.
Cost: long transfers remain inline; CLI allows 24 hours, other MCP clients must
choose their request timeout. Durable background export jobs remain unfinished.

Ruling: verified attachment files are content-addressed and immutable rather than
replaced by remote path identity. This keeps existing archive references valid
if a later snapshot write/refresh fails. Cost: superseded unreferenced versions
can consume disk until a future explicit cleanup workflow.

Evidence after all fixes: pnpm typecheck exit 0; pnpm build exit 0;
pnpm test 120 passed, 0 failed; node dist/cli.js --help exit 0;
git diff --check exit 0. Test log: /private/tmp/bridge-grok-export-release-check.log.

Next: open Grok milestone PR and integrate after all CI gates; continue remaining
93 registered native readers, scalable archive storage, background job lifecycle,
ordinary-chat attachment interface investigation, and live-account acceptance.
Goal remains active; this milestone is not full universal export completion.

## Grok integration checkpoint

PR #257 merged normally as main commit 5c24a2c after all CI/native interoperability
workflows succeeded. Independent security findings were fixed with regressions.
Optional CodeRabbit was still pending at merge and is not counted as review
completion evidence. Integration typecheck on merged main passed.

Current branch: codex/native-history-families, based on 5c24a2c. Next: implement
2026-12-01-native-history-families.md using the inspected pinned Qoder and
WorkBuddy schemas and fixtures. Magpie has a unified session interface, but its
HasTranscript only covers 21 IDs; no broad support assumption is authorized by
that interface. Do not enable Magpie history consent or access live user history
as a side effect of implementation/testing.

## Qoder and WorkBuddy format-family milestone

Implemented explicit qoder/qoder-cn and workbuddy/workbuddy-ai/codebuddy local
kinds from pinned schemas, with shared CLI/MCP export and offline queries.
Source provenance and fixture-only verification are recorded per registration.
This brings registered local readers to 8/96, plus separate Grok.com sources.

Qoder fixtures already fit the existing Claude parser; initial CLI tests failed
because the source kinds were not accepted. Buddy tests initially exported zero
messages. Implementation adds SDK messages, function calls/results, full user
context, title precedence, numeric timestamps and raw usage. Normalized SDK IDs
are scoped by item type to prevent call/result collisions; append-only updates
keep the newest logical version while raw records preserve every version.

Independent whole-branch review found P2 identity instability when sessionId was
missing at first and appeared later. An observed failing repeated-export test
was fixed by keeping WorkBuddy-family archive IDs file-based and enriching native
ID metadata separately. No demonstrated authorization/path-isolation regression.

Ruling: WorkBuddy-family archive identity is the stable relative-file hash even
when a native session ID is present. This avoids a duplicate archive when metadata
arrives later. Native IDs stay in raw metadata; renaming/moving a source file still
creates a distinct archive record, as with the existing file-based source model.

Verification: pnpm typecheck exit 0; pnpm build exit 0; pnpm test 130 passed,
0 failed; git diff --check exit 0. Test log:
/private/tmp/bridge-native-families-full.log. No live installation or account
history was accessed. Attachment extraction for these five targets is not yet
implemented. No new runtime dependencies were added.

Next: open/integrate this cohort after normal CI gates, then investigate Hermes,
OpenCode, Kimi, OMP and remaining source formats, alongside scalable archive and
export-job work. Goal remains active; all remaining 88 registrations and final
acceptance evidence are still required.

## Format-family integration and next-source checkpoint

PR #258 merged normally as main commit b4facf3 after all CI/native interoperability
workflows passed; independent review's identity finding was fixed. Optional
CodeRabbit was pending at merge and is not counted as independent review evidence.
Integration typecheck passed. Current branch: codex/history-source-snapshots.

Read-only parallel source investigations completed for Hermes, OpenCode and Kimi.
Root consolidated pinned evidence in docs/inventory/native-history-schemas.md.
These are investigation results, not additional delivered reader coverage.
Hermes is SQLite with physical/display distinctions; current OpenCode has a new
split-part schema absent from the pinned third-party reader; Kimi has two distinct
source families with different events/units and compaction semantics.

An actual Node SQLite experiment proved immutable=1 omitted an uncheckpointed WAL
table that a normal reader saw. Next action: implement
2026-12-01-history-source-snapshots.md, then adapter/page abstraction, scalable
archive and durable jobs needed by database/directory sources. Goal stays active;
8/96 registered local readers plus Grok.com are intermediate delivery only.

## SQLite source snapshot milestone

Implemented internal snapshotDatabase(root, databaseName, options) with a coherent
private DB+WAL copy, source path/descriptor metadata fences, bounded retry/copy
limits, asynchronous chunks, byte-only progress, cancellation and owned disposal.
Ten actual SQLite tests cover WAL-only commits, source immutability, changed
source retries, copy isolation, errors, rollback journal refusal and cleanup.
No Hermes/OpenCode source kind is claimed yet; delivered local coverage stays 8/96.

Independent security review reproduced a destination ancestor replacement that
redirected later WAL writes to the native source. The regression was observed
failing, then passing after preopening output handles before progress callbacks,
validating parent/owned identities before opens and return, and using Linux procfs
directory anchoring. A Darwin /dev/fd experiment did not support safe child opens;
it was not used as a substitute anchor. No second review is claimed.

Ruling: refuse any fixed rollback journal, including a persistent leftover, rather
than copy an uncommitted database or recover/modify the native store. Cost: those
stores need a later native-safe snapshot strategy; this is not universal SQLite
support and callers must not delete native journals as a workaround.

Ruling: use descriptor anchoring on Linux and preopened outputs plus identity
checks elsewhere. Non-Linux temporary parents are trusted against hostile rename
during output creation, matching the project's same-OS-user trust model. Cost:
there is no new security boundary against a malicious process with that OS user's
rights; moved private artifacts are retained when cleanup cannot verify ownership.

Next: finish full checks, create/integrate the snapshot prerequisite PR, then add
source/page adapter support for database sessions and Kimi directory bundles,
scalable archives and durable snapshot-pinning export jobs. Remaining 88 native
registrations and native/live/media acceptance stay unfinished.

Snapshot validation evidence: pnpm typecheck exit 0; pnpm build exit 0;
pnpm test 140 passed, 0 failed; node dist/cli.js --help exit 0;
git diff --check exit 0. Full log: /private/tmp/bridge-snapshot-full.log.

## Snapshot integration checkpoint

PR #259 merged normally as main commit 68a917a after all CI/native workflows
passed. Independent reviewer rechecked HEAD 60501f38 and approved the previous
directory-replacement fix: targeted SQLite tests 10/10 and typecheck passed.
Merged-main pnpm typecheck passed. Current branch: codex/hermes-history-export.

Next action: execute 2026-12-01-hermes-history-export.md. Hermes configuration
research confirmed arbitrary nested JSON can persist credentials despite current
standard writers avoiding keys. Parse and sanitize model_config structurally;
never publish its opaque string or complete database. No user history accessed.
Delivered coverage remains 8/96 local registrations plus separate Grok.com sources.
Goal remains active with remaining readers, durable jobs, scalable archives,
attachments and native/live acceptance unfinished.


## Hermes physical-history implementation checkpoint

Hermes reader commit dc98513 adds actual SQLite state.db source support through
the shared async CLI/MCP exportPage. It preserves physical messages.id order,
selected metadata/replay/display fields and raw records. Actual WAL fixtures
exposed Node SQLite NUL-text truncation, corrected with byte reads/decoding.

Independent task review reproduced three defects: credential canaries in config
containers/dotted keys survived archive persistence; one bad session aborted all
healthy sessions in the page; byte checks happened after payload materialization.
Fix b34a13e adds structural config filtering, per-session errors with cursor
progress, and SQL length preflight before payload extraction. Regression suite
observed 3 new failures before fixes, then all 7 Hermes tests passing. Byte budget
is conservative and may reject smaller native records rather than risk unbounded
JS allocation; errors remain explicit. No findings have been parked.

Evidence at b34a13e: pnpm typecheck/build exit 0, targeted service/CLI/Hermes tests
15/15, full offline suite 147/147, compiled CLI help exit 0, diff check exit 0.
Full test log /private/tmp/hermes-fix-full.log. No lint script exists in this
repository; pnpm lint was attempted and returned Command lint not found.
Scoped independent re-review is pending. No PR/CI/integration claim yet.

Coverage after implementation is 9/96 local source readers, pending Hermes
integration; Grok.com remains separate. Snapshot pinning/jobs, scalable storage,
media, other registrations and installed native/live acceptance remain unfinished.
Next action: finish scoped and whole-branch reviews, open cohort PR, satisfy CI
and approval gates, integrate normally; continue OpenCode using its pinned schema.


## Hermes final review and release evidence

Task review's counter-preservation regression was fixed in 8edf5d3 and independently
approved. Whole-branch security review then reproduced NUL and invalid UTF-8
session-ID aliasing that could cross-read and merge same-source conversations.
Fix 8971c61 validates bounded BLOB identities with strict UTF-8/roundtrip checks,
rejects NUL, preserves valid Unicode/BOM and matches foreign keys bytewise.
Actual adapter/service/persisted-archive regressions observed two failures before
fixes, then passed. Final scoped security review approved the fix; no important
findings remain open or parked in this cohort.

Final current-code checks: full offline pnpm test 150/150, pnpm typecheck/build
exit 0, compiled CLI help and diff check exit 0. Full log
/private/tmp/hermes-final-wave-full.log. PR #260 is open; push latest fixes, verify
current-head CI/approval gates, merge normally and verify merged main next.
No native/live or media acceptance claim. Full universal goal remains active.


## Hermes PR feedback acceptance

PR #260's external review added four verified issues after internal final review:
remaining credential aliases, page-wide empty/non-text-ID failure, NUL loss in
other selected TEXT, and original BLOB-content byte loss. Commit 5b8adee fixes
these with real SQLite and persisted-archive regressions. Configuration filtering
now matches the complete pinned Hermes key/suffix classifier while shared archive
filtering adds the four credential aliases without stripping generic token usage.
Selected TEXT/BLOB raw types and bytes remain recoverable; anomalous model_config
bytes remain redacted rather than becoming a base64 credential escape.

Observed RED 19/23 before fixes, then covering tests30/30. One run hit ENOSPC and
was not counted as code validation. Only task-created research-clone data was
cleaned after retaining pinned evidence. Final full suite155/155, typecheck/build,
compiled CLI help and diff checks passed. Log /private/tmp/hermes-feedback-full.log.
Independent scoped security/correctness review APPROVE: all four findings addressed,
no new important issues. Push latest PR updates and verify current-head CI before
integration; universal goal remains active with fixture/native/live/media limits.


## Hermes integration checkpoint

PR #260 merged normally at cc9ce844559489990bc0d8e686463ba57cdafe4c after all
15 current-head CI/native workflows passed, internal reviews approved and all
four external review threads were fixed and resolved. Merged-main typecheck
passed; merged-main full offline test suite155/155 passed, log
/private/tmp/hermes-merged-main.log. Local reader coverage is9/96 plus separate
Grok.com sources. No native/live/media or full-goal completion claim.

Current branch codex/opencode-history-export, base cc9ce84. Execute
2026-12-01-opencode-history-export.md next. OpenCode schemas are already pinned
in inventory/native-history-schemas.md; use reviewed shared conversation page
contract, private snapshots, lossless SQLite identities and raw bytes.
Additional read-only Gemini/OMP/Cline source investigations completed; reports
/private/tmp/{gemini,omp,cline}-export-source-report.md and consolidated
/private/tmp/bridge-next-native-sources.md retain source/fixture boundaries.
They are not new implemented-reader coverage. Gemini pinned source/fixture
evidence retained at /private/tmp/gemini-export-pinned-evidence after task-only
clone cleanup for ENOSPC. No user histories, auth stores or consent settings read.
Universal goal remains active; remaining87 registrations, scalable archives,
durable jobs, media and final native/live acceptance are unfinished.

## Ordered snapshot prerequisite

OpenCode adapter commits71e9952/54fdc08 remain on codex/opencode-history-export.
Its four native layouts have167/167 offline tests passing, but actual native
V1-to-V2 migration exposed shared ArchiveStore first-seen ordering: a synthetic
middle message was appended after retained IDs. Independent contract inspection
confirmed delta behavior and the need to distinguish retained history explicitly.
The source feature is not accepted/integrated yet.

Prerequisite branch codex/archive-source-order, base cc9ce84: commit5e3c3a6 adds
explicit snapshot-retain saves, derived sourceMessageIds, source/retained counts,
portable/tool presence flags and complete-local-source opt-in. Default delta and
remote callers keep prior merge behavior. Missing old messages remain retained;
edited records do not inherit obsolete attachments automatically. Old v1 archives
remain readable. Storage/job limits and lack of past revision recovery remain.

Actual focused RED0/3, then final full offline suite161/161, typecheck/build/diff
checks passed; log /private/tmp/archive-order-final-full.log. Compiled CLI smoke
/private/tmp/archive-order-compiled-smoke.mjs passed middle insertion, retained
membership and offline reads after source removal. Independent task review
APPROVE; whole-branch review/PR/CI/integration remain next.

Native worktree creation returned no operationId and no registered checkout;
no duplicate creation was issued. After ending the waiting wrapper, the committed
OpenCode work was preserved and the prerequisite started on a separate branch in
the existing checkout, with only one implementation writer. Backend creation
state is unknown; Git inventory still showed only the original checkout.
Universal goal remains active:9/96 local readers plus Grok.com; remaining platforms,
scalable archives, durable jobs, media and native/live acceptance still unfinished.

## Snapshot-order integration and OpenCode acceptance

PR #261 merged normally at463802887da3c3a1cb8c6a0e8d2e288ef6b63b3f after both
independent reviews approved and all15 current-head CI/native workflows passed.
Merged-main typecheck and full offline suite161/161 passed; log
/private/tmp/archive-order-merged-main.log. Existing-worktree Git inventory showed
no newly registered checkout. No universal-goal completion claim.

OpenCode rebased onto this prerequisite: febe847/07a9376, with one progress-document
append conflict resolved by preserving both checkpoints. Native migration and
retained/offline membership regression a66ddf0 proves correct intermediate-message
order. Controller also reproduced explicit missing databaseName silently selecting
legacy history;00656d5 makes explicit database selection exclusive while preserving
automatic fallback. Actual new RED13/14 before that fix, targeted34/34 and final
full suite175/175 after; typecheck/build/compiled custom DB CLI/diff checks passed.
Log /private/tmp/opencode-exclusive-db-full-final.log.

OpenCode independent task review is running. Current branch has proposed tenth
local-reader coverage but main still has9/96 until this cohort integrates.
Native/live/media verification, other86 registrations after OpenCode, configured
custom source paths, scalable archives, durable jobs and final acceptance remain.

## OpenCode structured-metadata review checkpoint

Independent task review reproduced structured tool metadata.authorization surviving
both opaque SQL JSON/raw and generated tool text. The native tool schema permits
arbitrary metadata, so this was a real serialization boundary defect, not a
plain transcript-string exception. Fix478d9e3 reuses the existing pure archive
credential-field policy before raw/text serialization for SQLite JSON and legacy
records; the shared policy itself is unchanged. Redacted raw cells mark original
bytes not retained; original string/BLOB/base64 copies cannot reintroduce the data.
Ordinary transcript strings, model/agent IDs and token counters remain intact.

Actual RED14/17, then targeted51/51/full178/178; original independent repro now
rawCredentialPersisted:false and normalizedCredentialReturned:false. Typecheck,
build, compiled custom DB CLI and diff checks pass. Independent scoped re-review
APPROVE, no important findings open. Log /private/tmp/opencode-redaction-full-final.log.
Whole-branch security review, PR/CI and integration remain next. This is still
fixture-based history support with media/live/scalable-job work unfinished.

## OpenCode integration and next confirmed fix

PR #262 merged normally at2daee3b651e80a796d2f7bafa96bf65e4ca3980e after
independent task/scoped/final reviews approved, all15 current-head workflows passed,
and no external review threads remained. Merged-main typecheck/fullsuite178/178
passed; log /private/tmp/opencode-merged-main.log. Local-reader coverage is10/96,
plus separate Grok.com sources. Native/live/media boundaries remain unchanged.

A focused independent audit confirmed the same preexisting structured-projection
bypass in WorkBuddy/workbuddy-ai/codebuddy arguments/results (native.ts JSON
serialization), and identified protocol-shaped Grok fallback/encoded-body cases.
The source-order and OpenCode changes did not introduce this defect. Next branch
codex/structured-history-redaction executes2026-12-01-structured-projection-redaction.md
with the existing shared policy, original-string controls and raw-shadow checks.
No existing user archive is silently repaired; prior derived projections need
explicit repair or the later versioned-store migration audit.

## Remaining full-goal acceptance map

| Requirement | Current evidence | Required remaining work |
|---|---|---|
| All registered/native/custom sources |10/96 local reader registrations; separate Grok chat/Bot sources; per-row fixture boundaries | Remaining86 registrations and configured custom-target interfaces; do not equate generic import with native support |
| Native identity/order/raw/metadata | Pinned layouts, real SQLite/WAL and native-schema fixtures; PRs255–262 and independent regressions | Remaining schemas, formats/versions and platform-specific fidelity checks |
| Attachments | Grok Bot chunk/resume/integrity fixtures and immutable files | Ordinary Grok chat and native media extraction where interfaces expose bytes; references are not copied files |
| Uniform manifest/completion/missing fields | Versioned archive.json and per-call errors; source raw provenance | Persist capability/completeness/missing-field/failure state in durable export manifests |
| CLI/MCP and offline queries | Five shared tools, current grants, cursors/bounds and offline fixture acceptance | Long-job execution/status/progress/cancel/recovery and source-specific selectors |
| Pagination/resume/dedup | Bound cursors, stable IDs, snapshot-retain membership, Bot attachment checkpoints | Whole-history snapshot-pinned resumable jobs across calls/restarts, failure retry state |
| Large histories | Explicit32/64MiB and100k guards fail visibly | Streaming/paged sources and scalable store/query paths beyond current caps |
| Secret boundaries and old artifacts | Structured filtering + original-string policy; OpenCode encoded-shadow fix | Current confirmed other-projection fix; explicit legacy-projection repair/migration without data loss |
| Private authorized storage | Project/source grants, private atomic files, no path/cookie extraction, reviewed native snapshots | Preserve invariants through new store/jobs/readers; verify account/profile and platform constraints |
| Single conversation/agent/all scopes | Configured source + bounded inventory pages | Explicit supported selectors and clear unavailable-source/field reporting |
| Verification boundaries | Format/fixture/native/live distinctions, offline suites, review and current-head CI evidence | Source-backed/native acceptance where required; missing live access remains unverified, not passed |

This map is a remaining-work audit, not a completion claim. Future source research
reports are retained under/private/tmp; none changes implemented coverage by itself.

## Structured projection task review checkpoint

Commit eca85466511016603b985d5581e87a3c2441d747 filters structured WorkBuddy-family
arguments/results and Grok HTTP/Bot fallbacks before serialization with the exact
shared clean policy. Bot changed bodies retain only filtered base64 and explicit
originalBytesRetained:false; original string content and unchanged encoding remain.
Regression RED0/5 on original readers, focused28/28 and full183/183 GREEN; typecheck,
build and meaningful compiled CLI/MCP synthetic export/offline-read/persisted-file
smoke passed. Independent task spec/quality/security review APPROVE; report
/private/tmp/structured-projection-task-review.md. Whole-branch review and PR/CI
integration pending. No lint script exists; no lint success claimed.

Independent bounded Hermes audit confirmed a separate preexisting sentinel-object
projection/raw-string bypass and structured SQL metadata shadows; evidence
/private/tmp/hermes-projection-audit.md. Next dedicated fix must establish pinned
field contracts, filter structured values before projection and remove encoded
shadows with explicit redaction markers, while preserving actual plain strings.
Do not apply arbitrary JSON parsing to transcript text or silently rewrite old
archives. Local-reader coverage remains10/96 and full goal remains active.

## Structured projection integration and Hermes contract refinement

PR263 merged normally at94b5c429c2eb9b18a0655b6b3842360ddd6d8499 after final
whole-branch APPROVE, all15 current-head workflows success and no review threads.
Merged-main typecheck and full183/183 passed; /private/tmp/structured-merged-main.log.
Initial sandbox run had20 loopback listen EPERM failures; approved fixture-only
rerun passed. First PR create was not executed due approval-service concurrency;
identical retry succeeded without bypass. No coverage-count increase.

Pinned Hermes native writer confirms api_content is a byte-fidelity ordinary
string, not a structured JSON cell. Canary preservation there is intentional,
not a separate structural leak. Dedicated fix must preserve it, reasoning strings
and escaped literal sentinels. Explicit content sentinel objects, tool_calls,
display_metadata and native JSON sidecars need bounded codecs; contracts saved
in docs/inventory/hermes-structured-field-contracts.md. Current source research
is evidence only, not implementation. Malformed recognized structured encodings
will be replaced with marked placeholders rather than retained opaque unsafe
bytes; cost is loss of original malformed bytes, explicitly reported per field.
No existing archive rewrite, no native producer/live support claim.

## Hermes structured-codec task checkpoint

Implementation508658371761be2066337981823c4487909745b7 applies pinned field codecs
before shared clean/projection, marks changed/malformed fields in _fieldProjections
and preserves ordinary strings/unchanged safe native bytes. Explicit malformed
structure loses original bytes; dynamic credential-looking identity-map keys may
be filtered by shared policy. Original SQL storage type remains provenance.
Focused17/17 and compiled CLI persistence smoke passed; independent task
spec/quality/security review APPROVE with no findings.

Controller final typecheck/full185/185 passed; /private/tmp/hermes-full-verified.log.
Earlier full run had20 sandbox listen EPERM failures, all covered by approved
fixture retry. Another full run had three CLI child failures with ~370s elapsed
despite5/6s timeouts; exact cause not established. Focused6/6 and unchanged-code
full185/185 subsequent checks passed; no speculative test/runtime patch applied.
Whole-branch review, PR/CI and integration remain pending. Reader count10/96,
old-artifact repair, native/live/media and remaining full-goal map still apply.

## Hermes boundary integration and next source

PR264 merged normally at1fcb964cf2ecdcf0010091d3fb210ca2258cd183 after independent
task/final security approvals, all15 current-head workflows passed and no open
review threads. Merged-main typecheck/full185/185 passed; log
/private/tmp/hermes-merged-main.log. Coverage remains10/96.

Next cohort is Goose: pinned first-party Session JSON, legacy JSONL and schema18
SQLite source contracts and first-party native fixtures were already researched.
Source report copied to docs/inventory/goose-native-history-sources.md, not counted
as implemented support. Use explicit operator root/format; do not invoke native
CLI/SessionManager (may migrate/import/chmod/write). Existing serial checkout
branch codex/goose-native-history avoids the previously unresolved worktree tool
request; original Git inventory remains sole checkout. No source credentials or
live history will be read for fixture implementation. Universal goal remains active.

## Goose implementation ready for task review

Commit735cf3fc5058a5e88636ad57c6f0c5ade6e21d4e implements three explicit source
formats, exact schema18, shared configuration policy and native identity/order/raw
provenance. Actual focused38/38, final full196/196, typecheck/build/diff and compiled
all3 CLI/default-stdio/offline query smoke passed; /private/tmp/goose-validation.
No native CLI/live account/model or media copying performed. Exact first-party
fixtures copied with source hashes; synthetic SQLite/tool/media cases are separate.
Independent task review in progress; current main coverage remains10/96 until
integration, proposed branch coverage11/96 only. Missing/duplicate occurrence-ID
limits and parsed/raw (not original bytes) boundary are explicit.

Goose independent task spec/quality/security review APPROVE, no actionable findings;
/private/tmp/goose-native-task-review.md. Whole-branch review and PR/CI next.
Default-only OS temporary alias compatibility regression is included because the
actual default stdio SDK strips TMPDIR; explicit roots remain strict. Shared pure
configuration extraction is byte-equivalent except export keyword, with existing
Hermes17 regressions green. Coverage11 is proposed until actual integration.

## Gemini scale evidence changes next implementation order

Prior goal turn integrated PR263–265 with196/196 merged-main tests. Current clean
base6c35406d25c30f4c40614c6f5f463bcabeb986bb has11/96 local registrations.
Pinned Gemini first-party fixture60f8082 is56434129B (SHA256
78908b3159fd6662d25a0430da9b89d1b041ce5a123839680420b0df5b99af41),1472messages,
largest serializedrecord1283204B and largest content233104B. It proves32MiB native
file rejection, not by itself1MiB normalized-content or64MiB archive rejection.
Do not replace real acceptance with smallfixtures or simply raise aggregatecaps.

Three independent read-only archive-interface designs compared; SQLite chunk
staging/transactional publication chosen, avoiding custom canonical log/tree
complexity. Decision and bounded roadmap in2026-12-01-archive-scale-decision.md.
Start pure bounded JSON token parser/serializer/shared structuralfilter, then
version2 chunk storage/queries/manifests/explicitconversion and actual Gemini
streaming+media integration. Existing v1 remains readable with honest limits.
Current branch codex/archive-json-stream has one implementation writer, controller
docs only; no nativeGemini support or scalability delivery is claimed yet.

## Bounded JSON prerequisite task review checkpoint

Implementation2adee6b142b5345184bce6d12ec8dd670ee5934c adds pure incremental
parse/serialize/clean token streams and exact old credential-policy extraction.
Actual RED missing module then focused8/8/archive19/19/full204/204, compiler/build
and compiled transform smoke passed. Synthetic66000071B input/61000051B output
count/digest matched under48MiB V8 heap; sampledexternal/RSS limitations documented.
Independent spec/quality/security review APPROVE with no remediation findings;
/private/tmp/archive-json-stream-task-review.md. Whole-branch review/PR/CI pending.
This is unused parser prerequisite only: v1/source limits remain and Gemini real
fixture has not been exported. Count remains11/96; scalable storage/query/source
integration and all remaining goal acceptance still required.

## JSON prerequisite integrated; chunk persistence implementation started

PR266 merged normally ata01a1487fb9b191c3b152b4099713bc0f1f895b2 after independent
task/final approvals, all15 latest-head workflows succeeded and no reviewthreads.
Merged-main typecheck/full204/204 passed; archive-json-stream-merged-main.log.

Next codex/archive-chunk-store implements actual boundedprivateSQLite blob stages
and sealed reads in a newv2namespace, leaving existingv1files/readers/tools unchanged.
TextUTF16LE preserves codeunits; rawtokenfingerprints must ignore serialization
chunk/surrogateescape differences. Currentgrantcallback enforcedbeforepull/read/seal;
incomplete stages unreadable, no silent stale-lock takeover. This remains internal
foundation: sourcecatalog/order/membership/manifests/jobs/query/conversion/actual
CLI/MCP/Gemini integration and real54MiB fixture acceptance follow. Coverage11/96
and remaining85registrations/full-goal map unchanged.

## Chunk store task review and fixes

Initialimplementation15b0895 passed220tests but independent taskreview correctly
blocked on readonlySQLite creatingSHM for unknownWAL beforeapproval and missing
namespaceparentfsync. Fix3f1dd4a adds boundedprivate32-page metadata approval, full
streamingcommittedWALchecksum/salt validation (operator64MiBdefaultscanbudget), fixed
formatlayout/payloadbounds, coldWALactualsealedread and unknownsidecarimmutability
regressions. It does not ignoreWAL or copythegrowingDB perrange. Actualsparseprobe
70,889,472logicalbytes allocated131,072bytes.

Directorysync covers wholecapturedv2/source/project/root chain beforesealCOMMIT,
includingfailed-firstcreation retry. ActualRED/GREEN caught missedrootsync and
postcommitfsyncerror leavingsealedrow. Fsyncedentryfailure canleaveunknownzeroDB
requiring explicitrecovery; no silentadoption or generaljobresume claim.
Finalfocused51/51/full228/228, typecheck/build/compiledcrossprincipaltext+rawreopen
passed; logs /private/tmp/archive-chunks-review-*.log. Independent scopedrereview
APPROVE /private/tmp/archive-chunk-store-task-rereview.md. Wholebranchsecurity/PR/CI
remain pending; internalmoduleonly, no sourcecount/scalability/Gemini completion.

Parallelread-only primary research captured Crush9bf5585 and Vibe3.1.5fb7511a
nativeinterfaces in /private/tmp/{crush,vibe}-native-history-source-report.md. Crush
SQLite wrappers differfromlossyflattenedJSON; currentVibe generation/chunk/journal
notlegacyJSONL. No newreaders/native/liveclaims; do notrepeattheseinvestigations.

## Private catalog and existing-source merge checkpoint

Chunk foundation PR267 integrated at c2b46a6; main typecheck/full228 passed. Current
codex/archive-catalog contains initial lifecycle c9451bc and reviewed fixes ece9313
(SQL pretransfer type/size gates and compact bounded recovery). Independent Task1
rereview approved both originally blocking cases; full258/covering67 verified.

Task2 existing-source preparation/copy/delta/snapshot retention/attachment token
inheritance/base rollback is committed3b2eb6c. Final offline full270/covering79,
typecheck/build and compiled update/reopen verified. Independent Task2 review is
running; final amended-source resource acceptance is also running and remains a
gate. First synthetic run verified71,196,045logical metadataB/17kconversations and
full count/tail/hash before/after update under96Mi heap, but predates final decoder/
batch refinement. No final resource success inferred from that earlier run.

Internal module only; native11/96 unchanged, no CLI/MCP/search/conversion/native
Gemini activation. Remaining85registrations and all overall acceptance still apply.
Current durable recovery ledger .superpowers/sdd/2026-12-01-archive-catalog/progress.md;
Task2 review and fresh wholebranch safety review, PR/CI/normalmerge still required.

## Catalog task reviews complete; final safety gate next

Task1 and Task2 initial reviews found real bounded-read/recovery and preparation
failure-baseline defects; fixes ece9313 and1f7d58e passed scoped independent rereviews.
Final full274/274/covering83, typecheck/build/compiled existingupdate smoke verified.
Final scale on3b2eb6c completed71,196,045logicalB/17k and full metadata/blob hashes,
peakheap61,769,520B/maxRSS222,052,352B under96Mi heap. Subsequent prep-failure-only
fix impact assessed by reviewer; no claim scale ran on1f7d58e.

Catalog remains internal/unwired. Fresh wholebranch security and normal PR/CI/
integration are next, not complete. Native11/96 and remaining goal scope unchanged.
