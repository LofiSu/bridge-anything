# Native export coverage

The generated registration matrix is available in
[`EXPORT_MATRIX.md`](EXPORT_MATRIX.md), with machine-readable data in
[`EXPORT_MATRIX.json`](EXPORT_MATRIX.json). Run `pnpm export:matrix` to rebuild
it from `docs/inventory/magpie-agents.json` and this document; run
`pnpm export:matrix:check` to fail on stale or incomplete coverage data.

The mainstream synthetic regression scenarios are indexed in
[`EXPORT_REGRESSION_MATRIX.json`](EXPORT_REGRESSION_MATRIX.json). The linked
tests prove offline reader, archive, authorization and MCP/CLI behavior where
listed, but do not claim live installation or account verification. Native
verification remains explicitly pending until it is backed by a recorded local
source capture.

The ongoing delivery sequence is tracked in
[`EXPORT_ITERATION_PLAN.md`](EXPORT_ITERATION_PLAN.md). It defines the evidence
levels, batch gates and next native-local verification pass.

## Portable version 2 projection

`archive_v2_project` writes an owner-scoped snapshot of the current published
catalog revision. It produces a manifest with SHA-256 and byte counts, paged
conversation and message JSONL, HTML-escaped transcript Markdown, failure and
missing facts, separate normalized raw records, and verified attachment copies.
The inventory lists each raw and attachment file with its checksum. Repeating a
request verifies and reuses the existing projection. Publication uses a private
staging directory and atomic rename; output is capped at 8 GiB and one million
raw or attachment files. CLI `call`, stdio MCP and authenticated HTTP MCP share
the tool. These are derived files from the published catalog, so raw records keep
the catalog's redaction and provenance limits; this does not recover original
source bytes. Only published attachment descriptors can yield copied bytes.

Fixture tests cover conversion-derived raw and media, exact JSONL text, checksum
verification, owner authorization and CLI/stdio/HTTP parity. The projection is
available for v2 published sources as they gain producers; it does not establish
native source support for other registered agents.

## Version 2 catalog activation

The explicit `export_v2_run` and `archive_v2_*` CLI/MCP tools now expose a separate
published catalog for configured Pi v3 JSONL sources. A call processes at most ten
files, checkpoints its position and owner resume token, and publishes only after
the inventory is complete. Published list, record metadata, text/raw fragments,
search, status and failure/missing facts remain queryable offline. The same tools
are available through CLI `call`, stdio MCP and authenticated HTTP MCP. V2 source
discovery is paged and the full serialized MCP result is bounded to 256 KiB. Existing
v1 `export_run` and `archive_*` tools and archive files remain separate.

The current v2 producer uses the existing Pi reader, with a stricter 1 MiB limit
per file, 512 projected messages per file, 256 files and 64 MiB per inventory. It holds one bounded conversation
at a time and fingerprints the inventory before checkpoint/resume. Raw JSON is
parsed, normalized and credential-filtered; it is not a byte-for-byte copy of
the source file. Attachment bytes are not extracted, so the producer emits an
explicit missing-capability fact and publishes `partial`. Invalid Pi files emit
failure facts for malformed conversation content and invalid UTF-8 bytes that
the legacy reader would otherwise replace. Unsafe paths and inventory or
per-file size limits reject the run before a job starts; they produce no
per-file failure facts or partial publication. This is fixture-verified Pi support, not a live installation test
or support for the other registered agents. A 900,004-unit synthetic Pi message
was exported and read in 55 text pages with a matching full UTF-16 hash under a
96 MiB V8 heap cap; this does not establish the 64 MiB inventory memory ceiling.

The explicit `gemini-cli` v2 source reads operator-selected `.json` and `.jsonl`
Gemini CLI chat roots. It replays native `$set`, `$patch`, `orderIds`, and
`$rewindTo` records in physical event order, publishes active messages, and
seals the physical event stream separately as raw provenance. Inline media in
declared message parts is copied to the private attachment store; `fileData`
URIs are recorded as references and never fetched. The bounded scanner admits
native `session-<timestamp>-<id>.json[l]` files at the selected chats root and
sanitized subagent files one directory below it. It skips unrelated JSON before
reading it, rejects symlinks in every configured root component, and rejects
changed source files. Use a canonical root path if an OS temporary-directory
alias is a symlink. JSONL is preferred when a migration leaves
both formats for the same project and session. A pinned first-party 56 MB legacy
fixture yielded 1,472 messages under a 96 MiB V8 heap cap, with matching text
and raw page hashes. This is fixture verification, not a live Gemini installation
test. Invalid or skipped events and unavailable external media produce explicit
facts; publication can be `partial`.

## Explicit version 1 archive conversion

`export_v2_convert` reads an existing, configured version 1 archive and publishes
it under the exact same derived project/source identity in the v2 catalog. It
checkpoints one legacy conversation at a time and refuses a changed source
fingerprint on resume. Conversion does not change v1 files or the default v1
tools, and it refuses to replace an already published v2 source. Parsed v1 raw
records are cleaned and sealed again; their original byte representation is
unavailable, so a missing-raw-provenance fact and `partial` status are explicit.
Known latest-source membership, including a known empty set, and unknown legacy
membership remain distinct.

Existing v1 attachment descriptors are retained only after the original private
file has been read, size/hash checked and copied to an immutable v2-owned file.
Missing or unsafe files produce failure/missing facts and no published descriptor.
Conversion limits one attachment to 64 MiB and one raw record to 16 MiB; the
underlying v1 archive remains capped at 64 MiB. A synthetic 8,099,982-unit
legacy archive converted and its nine message hashes were read over 252 pages
under a 96 MiB V8 heap cap. This is validated legacy-file conversion, not proof
that original source bytes or live native attachments were captured. The v2
attachment bytes are stored offline. `archive_v2_attachment` reads base64 pages
of an attachment only after checking its conversation and message membership in
the current published revision. The owner, source, revision, descriptor and
offset are bound to a compact page cursor. The first page in a service process
verifies the full SHA-256; subsequent pages read only the requested range while
the private file's inode, size and timestamps remain unchanged. A new CLI
process verifies again, so many separate CLI page calls still repeat disk I/O.
For a complete CLI download, `attachment-download <config> <principal>
<json-request> > file` verifies the whole published attachment before writing
its raw bytes to stdout in one process. The request names project, source,
conversation, message and attachment index; it cannot name an archive path.

Default v2 cutover, larger streaming Pi files, original
JSON byte provenance and the remaining platform sources remain work under the
universal export goal.

This inventory tracks export separately from MCP messaging and task execution.
The local native-reader batches implement eleven registered targets through
verified format families, with offline fixtures based on upstream schemas. Live installations and attachment extraction
are not verified. The remaining registrations are unfinished work.

### Cline local sources

Explicit `cline-classic` and `cline-sdk` source kinds use the v2 catalog. Classic
reads `tasks/<id>/ui_messages.json`, retains the API conversation history as a
separate raw view, and uses `state/taskHistory.json` for optional titles. SDK
reads the version 1 session manifest, ordered messages, and optional compaction
sidecar. Both preserve parsed, normalized native records in the bounded raw catalog;
JSON whitespace and equivalent number spellings such as `1e2` may change. Values
that JavaScript JSON parsing would change semantically, including negative zero,
are rejected with a failure fact and partial publication. Both sources copy
embedded image or file bytes into the archive attachment store. Referenced file
paths are metadata only and are never opened. Malformed sessions produce failure
facts; unavailable referenced media produces a missing capability fact and a
partial publication. Inventory fingerprints bind checkpoints and resume tokens.

Support is verified with synthetic fixtures and a pinned official SDK fixture;
live Cline installations and cloud sessions are not verified. Each source file
is limited to 8 MiB, an inventory to 64 MiB and 768 files, and an inventory to
256 sessions. These limits and unsafe links reject the run before publication.

Configured sources are authorized by project, have bounded paged export with
safe per-file error reports, and share CLI/stdio/HTTP tools. Portable views
include conversation Markdown, normalized JSONL and redacted original parsed
records. Native IDs remain in raw metadata; archive IDs distinguish source files to
separate reverts and subagent histories. WorkBuddy-family identity is file-based
even when a native session ID arrives later; a missing native ID is explicitly
marked as derived. Source and archive trees cannot overlap. All native records
are retained; text is projected in file order, not replayed as an active branch. Credentials inside transcript strings are not
removed automatically. No new chats are sent and source files are never written.

Limits: 32 MiB per native file, 64 MiB per source snapshot, 100,000 messages per
conversation, ten files per export call, 256 KiB tool text page. Source or archive
changes invalidate cursors. Writer lock recovery is manual. Root is trusted
against malicious same-OS-user mutation. Attachments, scalable storage and
export-job lifecycle/cancellation are still required by the overall goal.

## Complete-source ordering and retained history

Successful full local conversations use ordered snapshot retention: latest source
messages appear in native order, followed by previously archived messages absent
from that source snapshot. The optional `sourceMessageIds` field records current
membership/order in archive.json; it is derived by the store, not accepted as a
caller claim. Retained records are not deleted or presented as current source
history. Markdown separates them; JSONL/tool reads/search carry `inLatestSource`,
and list/read summaries provide source/retained counts. No unbounded ID array is
included in tool pages. Old archives without membership remain readable.

Internal delta saves retain existing upsert/union behavior and invalidate stale
membership. Remote sources keep that behavior until complete assembly is proven.
Attachment reconciliation is unchanged: unchanged records can retain references;
edited records do not automatically inherit obsolete files. This does not recover
past record revisions or attachment lineage. Storage size and job limits remain.

## Native format provenance

- Pi v3: [SessionHeader, SessionMessageEntry and SessionInfoEntry](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/session-manager.ts), inspected blob `96dc95d3710e292169e016a8590fd689668c29a9`. Other versions fail explicitly.
- Codex: [JSONL recorder](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/recorder.rs), inspected blob `0ef24f0b66c03587fc01df2aa526b50b6c19979a`; [RolloutLine and RolloutItem](https://github.com/openai/codex/blob/main/codex-rs/history/src/lib.rs). Reads session_meta and response_item message payloads; all event records are preserved in raw. Compressed rollouts are not handled.
- Claude Code: official SDK [session storage and transcript reader](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/sessions.py), inspected blob `6caae8dd202247a46d2d1ff0e61bb6b3764c435c`. Reads JSONL user/assistant records by UUID, sessionId and message.content, retaining parentUuid and tool structure in raw.

### Qoder and WorkBuddy families

Pinned Magpie revision: `95fe12464144898126db2056c5ad7963696ef122`.

- [Qoder/Qoder CN layout and shared Claude schema](https://github.com/yetone/magpie/blob/95fe12464144898126db2056c5ad7963696ef122/internal/sessions/qoder.go), blob `66ef34cfd8c94d41bcaa170dca6e93dcba0dd320`; versioned 1.1.89 fixture under `internal/sessions/testdata/qoder-1.1.89/`, inspected blob `beed8104c1bc0baeb770634195899f18614453f5`.
- [WorkBuddy, WorkBuddy AI and CodeBuddy shared storage](https://github.com/yetone/magpie/blob/95fe12464144898126db2056c5ad7963696ef122/internal/sessions/workbuddy.go), blob `ade29091b1b3031f5d3417b92d02d48d7e1c06b4`; [tool/message projection](https://github.com/yetone/magpie/blob/95fe12464144898126db2056c5ad7963696ef122/internal/sessions/transcript_workbuddy.go), blob `a210fd7871a26b50cb6baf34482e9308a165eac4`.

WorkBuddy-family readers retain full context and raw provider usage; they do not
apply a UI's context filtering. User-selected custom titles take precedence over
AI titles. Text normalization keeps the newest append-only item version; all raw
versions remain. SDK item IDs are scoped by record type so a call and result can
share a native ID without overwriting one another. Tool results that contain
arbitrary JSON remain readable, rather than being treated as text blocks and lost.

Magpie's `HasTranscript` currently names only 21 source IDs. Its unified CLI/MCP
session interface does not prove support for all 96 registered targets. These
five rows are based on explicit schemas/fixtures; other rows remain pending.

## Per-registration status

| Registered agent | Native source reader | Verification |
|---|---|---|
| `claude` | Explicit v2 physical JSONL source for main and nested subagent transcripts, normalized raw/text and supported inline base64 media | Pinned official SDK reader with synthetic fixtures plus native-local Claude Code 2.1.325 capture of one JSONL session (1 conversation, 15 messages); external media, active branch replay and SessionStore source pending |
| `claudeDesktop` | Pending source interface investigation | Not verified |
| `claudeScience` | Pending source interface investigation | Not verified |
| `codex` | Explicit v2 dated rollout JSONL physical event catalog with normalized raw, text, inline image/audio data URL bytes, paged resume and per-file failures for oversized rollouts; v1 reader remains available | Pinned first-party schema plus native-local Codex CLI 0.164.0 capture of one rollout (1 conversation, 650 messages); compressed rollouts, active replay and external media pending |
| `gemini` | Explicit Gemini CLI legacy JSON and JSONL v2 replay, raw event and inline media export | Pinned first-party fixture and synthetic replay; live installation pending |
| `agy` | Pending source interface investigation | Not verified |
| `dim` | Pending source interface investigation | Not verified |
| `antigravity` | Pending source interface investigation | Not verified |
| `opencode` | `opencode`: legacy JSON, V1/embedded V2/split V2 SQLite history and bounded event-log replay for the 1.19.0 schema | Pinned first-party serializer/schema fixtures plus native-local OpenCode 1.19.0 capture of one event-log conversation with two messages; account/credential/session-share tables are excluded, unsupported event variants and media remain pending |
| `openChamber` | Pending source interface investigation | Not verified |
| `mimocode` | Pending source interface investigation | Not verified |
| `deveco` | Pending source interface investigation | Not verified |
| `pi` | Local v3 session JSONL text/raw reader | Native-schema fixture plus native-local Pi 1.4.0 capture of one session (1 conversation, 6 messages); attachments remain an explicit missing capability |
| `stepcode` | Pending source interface investigation | Not verified |
| `mothx` | Pending source interface investigation | Not verified |
| `penguin` | Pending source interface investigation | Not verified |
| `aside` | Pending source interface investigation | Not verified |
| `omo` | Pending source interface investigation | Not verified |
| `primeAgent` | Pending source interface investigation | Not verified |
| `mu` | Pending source interface investigation | Not verified |
| `goose` | Explicit Session JSON and legacy JSONL v2 catalog; schema18 SQLite v1 history | Pinned first-party JSON/legacy fixtures, synthetic SQLite/WAL and v2 CLI/MCP; v2 SQLite/live/media copy pending |
| `cursor` | Explicit project transcript JSONL, CLI SQLite and editor `state.vscdb` v2 sources: physical rows, archived CLI references, ordered editor bubbles, filtered raw | Pinned independent Magpie reader with synthetic fixtures; cross-source reconciliation, live producer and media bytes pending |
| `cursorLocal` | Pending source interface investigation | Not verified |
| `zed` | Pending source interface investigation | Not verified |
| `vscode` | Pending source interface investigation | Not verified |
| `vscodeInsidersAgent` | Pending source interface investigation | Not verified |
| `vscodium` | Pending source interface investigation | Not verified |
| `zooCode` | Pending source interface investigation | Not verified |
| `copilotJetBrains` | Pending source interface investigation | Not verified |
| `air` | Pending source interface investigation | Not verified |
| `airIDE` | Pending source interface investigation | Not verified |
| `copilot` | Explicit workspace-scoped `copilot-cli` v2 linked event journals, active history with physical raw records, inline and content-addressed user blob attachments | Pinned official event schema and synthetic offline fixtures; hosted/IDE sources and native installation acceptance pending |
| `crush` | Explicit saved `session show --json` source (`crush-show-json`) and authorized `crush.db` snapshot source (`crush-sqlite-snapshot`): sessions, messages, parts, filtered raw and embedded binary bytes | Pinned first-party schema with synthetic SQLite tests; native producer capture, live database consistency and external media bytes pending |
| `dsh` | Pending source interface investigation | Not verified |
| `dsbot` | Pending source interface investigation | Not verified |
| `reasonix` | Pending source interface investigation | Not verified |
| `commandCode` | Pending source interface investigation | Not verified |
| `fx` | Pending source interface investigation | Not verified |
| `omp` | Explicit Oh My Pi v19 v3 physical JSONL journal v2 export, including title slot, messages, summaries and normalized raw | Pinned first-party schema and source-derived synthetic tests; native producer capture, older versions, blob bytes, side questions and active branch projection pending |
| `devin` | Pending source interface investigation | Not verified |
| `hermes` | `hermes`: SQLite physical ALL history, selected metadata and raw rows | Pinned native-schema SQLite/WAL fixtures; live/media pending |
| `morph` | Pending source interface investigation | Not verified |
| `kimi` | Explicit `kimi-code` v2 wire 1.5 source: session index, state metadata, main/subagent physical events, normalized raw/text, confined `blobref` and inline media bytes | Pinned first-party storage/wire schema and synthetic CLI/MCP fixtures; live installation, legacy migrations, active branch replay, imported-session sidecars and external media pending |
| `qwen` | Explicit `qwen-code` v2 workspace-scoped legacy physical JSONL, native UUIDs and titles, filtered raw records and inline base64 attachments. [Source boundaries](inventory/qwen-code-native-history-sources.md) | Pinned first-party schema and synthetic offline fixtures. Managed and hosted history, native installation, metadata sidecars and external attachment bytes pending |
| `muse` | Pending source interface investigation | Not verified |
| `empryo` | Pending source interface investigation | Not verified |
| `nanobot` | Pending source interface investigation | Not verified |
| `miniq` | Pending source interface investigation | Not verified |
| `paimon` | Pending source interface investigation | Not verified |
| `ante` | Pending source interface investigation | Not verified |
| `astrbot` | Pending source interface investigation | Not verified |
| `qwenpaw` | Pending source interface investigation | Not verified |
| `openClaw` | Pending source interface investigation | Not verified |
| `jcode` | Pending source interface investigation | Not verified |
| `vibe` | Explicit legacy Vibe 2.x folder source (`vibe-legacy-folder`): `meta.json`, ordered `messages.jsonl`, filtered raw, inline and confined session image bytes | Pinned v3.2.1 legacy importer schema with synthetic fixtures; current Unified sessions, producer capture, artifacts/resources and live acceptance pending |
| `bub` | Pending source interface investigation | Not verified |
| `miniMax` | Pending source interface investigation | Not verified |
| `droid` | Pending source interface investigation | Not verified |
| `cline` | Explicit local classic and SDK v2 source kinds; ordered messages, raw history and embedded attachments | Synthetic fixtures and pinned official SDK fixture; live and cloud pending |
| `qoder` | `qoder`: local Claude-family transcript JSONL reader | Pinned 1.1.89 schema fixture; live/attachments pending |
| `qoderCN` | `qoder-cn`: local Claude-family transcript JSONL reader | Pinned 1.1.89 schema fixture; live/attachments pending |
| `grok` | Explicit Grok Build `grok-build` v2 source: summary, physical update stream, separate chat cache, text projections and filtered raw | Pinned first-party storage source with synthetic fixtures and CLI/MCP; native producer capture, attachment bytes and current-view replay pending |
| `kigi` | Pending source interface investigation | Not verified |
| `grokApp` | Explicit Grok App v0.2.51 index and local session journal v2 source (`grok-app-local`) | Pinned first-party storage schema with synthetic fixtures; no native producer capture, live installation or media copy |

| `zcode` | Pending source interface investigation | Not verified |
| `workbuddy` | `workbuddy`: local SDK-item JSONL reader | Pinned shared-schema fixture; live/attachments pending |
| `workbuddyAI` | `workbuddy-ai`: local SDK-item JSONL reader | Pinned shared-schema fixture; live/attachments pending |
| `codebuddy` | `codebuddy`: local SDK-item JSONL reader | Pinned shared-schema fixture; live/attachments pending |
| `pencil` | Pending source interface investigation | Not verified |
| `piDesktop` | Pending source interface investigation | Not verified |
| `paseo` | Pending source interface investigation | Not verified |
| `openPencil` | Pending source interface investigation | Not verified |
| `openBot` | Pending source interface investigation | Not verified |
| `craftAgents` | Pending source interface investigation | Not verified |
| `obsidian` | Pending source interface investigation | Not verified |
| `tuanjieCowork` | Pending source interface investigation | Not verified |
| `newMax` | Pending source interface investigation | Not verified |
| `liveAgent` | Pending source interface investigation | Not verified |
| `raycast` | Pending source interface investigation | Not verified |
| `kiroCrew` | Pending source interface investigation | Not verified |
| `t3code` | Pending source interface investigation | Not verified |
| `orca` | Pending source interface investigation | Not verified |
| `openMausBot` | Pending source interface investigation | Not verified |
| `avibe` | Pending source interface investigation | Not verified |
| `kun` | Pending source interface investigation | Not verified |
| `nowledgeMem` | Pending source interface investigation | Not verified |
| `hanako` | Pending source interface investigation | Not verified |
| `atomcode` | Pending source interface investigation | Not verified |
| `ocr` | Pending source interface investigation | Not verified |
| `snow` | Pending source interface investigation | Not verified |
| `alma` | Pending source interface investigation | Not verified |
| `shelley` | Pending source interface investigation | Not verified |
| `cindy` | Pending source interface investigation | Not verified |
| `aionui` | Pending source interface investigation | Not verified |
| `cherryStudio` | Pending source interface investigation | Not verified |
| `lody` | Pending source interface investigation | Not verified |

A pending row is unfinished work, not evidence of an unavailable platform interface.

## Kimi Code local wire source

Configure `kind: "kimi-code"` with an explicitly authorized Kimi Code data root
(`$KIMI_CODE_HOME`, normally `~/.kimi-code`). The v2 producer reads only
`session_index.jsonl`, each session's `state.json`, and main/subagent
`agents/<id>/wire.jsonl` plus that agent's `blobs/<sha256>` files. It does not
invoke `kimi export`, inspect credentials or logs, or fetch external media.
Physical wire 1.5 records are retained as normalized, credential-filtered raw;
known user, text, tool-call and tool-result events get text projections. The
catalog does not claim to reconstruct Kimi's active context after branch
switches, clears, undo or compaction. Unknown wire versions produce a per-agent
failure and partial publication. Missing external media produces a missing fact.
All source files are fingerprinted before checkpoint/resume; changed input
refuses a mixed publication. A wire file is capped at 32 MiB, a blob at 8 MiB,
and one inventory's index/state/wire files at 128 MiB, 512 agents and 8,192
directory entries. Unreferenced blobs are listed but not read; referenced
blobs are verified by name digest and cached within a 32 MiB batch budget.
An oversized referenced blob leaves its message text intact and emits a missing
attachment fact. A batch stops after 512 MiB of uncached blob reads.

The schema is pinned to first-party `MoonshotAI/kimi-code` commit
`c2dcfe7280189f02561ee1f488958d3681ec792c`; details are in
[inventory/kimi-code-native-history-sources.md](inventory/kimi-code-native-history-sources.md).
Synthetic fixture tests cover main/subagent journals, metadata, owned blob
bytes, CLI/stdio MCP offline reads, resume conflict and unsupported version.
No live native producer capture or imported-session sidecar test was performed.

## Grok.com online sources (distinct from Grok Build/App registrations)

| Source kind | Implemented | Verification | Remaining |
|---|---|---|---|
| `grok-chat` | Fixed-origin HTTPS conversation pages, response-node discovery, batched response reads, metadata/raw archive and offline queries | Protocol fixtures and shared MCP integration | Live account; ordinary-chat attachment download interface |
| `grok-bot` | Cookie/Origin WebSocket handshake, read-only correlated RPC, roster and transcript pagination, base64 bodies, exact sequence ordering, metadata/raw archive, Bot attachment ranges | Real local WebSocket fixtures, archive links, cancellation/resume and integrity tests | Live account and payload variants not in fixtures |

Reference protocol: [grok-export-tool](https://github.com/LofiSu/grok-export-tool/blob/main/grok-bot-export.py), inspected blob `259f86bd9f507761a5fd8dd41b7e80f7acb98696`.
These sources do not establish Grok Build CLI or Grok App native-history support;
their per-registration rows remain pending.

Grok requires an explicit cookie environment variable and account/profile label.
No browser stores are read. Only HTTPS grok.com and WSS grok.com/ws/bot/ are used;
HTTP redirects and non-read endpoints are rejected. HTTP failures and RPC error
bodies are not returned as raw diagnostics. Caller authorization is checked before
credential access. Archive queries require no credentials or network.

Histories have an aggregate upstream-record cap of 8 MiB before decoding/copying,
and at most 10,000 response/entry records. Bot transcripts have at most 1,000 pages.
Attachments use 4 MiB chunks, a 2 GiB maximum, private checkpoint files, remote
prefix revalidation and immutable content-addressed publication. Per-RPC timeout
is 15 seconds; attachment-enabled Bot calls use caller cancellation rather than
an overall history deadline. Background jobs remain unfinished. Archive file and
source-size limits also remain; no current limit is presented as full-goal completion.

## Oh My Pi physical journal source

Configure `omp` with an explicitly authorized sessions directory. The v2
producer reads bounded `.jsonl` files beneath that root and accepts v3 session
headers, with or without the current 256-byte title slot. It retains every
physical record in cleaned raw, projects ordered message, custom, compaction
and branch-summary entries, and treats `pythonExecution` and `fileMention` as
their own native roles. The fixed title slot is authoritative when present;
historical title-change entries remain in raw. File paths, blob references and
side artifacts are historical data, never paths followed by the reader.
Missing copied media is reported as an archive fact. Source bytes bind resume and re-export; changed
files stop publication. The read is limited to 256 files, 64 MiB aggregate,
8 MiB per file and 512 projected records per conversation. Larger sessions
fail explicitly; they are not represented as complete history.

The schema and title-slot behavior were checked against pinned first-party
Oh My Pi v19.2.1 source at `b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac`;
the local fixtures are synthetic examples derived from that schema. No native
producer capture or installed OMP history was verified. Older session versions,
external blob bytes, `btw-history` side questions, and a computed active-branch
or provider-replay view remain unsupported. The v2 projection is labeled
physical history and must not be described as OMP's current active transcript.

## SQLite source snapshot prerequisite

The internal snapshotDatabase helper prepares a coherent private DB+WAL copy for
the Hermes reader and future OpenCode readers. The helper alone does not establish
platform support; the Hermes source kind adds the ninth local registration.

Actual SQLite fixtures retain uncheckpointed WAL commits, detect changed source
files, retry boundedly, and prove source bytes/directory entries remain unchanged.
Only the configured database and its fixed -wal companion are copied; -shm is not
copied and native SQLite APIs are never invoked. A fixed -journal companion is
checked and conservatively treated as busy, even if it is a persistent leftover.
No journal recovery, repair, migration or native permission change is attempted.

Defaults: 8 GiB combined copy cap, three attempts, 64 KiB asynchronous chunks.
Callers can cancel, observe byte-count progress and explicitly dispose snapshots.
Private snapshots have generated 0700 directories and 0600 copied files. Linux
uses a held directory/procfs anchor; outputs on every platform are opened before
progress callbacks, then writes use those handles. Directory identities are
rechecked before return. Non-Linux temporary parents must be trusted against
concurrent rename during output creation; this remains within the existing
same-OS-user trust boundary. Cleanup refuses replacement directories instead of
removing unrelated files; moved private artifacts require operator cleanup.

Snapshots currently have process-local lifetime. Durable export jobs must pin
and recover them across pages/restarts before claiming long-export completion.
The later database readers must query private copies read-only and preserve
physical rows, source view flags, schema versions and ordering as described in
docs/inventory/native-history-schemas.md.

## Hermes native SQLite source

`hermes` reads fixed `state.db` under an explicitly configured profile root. It
queries only private snapshots, never native migrations or source SQLite handles.
Pinned DDL and configuration-writer evidence is in
[inventory/native-history-schemas.md](inventory/native-history-schemas.md).
Required columns are probed; unknown schema fails. Native session identities use
strict UTF-8 byte validation and bytewise foreign-key matching; NUL/invalid UTF-8
identities fail explicitly instead of aliasing another conversation. Selected history columns retain
roles, tools/reasoning/replay data, display flags, binary display identity, lineage,
usage and costs. Auxiliary credential, policy, runtime and routing tables are not
exported; endpoints and operational configuration references are omitted/redacted.

This is physical ALL history ordered by integer messages.id, including inactive
and compacted rows. It is not DISPLAY/ACTIVE replay or UI deduplication. Epoch
seconds and fractions remain in raw; normalized ISO dates have millisecond precision.
Explicit NUL-prefixed JSON TEXT content and pinned native JSON sidecars use bounded
field codecs before structural filtering and text/raw serialization. Ordinary
content, api_content and reasoning strings remain transcript text, including
JSON-looking examples and escaped literal sentinels. display_metadata supports its
native at-most-two-layer object encoding; other JSON sidecars decode once.

Recognized malformed structured encodings are replaced with marked placeholders,
without retaining original opaque/base64 bytes. raw._fieldProjections records
originalBytesRetained:false and a bounded reason per affected field; _storageTypes
still describes the original SQL storage class. When filtering changes valid
structured data, exported raw retains a safe representation and marks original
bytes not retained. This intentionally narrows the earlier malformed-byte fidelity
promise; per-field provenance distinguishes redaction and invalid encoding. Safe
unchanged structured encodings preserve their bytes. Selected ordinary TEXT keeps
embedded NULs; ordinary invalid UTF-8/BLOB transcript content and binary
display_identity retain original base64 bytes/storage types in both raw record
collections. Configuration is separately filtered and cannot use opaque bytes to
bypass redaction. See [field contracts](inventory/hermes-structured-field-contracts.md). model_config is parsed before structural credential cleanup;
malformed values are replaced rather than exported as opaque strings. Existing
archive credential-key filtering still applies, and transcript strings may contain
user-provided secrets. No attachments or arbitrary referenced paths are read.

Actual SQLite/WAL fixtures verify source immutability, insertion ordering, multiple
sessions, cursor revision/source binding, repeat export dedup, authorization,
cancellation/cleanup, limits and CLI configuration. No installed native/live
history was accessed. Limits: 100,000 sessions, 100,000 messages and 32 MiB
retained data per conversation; SQL preflight uses a conservative serialization
budget, so some smaller source rows can also report source_limit_exceeded.
Per-session errors preserve healthy sessions and advance the inspected cursor.
Archive field and 64 MiB source limits also apply.
Changed source invalidates cursors; snapshots are not pinned across calls/restarts.
Durable jobs, scalable archives, media extraction and native/live verification
remain unfinished requirements of the full goal.

## OpenCode native storage layouts

`opencode` uses an explicit root and optional operator-only databaseName basename.
Automatic mode probes opencode.db, then legacy storage/session, message and part
subtrees only when the default DB is missing. An explicitly selected missing DB,
unsafe path, corrupt DB or unsupported schema fails without switching sources.
No native migrations, broad home scan or auth/config stores are invoked.

Current split V2, embedded V2 and V1 SQLite readers query private DB/WAL snapshots.
V2 IDs take precedence; V1-only sessions supplement until migration phase completed,
then V1 is ignored. Split parts ordered by ordinal precede inline content. V2
messages use seq; V1 uses time_created/id; historical JSON uses lexical native
keys. Physical columns/locators provide identity; raw parsed data and unknown
part/visibility/compaction/tool/reasoning fields retain provenance. Structured
metadata is filtered before tool-text and raw serialization. When credential-key
redaction changes a SQL JSON cell, exported raw uses the filtered value and marks
originalBytesRetained:false; no unfiltered string/base64 copy remains. Ordinary
transcript strings remain unchanged. Other SQLite TEXT/BLOB values preserve bytes
and native identity handling rejects invalid encodings explicitly.
Old JSON never supplements an existing recognized DB. First-party pins and exact
blobs are in inventory/native-history-schemas.md, including the historical writer.

Complete successful conversations use ordered snapshot retention: source membership
flags distinguish latest native projection from previously archived missing rows.
Actual native V1-to-V2 synthetic-message insertion and subsequent removal are tested
through persisted offline archive queries. Malformed/oversized sessions report
errors while healthy records and page progress survive. Limits are100k sessions,
messages and parts; conservative32MiB conversation budget, shared64MiB archive
and1MiB message caps still apply. Source changes invalidate cursors; snapshots
are not pinned across pages/restarts. No installed native/live acceptance or media
extraction is claimed, and OpenCode support does not imply support for its forks.

## Goose native sources

The v2 `export_v2_run` source accepts explicit `gooseFormat: "session-json"`
or `"legacy-jsonl"` under the operator-selected Goose directory. It inventories
at most 256 files and 64 MiB, hashes their exact source bytes, checkpoints by
file and refuses changed inventory on resume. Native message array or line order,
metadata, text/tool projections and credential-filtered parsed raw records are
published to the offline v2 catalog. The exporter never invokes Goose or follows
paths mentioned inside records. Malformed files produce failure facts. Embedded
and referenced media are not copied; the archive records a missing-attachment
fact and publishes partial. First-party fixed JSON/JSONL fixtures, synthetic
corruption/resume cases and CLI/stdio MCP reads verify this path. SQLite schema18
remains on the v1 export path pending a dedicated v2 snapshot producer. No live
Goose installation or native exporter capture was tested.

Configure kind:goose with an explicit directory root and operator-only gooseFormat:
`sqlite` (default), `session-json` or `legacy-jsonl`. SQLite reads fixed sessions.db
from private WAL-aware snapshots; no fallback to other formats when it is missing.
File modes inventory only their selected extension under the granted directory,
rejecting linked roots/ancestors/artifacts. MCP callers cannot supply roots/formats.
Source/format/revision-bound cursors, project grants and private archive publication
use the common export service. Source files, native CLI and SessionManager/import
APIs are never invoked or modified; native convenience reads may migrate/write.

SQLite supports only exact schema18 with the complete pinned historical-column
projection. Other versions/missing columns fail, rather than guessed migration.
All sessions are included regardless of archive/type/UI visibility. Message order
is created_timestamp,id as in the pinned native exporter; file array/line order
is authoritative. Unknown roles, tool pairing, visibility/compaction metadata,
unknown parts and embedded media/reference payloads remain in parsed raw. Image,
document and external resource bytes are not copied into attachment files or
dereferenced. Text/tool projections do not claim active-context or UI equivalence.

Native conversation IDs remain in provenance; file IDs also include relative-path
hashes. Unique native message IDs are preferred. Missing IDs use sanitized-value
digests plus per-digest occurrence; duplicate native IDs receive occurrence-based
derived IDs. Native physical SQLite row IDs are separately preserved. Repeated
snapshots and middle inserts do not discard messages. Edits without native IDs or
changes among indistinguishable duplicate occurrences cannot be perfectly matched;
old projections are retained with latest-source membership, not silently replaced
or falsely called current source history.

Native declared JSON cells are parsed and structurally filtered before derived
text and raw retention. Raw contains parsed projections, marks original bytes not
retained, and never claims byte-exact SQL/JSON backup. Malformed structured cells
report invalid_source, with no opaque original/base64 bypass. Configuration-shaped
extension_data/recipe/user_recipe_values/model_config/container use the same pure
operational credential policy as Hermes; malformed non-object configuration is
replaced. Ordinary transcript/API argument strings retain literal user text and
can contain user-provided secrets. No universal plaintext secret detector is
claimed. Original DB/WAL, auxiliary threads/runtime/credential tables are excluded.

Pinned first-party source/fixture provenance and native-read side effects are in
[inventory/goose-native-history-sources.md](inventory/goose-native-history-sources.md)
and test/fixtures/goose/PROVENANCE.md. Exact copied first-party JSON/legacy test
inputs are distinct from synthetic schema/WAL/tool/media/corruption fixtures and
from actual native-exporter/live captures (not performed). All three formats have
compiled CLI/default-environment stdio MCP export and offline list/read/search
fixture acceptance. The shared SQLite snapshot default resolves the OS temporary
directory alias before strict checks; explicit temporary/source links remain
rejected. No TMPDIR fixture override is required for default stdio MCP on macOS.

Limits include32MiB per file/conversation,100000 inventory entries/messages, depth16,
common source64MiB/tool256KiB caps and snapshot limits. Inventory stress beyond
these guards, durable jobs, scalable storage, complete manifests, media extraction,
old-artifact repair and native/live acceptance remain unfinished goal work.
## Grok App local v2 source

Configure an explicitly selected Grok App data root with `kind: "grok-app-local"`.
The reader inspects only `sessions_index.json` and indexed
`sessions/<id>/messages.json` files. It includes archived sessions, preserves
physical message order and normalized raw records, and uses source byte hashes
for resume. Attachment cards remain metadata: their paths are never opened,
and an unavailable-media fact is recorded. An indexed session whose journal
has not been created yet produces a per-session failure and checkpoint. The
Grok App Session API exposes
only a short preview and is not used. Native store APIs are also not invoked
because their corruption recovery can rename source files.

The schema is pinned to RongleCat/grok-app v0.2.51 commit
`de91d29f6b026500ddf2f5632063dad8364132e4`, `store.rs` blob
`c41bf61e17a46e56d8aa36cff0ba00661d92297c`. Tests use synthetic files
matching that first-party schema. There is no captured native producer fixture,
live installation verification, or attachment copy. This source does not
cover Grok Build CLI history or grok.com account history.

## Grok Build local history

Configure `kind: "grok-build"` with an explicitly authorized Grok home root.
The v2 adapter reads `sessions/<cwd-bucket>/<session-id>/summary.json`, the
authoritative `updates.jsonl`, and optional `chat_history.jsonl` cache. It
does not call Grok Build's native loader, which can rebuild the cache and
create a quarantine file while reading. The cwd bucket remains part of the
archived identity. Physical updates stay ordered raw events; recognized ACP
text chunks also become searchable text. Malformed lines and missing update
streams are explicit facts. The cache is not appended as another conversation.

Source evidence is pinned to `xai-org/grok-build` commit
`2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8` (`session/export.rs`,
`session/storage/mod.rs`, `session/storage/jsonl/mod.rs`, and
`session/persistence.rs`). Tests use source-derived synthetic sessions and
shared CLI/MCP calls. A native producer capture and live installation have
not been verified. Attachment bytes, replayed current view after rewinds,
other Grok Build versions, and historical envelope variants beyond tested
rows remain pending. Raw records are parsed and credential-field filtered,
not byte-exact source backups.

## Vibe legacy physical sessions

Configure `kind: "vibe-legacy-folder"` with an explicitly authorized private
session-log root. The v2 reader scans only `session_*` directories containing
`meta.json` and `messages.jsonl`, retaining physical line order including
system rows, deterministic IDs for rows without a native ID, filtered raw
records and supported inline or session-local image bytes. The shared
CLI/MCP job and offline catalog provide pagination, resume and source-change
rejection. External or escaping image references and resources are reported
as missing, not fetched. The source root and session directories must be
owner-controlled and private.

The legacy importer schema is pinned to `mistralai/mistral-vibe` commit
`0634fdb8368ad71b1f52597c2ad82339f5163d87` (v3.2.1). Synthetic
fixtures exercise the adapter; no native producer capture or live client
acceptance was performed. Current Unified sessions under `unified/`, artifacts,
resource bytes, 1.x single-JSON sessions
and other schema versions remain unverified. Raw free text can contain secrets
and must be granted only to trusted readers. See
[Vibe source investigation](inventory/vibe-native-history-source.md).

## Crush saved session JSON

Configure `kind: "crush-show-json"` with an explicitly authorized directory
containing saved `session show ID --json` files. Bridge reads the files only;
it never runs the Crush CLI or opens Crush's live database. Session UUIDs,
ordered message IDs, roles, timestamps, text/reasoning/tool projections and
filtered structured raw are retained. Identical UUID snapshots are deduplicated;
divergent snapshots keep file-specific identity and report a conflict. Media URLs
remain references, and unavailable bytes are reported. The v2 receipt is
partial because Crush's JSON converter omits native SQLite fields, binary
data, provider signatures and some part types.

The schema follows `charmbracelet/crush` commit
`9bf5585070072fd68c29a7935ee1df0a2598ed10`, especially
`internal/cmd/session.go`'s `sessionShowMeta`, `sessionShowMessage` and
`sessionShowPart`. Tests are source-derived synthetic exports, not a captured
native producer output. Native `crush.db` and WAL history need a separate,
consistent, operator-authorized SQLite snapshot reader; the saved JSON source
does not establish complete Crush history coverage.

## Crush SQLite physical snapshot

Configure `kind: "crush-sqlite-snapshot"` with an explicitly authorized
directory containing `crush.db`. Bridge copies the database and any WAL into a
private temporary directory and reads only the copy. It does not invoke Crush
or run database migrations. The export preserves session and message metadata,
ordered part JSON, text and tool projections, filtered structured raw, and
embedded `binary` part bytes. `tool_result.data` and external image URLs are
recorded as missing media;
Bridge does not fetch them. Invalid session rows are reported independently.
Pagination checkpoints bind to a snapshot fingerprint and reject changed source
bytes on resume. Equal-second message order uses SQLite rowid as a deterministic
tie breaker; Crush's own query does not specify this tie order.

The adapter follows `charmbracelet/crush` commit
`9bf5585070072fd68c29a7935ee1df0a2598ed10` and has synthetic SQLite
fixtures, not a captured producer database. A database and WAL copied during
active writes may be inconsistent; the operator should provide a consistent,
private snapshot in an owner-controlled private directory. Raw provider
signatures and opaque non-JSON tool inputs are redacted; free-text content can
still contain secrets and should only be granted to trusted readers. File
history in Crush's separate `files` table, provider
replay fidelity, producer captures, and other schema versions remain unverified.
