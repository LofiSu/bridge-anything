# Cursor local history sources

## Source evidence

The Cursor reader in `yetone/magpie` revision
`865726e644d110b978af6210dcd726d92670e0ef` describes three distinct
local sources:

- Cursor CLI chat stores at `chats/<cwd-md5>/<agent-id>/store.db` with a
  `meta` row and content-addressed `blobs`. The root blob is a protobuf
  conversation structure. Summary archives name older message blobs.
- Cursor editor's `state.vscdb` has `composerData:` and `bubbleId:` records.
- Project transcripts at `projects/<project>/agent-transcripts/<id>.jsonl` or
  `projects/<project>/agent-transcripts/<id>/<id>.jsonl` contain physical rows
  with `role` and `message.content`. Some rows report errors instead of a
  message. Project transcripts carry no message timestamps.

These observations come from Magpie's independent reader, not a Cursor
published storage contract. Cursor versions and live producer output remain
unverified. Cursor CLI, editor database and project transcript histories can
overlap; a project transcript alone does not establish complete Cursor history.

## Bridge status

`cursor-editor-jsonl` accepts an explicitly configured, authorized
`projects` root. It exports each bounded JSONL file's ordered physical rows,
normalized text, filtered raw rows and source path through the v2 CLI/MCP
catalog. Cursor's `<user_query>` text is selected for the readable user
message; the full row remains in filtered raw. A per-session malformed file
produces a failure and allows later files to continue. Bounded file metadata
and directory identities bind pagination and resume; source files are checked
again while read. Flat and nested copies share one session identity. Divergent
copies produce a conflict fact. External media bytes are not copied, and the archive
reports this and that the transcript source alone omits CLI/editor database history.

This adapter uses synthetic fixtures based on the pinned independent reader.
It has no native producer capture or live Cursor installation verification.

`cursor-cli-sqlite` accepts an explicitly authorized `chats` root. It scans
bounded `chats/<cwd-md5>/<agent-id>/store.db` directories, takes private
WAL-aware database snapshots, reads the hex JSON metadata row and follows
protobuf root and summary archive blob references in physical order. It
preserves parsed message records, filtered metadata and structural blob IDs;
the original protobuf and SQL bytes are not retained. Missing or corrupt
referenced blobs cause a per-session failure. Checkpoints bind to the DB, WAL,
sidecar and directory identities. It does not invoke Cursor or write its
database. External media bytes are not copied, and the result is partial.

The CLI adapter uses synthetic SQLite/protobuf fixtures derived from the
pinned independent reader. No native producer capture or live installation
has been verified. Configure a canonical owner-controlled `chats` root;
the OS temporary-directory symlink alias is rejected. The editor
`state.vscdb` source, cross-source overlap reconciliation and media extraction
remain pending.
