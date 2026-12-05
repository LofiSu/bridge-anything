# Vibe native history source investigation

Source: `mistralai/mistral-vibe` main at commit
`0634fdb8368ad71b1f52597c2ad82339f5163d87` (v3.2.1), inspected
2026-12-06. These findings identify an implementation target, not verified
Bridge export support.

## Physical source and identity

`vibe/core/session/session_index.py` defines the legacy `meta.json` and `messages.jsonl`
inside each saved session directory. `.session_index.json` is a rebuilt cache;
`meta.json` is the source of truth for listing metadata. The index projects
`session_id`, working directory, origin directory, parent session, title,
start/end/bump/pin times and an updated time. Directory name is a lookup aid,
not the session identity. An archive adapter should read the physical files
from an explicitly selected root, not call Vibe's index because reconciliation
writes the cache.

`vibe/core/session/session_loader.py` parses each nonempty JSONL line as a
message object, validates it as `LLMMessage`, and omits `system` rows from its
load projection. Physical export should retain `system` rows in filtered raw
with a clear projection fact. A zero-byte transcript is valid only when
`meta.json` says `total_messages: 0`; malformed JSON or a non-object line is
invalid. The loader's current-view read order is file order.

The v2+ import boundary is also stated in
`docs/adr/0006-local-sessions.md`: historical folders use `meta.json` plus
`messages.jsonl`; 1.x single-JSON sessions are unsupported by that importer.
The current v3 Unified session store is a separate source under `unified/`;
`vibe/app_server/_legacy_import.py` treats these folders as legacy input.
Bridge's legacy-folder adapter does not cover Unified history.

## Unified v3 source boundary

The same pinned source defines a separate physical store. In
`vibe/app_server/_unified_scheduled_loops.py`, `unified_session_dir` places a
session at `<storage_root>/unified/<session_id>`. The target runtime writes
`target/session.json` there (`_runtime_host_port.py` and
`_target_session_store.py`). The app server separately owns `meta.json` and
append-only `tool-calls.jsonl` (`_session_data_store.py`). Subagents can have
their own `unified/child-<hex>/` directory without `meta.json`, according to
`_storage_usage/attribution.py`; they must not silently become independent
top-level conversations.

The persisted public history is **not** `messages.jsonl`. The first-party
resume characterization test (`tests/e2e/agent_loop_characterization/test_resume.py`)
reads the latest `generations/<generation>/manifest.json`, then each
`projection_state.chunks[]` value from `chunks/<hash>.json`. Those JSON arrays
contain typed history entries, including `message` and `effect` records.
The manifest also names runtime state, a checkpoint and a recovery journal;
reading only projection chunks could omit committed records after the snapshot.
The complete runtime schema is included in the same pinned Vibe checkout at
`harness/runtimes/python/python/mistralai_vibe_local_harness/vibe/_storage.py`.
`CurrentPointerV1` names the published generation, snapshot sequence and
manifest SHA-256. `GenerationManifestV1` names the projection document and a
recovery journal whose first sequence is exactly the snapshot sequence plus
one. `StoredFileV1.chunks` is an ordered list of pooled transcript chunks;
the document's path and digest describe its envelope. `ProjectionStateV1`
contains the public snapshot and session API facts. Journal records can carry
`projection_advanced` or `projection_delta`; delta operations append, replace
or remove an entry, replace the envelope, or replace the full entry list.
The runtime's public projection (`_projection.py`) writes `createdAt` as Unix
milliseconds and native tool activity as `effect` entries. Settled effects
carry searchable text in `state.outputText`, or in text blocks of
`state.output.content` when the direct field is absent. Entry IDs remain the
identity across removals; archive IDs should not add physical position to a
unique native ID.

The runtime's `_read_journal` accepts only newline-terminated records,
validates each record SHA-256, requires contiguous sequences and checks the
generation layout's previous-record digest chain. It ignores an incomplete
trailing line. A Bridge reader must match these rules and replay projection
records before claiming a complete current conversation. The manifest and
each referenced document also have SHA-256 checks; path values are confined
to file names by the runtime schema. This source is available locally, so a
first-party capture and focused fixture can verify an adapter without
guessing at the journal format.

`docs/adr/0022-session-store-as-an-append-only-log.md` defines another layout
that `CURRENT` identifies with `layout: "log"` and format minor 12. It has
`logs/<first-sequence>-<log-id>.jsonl`, checkpoint documents in `documents/`
and history chunks in `chunks/`. The latest checkpoint plus subsequent valid
journal records determines current history. Sequence and per-record digest
validation are required; an incomplete final line is not a committed record.
The pinned release accepts this layout as a reader, while its writer still
uses the generation layout. Bridge must dispatch on `CURRENT`, preserve a
consistent snapshot, and report unknown or inconsistent layouts as failures
instead of guessing from files left on disk.

**Implementation status:** Bridge has separate first-pass
`vibe-unified-generation` and `vibe-unified-log` adapters for the two public
projection layouts. The log adapter reads the newest plain log's newest
checkpoint and replays the committed tail. Both adapters' tests use synthetic
files based on this pinned schema; no native producer capture has verified
either adapter. They report attachments as missing and publish partial
archives. The log reader skips digest-invalid torn lines as the native reader
does and reports them as missing history in the archive. They do not yet export
the app server's separate `tool-calls.jsonl`
facts or child-session history. Duplicate native entry IDs cause a per-session
failure because the catalog cannot give them stable distinct identities.
The existing `vibe-legacy-folder` kind covers only the legacy `session_*`
folders described above. These kinds do not yet establish full Vibe coverage.

## Confirmed model and attachment shapes

`vibe/core/config/models.py` sets `session_prefix` to `session` and resolves
the default `save_dir` from `SESSION_LOG_DIR`; `vibe/core/paths/_vibe_home.py`
defines it under the Vibe home at `logs/session`. The operator may override
the save directory, so the adapter should require an explicit root instead
of assuming the default path.

`vibe/core/types.py` declares `LLMMessage` roles `system`, `user`,
`assistant`, and `tool`; content and reasoning content are strings after
Vibe's validator, while older input may contain text part arrays. Records
can also carry `message_id`, `reasoning_message_id`, `tool_calls`, tool
results, image references, user display content, resources, manual shell
context and compaction boundaries. Missing message IDs are filled randomly
by Vibe's validation, so Bridge must derive deterministic IDs from source
position rather than call the loader.

An `ImageAttachment` has `alias`, `mime_type` and either a `source` object
with `kind: file` and `path`, or `kind: inline` and base64 `data`. Older
transcripts may use flat `path` or `data` fields. `image_snapshot.py`
persists file images under the session's `attachments/` directory using a
SHA-1 name plus extension, or keeps bytes inline when no session directory
is available. File paths in a message are references, not authority: an
adapter must confine them to the selected session's attachments directory
and verify the bytes before archiving. External or escaping paths should
produce missing-attachment facts.

## Adapter boundary to verify before implementation

- Verify a captured producer transcript and metadata across CLI, Desktop and
  ACP clients; the first-party schemas alone establish shape, not live
  compatibility.
- Preserve physical line order, structured metadata and filtered original
  message objects; decide how `system` rows appear in the offline catalog.
- Inspect artifact and resource storage before claiming their bytes. Do not
  fetch URLs or follow arbitrary paths in messages.
- Use a private, explicitly authorized root; do not invoke Vibe's loader,
  index reconciliation, importer, or recovery APIs that may write state.
- Obtain a native producer capture, or label synthetic fixtures and live
  coverage as unverified.
