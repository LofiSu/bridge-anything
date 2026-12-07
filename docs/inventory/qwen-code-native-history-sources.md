# Qwen Code local transcripts

Configure an operator-selected Qwen project storage directory as `root` and the absolute native project path as `workspace`.

```json
{
  "qwen": {
    "project": "demo",
    "kind": "qwen-code",
    "root": "/path/to/qwen/project-storage",
    "workspace": "/path/to/workspace"
  }
}
```

Qwen's sanitized storage directory names can collide between workspaces. The reader checks the first record's `cwd` against the configured path and its session ID against the native filename before exporting. Each worktree path can be configured as a separate source. The first 16 KiB must contain the native `cwd` field. Failure facts omit the filename until both bindings have been verified against a complete, unambiguous header. [Qwen project membership](https://github.com/QwenLM/qwen-code/blob/ca374af951e450afe833d8184d50c7aeef759e93/packages/core/src/services/sessionService.ts#L1226-L1249)

The [pinned Qwen Code writer](https://github.com/QwenLM/qwen-code/blob/ca374af951e450afe833d8184d50c7aeef759e93/packages/core/src/services/chatRecordingService.ts) records legacy physical events in `chats/<sessionId>.jsonl`. Bridge uses the native record UUID for refresh and deduplication. Identical repeats share one record. Conflicting repeats produce a failure and retain the first record. The latest inline custom title becomes catalog metadata. Raw records retain native identifiers and timestamps with the catalog's credential filtering. Catalog source membership describes the last imported snapshot of a conversation. A conversation whose entire source file disappears remains available from that snapshot.

Bridge exports canonical base64 in `message.parts[].inlineData` up to 8 MiB per attachment. SHA-256 identifies duplicate payloads within a message. Referenced resources and artifacts remain in filtered raw records and produce missing attachment facts. Managed Session journals use the same path with a distinct header and produce missing history facts. [Managed authority](https://github.com/QwenLM/qwen-code/blob/ca374af951e450afe833d8184d50c7aeef759e93/packages/core/src/managed-runtime/managed-session-authority.ts#L867-L910)

The adapter bounds each transcript to 32 MiB and 20,000 lines, and each inventory to 8,192 directory entries and 128 MiB of eligible transcript data. Starting a job reads up to 16 KiB from each candidate to select the workspace. Resuming rechecks file identities and restores that selection from the private job checkpoint. The resume call opens only the selected page's transcripts. Detected file-identity changes invalidate resume. Synthetic offline fixtures cover workspace collisions, Managed Session markers, stable UUIDs across rewrites, and inline media. Title and artifact sidecars, managed message bodies, hosted storage, active context replay and native installation verification remain pending.
