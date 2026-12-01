# Native source evidence for the next export adapters

This is implementation evidence, not delivered-platform coverage. All investigations
were read-only against public code/fixtures; no user histories, credentials, consent
settings or live models were accessed. Root consolidated independent source findings.

## Hermes

Native pin: NousResearch/hermes-agent `0651cd79dcefefe28acf874d144755edb4bebf51`.

- Schema: `persistence/sqlite/_schema_ddl.py`, blob `69bc62670db7e24dd1dc6ff01dcfab8cc2bdcc39`.
- Message contract: `persistence/conversation/messages.py`, blob `af66c70d0d1d288e15c837a75026a4154900d646`.
- Encoding/read logic: `persistence/sqlite/conversation/_store/messages.py`, blob `ecf609528dbae432826d0bb299002b98b4de02a1`.
- Pinned Magpie fixture: `internal/sessions/transcript_hermes_test.go`, blob `dfca05de291492c6e8dbea2dc45fffbf28d10fc9`; generated SQLite schema-v31, based on a real store. Supporting readers `hermes.go` and `transcript_hermes.go` at Magpie `95fe12464144898126db2056c5ad7963696ef122`.

Canonical store is `<profile-home>/state.db` with WAL/SHM, not rescue JSONL.
`HERMES_HOME` overrides; named profiles normally use `profiles/<name>/state.db`.
Sessions use text `sessions.id`; messages use integer insertion `messages.id`.
Order by physical ID, not timestamps; timestamp is epoch seconds with fractions.
Nullable message_uid/tool-call UID fields are additional logical identity.

Content may be plain text/null or NUL-prefixed `\x00json:` JSON, including an escaped
literal string beginning with the same prefix. The native reader preserves malformed
sentinel text; the archive adapter must distinguish that native behavior from its
fail-closed policy for recognized malformed structured encodings. See
[exact field contracts](hermes-structured-field-contracts.md). Roles are not a fixed SQL enum. Keep tool_calls/tool_call_id, reasoning,
api_content and display flags. Session metadata includes title, parent_session_id,
profile, routing, model configuration, transcript revision and cost/usage fields.

ACTIVE, DISPLAY and ALL are different views. Export physical rows and their flags
without falsely labeling that projection the deduplicated display transcript.
Compaction, rewinds, hidden/model-only rows and parent/child compression lineage
require explicit provenance. Do not use native session APIs that migrate/repair.
Native inputs may be in `cache/documents/native-inputs/<sha256>/<name>` with path,
size/hash references; never read arbitrary referenced files or remote URLs.

### Hermes configuration boundary

Follow-up inspection at the same first-party pin found that standard writers
avoid raw runtime API keys, but storage accepts arbitrary model_config JSON.
`agent/agent_init.py` builds safe initial keys; `tui_gateway/agent_factory.py`
merges pre-existing values, so historical/plugin fields survive. The insert in
`persistence/sqlite/conversation/_store/worker_lifecycle.py` and update in
`persistence/sqlite/conversation/_store/sessions.py` serialize supplied JSON
without intrinsic export redaction. Native serialization is not sanitization.

`agent/credential_persistence.py` and `gateway/session_policy.py` provide a
configuration-only structural classifier: normalize camelCase, hyphens and dots;
redact credential keys plus env/header containers and operational credential
references. Keep token usage/limits and branch/delegate/reset lineage. Parse the
model_config cell before classification; malformed/non-object JSON must be
omitted with a warning instead of exporting its opaque text. Metadata endpoint
URLs may contain userinfo/query credentials and can be omitted. Transcript text,
tool arguments/results and replay data remain authorized history; this does not
promise to remove secrets users placed inside transcript strings. Select history
rows only, never auxiliary credential/policy tables or the database itself.

## OpenCode

Native pin: anomalyco/opencode `e673ccdcf519ad396e622a603781fe15d5ebd224`.

- Schema: `packages/core/src/session/sql.ts`, blob `8684925220d9edeecdb066ca1b2d82afe4f46359`.
- History hydration: `packages/core/src/session/history.ts`, blob `8fa523245d6a753b0f0599ac31a2f8e63c7b3148`.
- Split-part migration: `packages/core/src/database/migration/20261029002625_session_part.ts`, blob `cdc56e9618fcf7f67426dcac98083a8dfb2ba704`.
- Message types: `packages/schema/src/session-message.ts`, blob `ce19d11071e9d57aa4008eb220baab28f043faac`.
- Root: `packages/util/src/global-roots.ts`, blob `a9324e4987d1b5c118d1cb4a082b8ab0bb721c6f`; DB selection `packages/cli/src/database-path.ts`, blob `958449c3eb9e80a88ddc599b48b5b3fcc8bed85d`.

Four layouts need detection: legacy storage/session + message + part JSON files;
V1 SQLite session/message/part; embedded V2 session_v2/session_message; current V2
adds session_part keyed by (message_id,ordinal). In split V2, assistant content is
ordered split parts followed by inline data.content, not either/or.

Root defaults to XDG data home/opencode (or ~/.local/share/opencode), DB usually
opencode.db; OPENCODE_DB and channel-specific names can differ. In-memory history
is not a filesystem source. Do not combine stale JSON after SQLite migration.
During V1-to-V2 migration prefer V2 IDs and supplement V1-only IDs; after kv migration
phase completed, ignore V1 tables. Probe actual schemas without invoking migrations.

V2 messages order by seq, not timestamp or ID. V1 orders by time_created/id, with
parts by native ID. Times are Unix milliseconds. Physical columns hold authoritative
IDs even when JSON omits them. V2 parts may lack native IDs: preserve ordinal and
clearly derive IDs. Keep all native message/part types, synthetic/ignored flags,
provider/native metadata, tool lifecycle/results and compaction; do not export a
context/replay API as full history. Current media can use media:<sha256> references
into blob/blob_ref tables; preserve these, never fetch arbitrary referenced URLs.

Magpie's bounded traces lose large bodies and rows; they are not a full exporter.
Pinned fixtures include legacy testdata/opencode/storage and constructed V2 tables
in internal/sessions/transcript_opencode_test.go, blob `05cd8590ec4fbc9b5f5f4a6232e465b2c5c1f97b`.

### OpenCode legacy JSON first-party pin

The current pin no longer contains the old JSON storage writer. Historical
first-party pin `dac73572e0ecf708d2968bb981e3fe65743dfbda` (2026-01-21) supplies:

- `packages/opencode/src/storage/storage.ts`, blob `18f2d67e7ac0334b3d3f140a5b5f367fa70b231f`.
- `packages/opencode/src/session/index.ts`, blob `b81a21a57bee0c8f6d48ee6b73a9866aa6bb0810`.
- `packages/opencode/src/session/message-v2.ts`, blob `08e6cf0bc763619672c457c1ea40cf7213406f8a`.

Storage root is Global.Path.data/storage. The writer serializes keys as JSON:
session/<projectID>/<sessionID>.json, message/<sessionID>/<messageID>.json and
part/<messageID>/<partID>.json. Storage.list sorts lexical paths. MessageV2.stream
walks message keys descending and Session.messages reverses that result, yielding
full-message ID/key ascending order; parts explicitly sort by part.id. Do not
substitute V1 SQLite's time_created/id ordering for this legacy behavior.
Native state initialization performs migrations/writes and must not be invoked.
This historical serializer evidence is separate from the current SQLite pin;
it is not native/live acceptance or a promise to cover pre-migration layouts
such as storage/session/info without an additional explicit reader.

## Kimi

Two source families must remain distinct.

Python first-party pin: MoonshotAI/kimi-cli `9ab1286b8fe4e6bcd116949a27ce5e0ac3389c82`.

- `src/kimi_cli/session.py`, blob `722ada07525091e60847292e486ab5d4aad99242`.
- `src/kimi_cli/soul/context.py`, blob `864935d9dc1ceb7b5e5a1bc1166ecbb6c1e8eb9b`.
- `src/kimi_cli/wire/file.py`, blob `64a54cde2530a310a86e2fc13e5f731e8b5b90f3`; wire types blob `80190d99f24a7c595ffc72056b1c359796810723`.
- `packages/kosong/src/kosong/message.py`, blob `a658f36992e31e655d346d110e1ad2bae4f436ea`.

Python root is KIMI_SHARE_DIR or ~/.kimi, sessions/<workdir-md5>/<session-id>/.
context.jsonl is current context with _system_prompt/_checkpoint/_usage records;
it is rewritten/rotated on compaction/revert, not a complete historical transcript.
wire.jsonl uses optional protocol metadata then {timestamp: epoch-second float,
message:{type:PascalCase,payload}}. User/tool content can be string/list/null;
normal context messages lack IDs/timestamps. Wire tools have argument fragments,
and interrupted turns may lack TurnEnd. Subagents have separate directories.
Native convenience find/list APIs mutate via migration; read files directly.

Newer Kimi Code evidence is pinned Magpie, not the Python serializer:
internal/sessions/kimi.go blob `32617a33760144462e7a21443bc5a52c74d6ee93`;
transcript_kimi.go blob `b85054288cca53d7c3644e47bb19e984b6883450`;
kimi_work.go blob `59d26424968b78ac3d118f3ee34b6d77329476a8`.

Newer root is KIMI_CODE_HOME or ~/.kimi-code, with
sessions/<workdir-slug>/<session-folder>/agents/<agent>/wire.jsonl and session
state.json. The folder is authoritative session ID, state may omit it. Epoch-ms
time is distinct from Python seconds. Events are flat turn.prompt/turn.steer and
context.append_loop_event event content.part/tool.call/tool.result. Timed
context.append_message/agent.message.appended duplicate loop events; untimed
migrated append_message records still need rendering. Preserve forks/inherited
context separately; do not deduplicate across sessions. Event uuid/turnId/stepUuid
can supply native identity, otherwise derive by stable file position, not time.

Fixtures are under Magpie internal/sessions/testdata/kimi-code-sessions, including
v1.0 migrated, v1.4 subagent/cancel and v1.5 missing-agent-ID cases. Both context
and wire need provenance; do not concatenate them as though independent messages.
Attachment caches/paths and newer first-party serializer evidence need more work.

## Read-only SQLite snapshot requirement

Hermes/OpenCode use WAL. Opening native APIs can migrate, repair or change files;
read-only SQLite may still create/update SHM coordination files. Copying only a
.db or using immutable=1 can omit committed WAL history.

A local Node 22.23.4 experiment on 2026-12-01 created an uncheckpointed WAL table:
normal read-only query returned its row; immutable=1 failed with no such table.
This proves immutable mode is not an acceptable live-WAL shortcut in this runtime.
Implement a coherent private copy of DB plus WAL, verify source identities/stats
before/after copying, retry changing sources, and query the private copy read-only.
Never checkpoint or repair the source. Pinning the snapshot across a long export
belongs to the durable export-job lifecycle, not a claim that each live read is a
single global historical snapshot.
