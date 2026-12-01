# Goose native-history implementation plan

> For agentic workers: use subagent-driven-development for implementation and independent task/final reviews.

Goal: add actual Goose native export-only readers for first-party Session JSON, legacy session JSONL and schema18 SQLite, exposed through existing CLI/MCP/offline archive tools.
Architecture: new goosePage adapter and explicit operator-only gooseFormat selector; default sqlite uses private snapshotDatabase(root,'sessions.db'). File modes read only selected-root artifacts, with bounded private parsing and no native API invocation.
Tech stack: TypeScript, Node22 filesystem/node:sqlite, existing shared ArchiveStore/pagination/snapshot.
Base:1fcb964cf2ecdcf0010091d3fb210ca2258cd183. Branch codex/goose-native-history.
Spec: ../specs/2026-12-01-agent-export-design.md (approved universal export design).
Evidence: docs/inventory/goose-native-history-sources.md; immutable first-party source and fixtures under /private/tmp/goose-source with provenance.json. Pin aaif-goose/goose d7c357e31ae53d389abecc2b1204c61bcfab8dbf.

## Global constraints

- Native/source pins and exact native fixture evidence are distinct from synthetic schema/protocol fixtures and live acceptance. No installed Goose/live account/history/settings/auth/model access. Do not invoke goose CLI/SessionManager/import APIs: reads can migrate/create/chmod/write.
- Explicit configured root and operator-only gooseFormat: 'sqlite' (default), 'session-json', 'legacy-jsonl'. Do not infer paths from config/home, cross-read other formats, auto-fallback missing DB, resolve referenced files/URLs or change source files. Source identity/cursors include format.
- Reuse shared clean before generated JSON text and encoded/raw retention; preserve originally plain transcript strings, including JSON-looking examples. Decode only native declared JSON cells; changed/malformed raw cells cannot retain unsafe original/text/base64 shadow and must mark originalBytesRetained:false. Plain nested function.arguments strings stay strings.
- Keep unknown content parts and visibility/compaction/inference metadata in raw. Do not hide agentVisible/userVisible=false history, replay tools, treat summary as original input, or claim native active-context/UI dedup equivalence. No original SQLite DB/WAL archive copy.
- snapshotDatabase supplies DB/WAL/SHM consistency; use read-only private connection, strict native UTF8/NUL identity, bound SQL and final serialization preflight, finally close/cleanup/cancel. No PRAGMA/source write/migration or arbitrary SQL identifiers from inputs.
- File roots/ancestors/artifacts must reject symlinks, nonregular files, traversal/escape, oversized/changed-during-read inputs. Bound inventory100000/depth16, per conversation/file32MiB, records100000, existing normalized/tool/page caps. No archive/source overlap or permission weakening.
- Native JSON conversation array and legacy line order are authoritative. SQLite messages order created_timestamp,id exactly as pinned exporter; preserve physical id and logical message_id distinctly. No timestamp-only sort or logical-ID dedup that drops real rows. Unknown roles retained with provenance, not silently dropped.
- Derive missing/duplicate message IDs deterministically without collision/drop, annotate derived identities; stable native message IDs preferred. Source snapshot-retain merges must preserve refreshed source order, retained history and membership; edits/missing IDs limitations must be explicit.
- No media download/reference traversal in this cohort. Preserve source media/unknown parts in raw and report attachment-copy unsupported. Native-reader count becomes11/96 only after integration; remaining85 readers/custom sources, media/jobs/scaling/manifests/old-artifact/native-live work still pending.

## Task 1: Three native formats and common export integration

Own new src/archive/goose.ts (optional goose-fields.ts helper), shared pure src/archive/configuration.ts and minimal Hermes classifier extraction/import (policy and config wrapper behavior unchanged), src/archive/native.ts nativeKinds/async guard only, src/archive/export.ts local source option/routing, src/cli.ts source config schema, minimal src/archive/sqlite-snapshot.ts default-temp alias compatibility and focused snapshot regression (explicit root link rejection unchanged), test/goose-export.test.ts plus focused CLI/integration fixtures. Controller owns inventory/coverage/docs/progress. No unrelated readers/store policy refactor.

Interfaces consumed: snapshotDatabase(root,databaseName,options), conversationOffset(binding,cursor), conversationCursor(binding,offset), ConversationPage, ArchiveStore/clean. New public adapter:

```ts
export type GooseFormat = 'sqlite' | 'session-json' | 'legacy-jsonl'
export async function goosePage(root: string, source: string, limit = 5,
  cursor?: string, options: SnapshotOptions & { format?: GooseFormat } = {}): Promise<ConversationPage>
```

LocalExportSource gooseFormat?:GooseFormat; nativeKinds adds 'goose'; synchronous nativeFiles/readNative/run reject async goose. exportPage routes goose to adapter, saves snapshot-retain, same error/attachment result contract. Operator CLI zod accepts only those enum values for gooseFormat; MCP callers cannot select filesystem paths/formats. Default sqlite is exclusive; explicit file modes never probe DB or other files/formats.

- [ ] First add failing native first-party fixture regressions (copy exact two retained fixture bytes to test/fixtures with origin/hash attribution). Native Session JSON has conversation array, Message camelCase metadata/parts and integer created seconds; legacy header then message lines, file stem authoritative session ID. Python extraction has already verified hashes in source report. No native producer execution claimed.
- [ ] Add synthetic schema18 SQLite/WAL regression from pinned DDL (schema_version MAX(version)=18 plus required sessions/messages columns). Unknown/missing schema fails explicitly, no migration; DB uses full session inventory including archived/hidden types. Select known historical fields only, not auxiliary threads/runtime/credential tables. Per-session required data/metadata parsing failures report invalid_source, not fabricated empty success. Missing/optional columns handled explicitly with exact version boundary.
- [ ] Parse Session metadata, ordered content parts, toolRequest/toolResponse envelopes and pairing IDs, thinking/error/system/unknown blocks and full raw metadata. Normalize text and safe structured tool values without guessing arbitrary schemas. Strings stay literal. Preserve original native raw structures after shared filtering, no encoded SQL-cell shadow. Timestamp normalization seconds vs session UTC strings explicit; raw native values/precision retained.
- [ ] Implement stable IDs and provenance: file conversation IDs namespace native ID with source-relative path hash, legacy ID file stem. SQLite session ID exact native bytes, no aliasing. Native message IDs unique use as-is; duplicate IDs get occurrence-qualified derived IDs without overwriting rows; missing IDs use deterministic sanitized-native-value digest plus per-digest occurrence, not timestamp alone or mutable SQLite insertion id. Preserve original IDs/physical row IDs/derived marker. Verify repeat export, middle insertion and retained removal membership.
- [ ] Implement explicit safe file inventory and bounded read with no-follow/fstat identity checks. Prefer focused reusable helper if needed; no unsafe fs.readFile convenience after unchecked paths. Bind cursor to selected root source/format/revision/inventory. Tests cover traversal/symlinks/changed input, stale/cross-format cursors, malformed JSON/schema, SQL TEXT/BLOB invalid identities/NUL, source immutability/WAL cleanup/cancel, limits/errors and grants.
- [ ] Test three formats through ExportService and compiled CLI/MCP/offline list/read/search. Assert raw metadata/media refs retained, no file/URL dereference, source order including unknown roles/compacted invisible rows, correct duplicate/missing IDs, multi-session pagination and shared grants. Credential canaries in declared structures removed from every published artifact, literal transcript controls preserved. Stronger configuration policy for native configuration-shaped session fields must prevent operational credentials from leaking; report exact fields/omissions rather than claim full unfiltered config backup.
- [ ] Observe actual RED before implementation; run focused node --test test/goose-export.test.ts, typecheck, full offline pnpm test once with authorized loopback fixtures, build, compiled CLI/MCP synthetic export + offline smoke and diff checks. No lint script; no models/live sources. Commit only owned implementation/tests. Write report with source/native/synthetic distinctions, actual commands/logs/base/head and remaining limits. No push/PR/merge/controller docs edits.

## Task 2: Independent review and integration

- [ ] Controller updates coverage row/metadata/source-format instructions and precise source/live/media limits after actual implementation. Fresh task spec/quality/security review against diff + fixture provenance; fix important findings with original implementer and focused RED/GREEN, scoped rereview.
- [ ] Fresh final whole-branch review. Verify required local gates, create/attach focused PR, wait current-head required CI/reviews, normal expected-head merge, merged-main typecheck/full tests. Record evidence/coverage11/96 only after integration, then continue full goal.

### Discovered required default stdio compatibility

Compiled default SDK stdio environment strips TMPDIR; on macOS tmpdir() becomes
/tmp system symlink and existing strict directory check refuses all SQLite exports.
Do not count env-adjusted smoke as default support. Preserve actual RED and add
minimal default-only realpath(tmpdir()) before existing strict directory checks.
Explicit temporaryRoot/source symlinks still fail; identity, overlap, source and
cleanup guards unchanged. Test synthetic default TMPDIR alias plus explicit alias
rejection and compiled SDK default stdio export/offline read. Ownership includes
sqlite-snapshot.ts and its focused tests, no wider snapshot refactor.
