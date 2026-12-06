# Claude Code local history source

The source layout and transcript fields are pinned to the official Claude
Agent SDK Python session reader, blob
`6caae8dd202247a46d2d1ff0e61bb6b3764c435c`. Main sessions are JSONL files
under `projects/<project>/<session-uuid>.jsonl`; subagent records may be nested
under `<session-uuid>/subagents/**/agent-<id>.jsonl`. Physical rows include
`type`, `uuid`, `parentUuid`, `sessionId`, timestamps and message blocks. The
SDK reconstructs an active branch by following `parentUuid`, with special
handling for parallel tool results and compaction. Bridge archives physical
rows in file order and retains branch links in filtered raw records; its
readable view is not an active-branch replay.

Configure `kind: "claude"` with an explicitly authorized, canonical and
owner-controlled `projects` directory. The v2 CLI/MCP adapter inventories
bounded main and subagent JSONL files, fingerprints exact bytes for resume,
and publishes ordered rows, normalized raw records, text, supported inline
base64 image/document bytes and an available subagent `.meta.json` sidecar.
It never follows referenced paths or invokes
Claude. The archive reports unavailable external media and missing history
views. Normalized raw JSON omits inline media bytes and filters structured
credential fields; it is not a byte-exact copy. Free transcript text may
contain secrets and remains available only to authorized readers.

Limits: 32 MiB per file, 64 MiB total inventory, 256 files, 8,192 directory
entries across the scan, 10,000 lines per file, 8 MiB per inline media item
and 128 inline items per message. Unsafe
paths, links and inventory limits reject the run; malformed files produce
per-file failure facts while later files continue. Offline tests use synthetic
fixtures following the pinned SDK schema. No native producer capture, live
installation test, external referenced media copy, active-branch replay or
SessionStore-backed source is claimed.
