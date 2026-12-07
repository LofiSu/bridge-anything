# Kimi Code native history source inventory

Inspected first-party `MoonshotAI/kimi-code` commit
`c2dcfe7280189f02561ee1f488958d3681ec792c`.

- [Session guide](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/docs/en/guides/sessions.md) and [data locations](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/docs/en/configuration/data-locations.md): `$KIMI_CODE_HOME/session_index.jsonl` identifies sessions; each `sessions/<workspaceId>/<sessionId>/state.json` carries metadata. `agents/main/wire.jsonl` and `agents/<subagentId>/wire.jsonl` carry the physical history. `KIMI_CODE_HOME` can relocate the root.
- [Wire record contract](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/packages/agent-core-v2/src/wire/record.ts): JSONL records have `type` and optional `time`; the first metadata record declares protocol and minimum reader versions.
- [Wire event types](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/packages/agent-core-v2/src/wire/human.ts): conversation events include `context.append_message`, `context.append_loop_event`, compaction, clear and undo. The [first-party recovery guide](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/packages/agent-core-v2/src/agent/fullCompaction/context-recovery-footer.md) identifies `content.part`, tool calls and results in loop events, plus media blob references.
- [Blob serving path](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/apps/vis/server/src/routes/blobs.ts): a `blobref:<mime>;<sha256>` reference resolves to that agent's `blobs/<sha256>` file. The archive adapter must check the digest and never fetch arbitrary remote URLs.

Native export must inventory every authorized session and agent journal, preserve the physical event stream as normalized raw, project text and tool events without claiming active-branch equivalence, and copy only verified blobs confined to the session. Do not invoke `kimi export`: it creates a ZIP and includes diagnostic logs. The source scan must exclude credentials, global logs and project files.

This inventory is source research, not a supported producer or live verification.
