# Qwen Code local transcripts

The [pinned Qwen Code writer](https://github.com/QwenLM/qwen-code/blob/ca374af951e450afe833d8184d50c7aeef759e93/packages/core/src/services/chatRecordingService.ts) writes physical events to `chats/<sessionId>.jsonl` inside project storage. Bridge uses the operator-selected project storage directory as the source root. Raw records retain native IDs and timestamps with the catalog's credential filtering.

Bridge exports canonical base64 in `message.parts[].inlineData` up to 8 MiB per attachment. SHA-256 identifies duplicate payloads within a message. File and resource references remain archive facts and are not dereferenced.

The initial adapter covers local physical history. Title and artifact sidecars, hosted storage, active context replay and native installation verification remain pending.
