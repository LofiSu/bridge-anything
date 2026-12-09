# Copilot CLI native history contract

The explicit `copilot-cli` v2 producer accepts a selected session-state `root`
and absolute `workspace`. Synthetic fixtures cover linked journal traversal,
rewinds, workspace isolation and offline attachment reads. A process-boundary
fixture exports and resumes through separate CLI calls, deletes the source, then
queries text and physical raw history through stdio MCP. A native text-only
writer smoke test is recorded below; broader native acceptance remains pending.

## Pinned first-party evidence

The official SDK repository at commit
`06209c9b22e4a1620cc81a5eab5e5e5497277551` documents runtime persistence under
`~/.copilot/session-state/` and publishes its generated event schema:

- [Session persistence](https://github.com/github/copilot-sdk/blob/06209c9b22e4a1620cc81a5eab5e5e5497277551/docs/features/session-persistence.md)
- [Generated event definitions](https://github.com/github/copilot-sdk/blob/06209c9b22e4a1620cc81a5eab5e5e5497277551/nodejs/src/generated/session-events.ts)

These definitions are schema evidence, not an independently captured installation
fixture or a guarantee that every historical CLI release uses the same format.

## Journal history

The current head is `events.jsonl`. Optional rotation creates `events.N.jsonl`
archives. A `session.journal_link` carries `data.previousFile`, `data.sessionId`
and a checkpoint format `data.version`. Only reachable predecessors belong to
the historical chain; orphan numbered files must not be imported automatically.
The head contains replay checkpoint events marked `checkpoint: true`, which must
not be counted again as original history. Deleted predecessors terminate history;
malformed data remains an error. Missing history must remain explicit in Bridge.

The importer must validate predecessor basenames, session identity, cycles,
segment count and total bytes before following links. No source-provided path
may authorize reading another session or arbitrary file. The inventory and all
selected segment identities must bind checkpoint/resume and publication.

## Records and projections

Each event has `id`, `type`, `timestamp`, `parentId`, `data`, and optional
`agentId`, `occurredAt`, `checkpoint`, `ephemeral`. `session.start.data` includes
`sessionId` and optional `context.cwd`. An explicit source workspace must be
checked against trusted session metadata before publishing content.

`user.message.data.content` and `assistant.message.data.content` hold text;
logical message IDs and physical event IDs are distinct. Preserve agent identity
and physical provenance instead of merging interleaved subagents implicitly.
`tool.execution_start` and `tool.execution_complete` retain tool call IDs and
arguments/results. Completion results distinguish concise `content` from
`detailedContent`, structured content and binary results.

`session.snapshot_rewind.data.eventIds`, when present, identifies removed events
explicitly, retaining interleaved events not listed. Without that list,
`upToEventId` is the first removed event and the later suffix is removed.
Physical raw history and the active conversation projection need separate views.

## Binary data

Blob attachments may contain inline `data` or an `assetId` pointing to a
`session.binary_asset` record. That record declares `assetId`, `byteLength`,
base64 `data`, `mimeType` and a binary type. Validate base64, decoded length and
content hash before sealing bytes. Resolve references within the authorized
session only. `omittedReason` is an explicit missing-byte fact, not an empty file.
Path, directory and GitHub reference attachments must not trigger filesystem or
network reads. Tool result binary variants require the same validation.

## Next implementation acceptance

Use the approved shared catalog producer architecture. Exercise single and linked
journals, checkpoint duplication, selective and suffix rewind, subagent
interleaving, inline and content-addressed media, malformed/missing/cyclic links,
changed inventories, workspace isolation and CLI/MCP parity. Run independent
code/security review and required checks before integration. Hosted sessions,
IDE history and live replay remain separate acceptance work.

## Native writer smoke test, 2026-12-09

The official macOS arm64 Copilot `v1.0.123` release archive was checked against
its published SHA-256 list:
`0336aa28b5e8b7be070deeb7b6f56e483346aa8a0bca1a624386456669fc00ff`.
It ran with separate `COPILOT_HOME`, `COPILOT_CACHE_HOME` and workspace directories,
disabled built-in MCPs, telemetry, custom instructions, account session sync and
auto-update. A loopback OpenAI-compatible fixed-response server supplied the
completion through the documented BYOK environment settings. No account login,
user history or paid model was used.

The native process exited 0 and wrote a 12-event `events.jsonl`, SHA-256
`b0fa656524561165cc58d39840cd0119aa698db2d818c97482c6f088b54df076`.
Bridge CLI `export_v2_run` published one conversation and 12 records with zero
failures/missing facts; CLI `archive_v2_search` found the exact native assistant
response. This establishes the current native writer's single-journal text path.
Rotation, rewind, attachments, subagents and account/hosted behavior remain
fixture-only or pending native acceptance. The generated log is a local test
artifact, not a committed fixture; the portable automated regression above uses
synthetic schema-based records.

The same native release also wrote an attached 67-byte PNG as a `file` attachment
with `assetId`, backed by `session.binary_asset`. Initial export reported missing
media because only blob/image/audio/resource descriptors were admitted. The
producer now admits `file` only when it has a session-local asset reference,
retaining the existing size/hash/MIME checks; it never reads `path`. Re-export
published all 13 records with zero failures/missing facts. Offline attachment
read matched all 67 original bytes, SHA-256
`98802e492190c479e125758890e4c973262f83c5030d779fc5d1604d52b5101a`.
The rotation threshold was set to 1,024 bytes, but this short native run did not
rotate; it provides no native rotation acceptance evidence.

Current bounds are 512 sessions, 8,192 directory entries, 128 MiB per inventory,
32 MiB per journal, 64 linked segments and 20,000 events per session. Binary
attachment bytes are limited to 8 MiB each. User and tool inline/base64 and content-addressed binary results are copied;
external references and omitted bytes produce missing facts. Verified asset
decodes are cached within a session, with a 64 MiB decode budget and at most
1,024 references examined per event. Source
files are never modified. Unreachable numbered journals are not imported.
