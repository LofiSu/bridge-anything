# Native export coverage

This inventory tracks export separately from MCP messaging and task execution.
The local native-reader batch implements the three formats below with offline
fixtures based on upstream schemas. Live installations and attachment extraction
are not verified. The remaining registrations are unfinished work.

Configured sources are authorized by project, have bounded paged export with
safe per-file error reports, and share CLI/stdio/HTTP tools. Portable views
include conversation Markdown, normalized JSONL and redacted original parsed
records. Native IDs remain in raw metadata; archive IDs additionally include a stable
relative-file hash to distinguish reverts and subagent histories. Source and
archive trees cannot overlap. All native records are retained; text is projected in file order, not
replayed as an active branch. Credentials inside transcript strings are not
removed automatically. No new chats are sent and source files are never written.

Limits: 32 MiB per native file, 64 MiB per source snapshot, 100,000 messages per
conversation, ten files per export call, 256 KiB tool text page. Source or archive
changes invalidate cursors. Writer lock recovery is manual. Root is trusted
against malicious same-OS-user mutation. Attachments, scalable storage and
export-job lifecycle/cancellation are still required by the overall goal.

## Native format provenance

- Pi v3: [SessionHeader, SessionMessageEntry and SessionInfoEntry](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/session-manager.ts), inspected blob `96dc95d3710e292169e016a8590fd689668c29a9`. Other versions fail explicitly.
- Codex: [JSONL recorder](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/recorder.rs), inspected blob `0ef24f0b66c03587fc01df2aa526b50b6c19979a`; [RolloutLine and RolloutItem](https://github.com/openai/codex/blob/main/codex-rs/history/src/lib.rs). Reads session_meta and response_item message payloads; all event records are preserved in raw. Compressed rollouts are not handled.
- Claude Code: official SDK [session storage and transcript reader](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/sessions.py), inspected blob `6caae8dd202247a46d2d1ff0e61bb6b3764c435c`. Reads JSONL user/assistant records by UUID, sessionId and message.content, retaining parentUuid and tool structure in raw.

## Per-registration status

| Registered agent | Native source reader | Verification |
|---|---|---|
| `claude` | Local Claude transcript JSONL text/raw reader | Native-schema fixture; live/attachments pending |
| `claudeDesktop` | Pending source interface investigation | Not verified |
| `claudeScience` | Pending source interface investigation | Not verified |
| `codex` | Local uncompressed rollout JSONL text/raw reader | Native-schema fixture; live/attachments pending |
| `gemini` | Pending source interface investigation | Not verified |
| `agy` | Pending source interface investigation | Not verified |
| `dim` | Pending source interface investigation | Not verified |
| `antigravity` | Pending source interface investigation | Not verified |
| `opencode` | Pending source interface investigation | Not verified |
| `openChamber` | Pending source interface investigation | Not verified |
| `mimocode` | Pending source interface investigation | Not verified |
| `deveco` | Pending source interface investigation | Not verified |
| `pi` | Local v3 session JSONL text/raw reader | Native-schema fixture; live/attachments pending |
| `stepcode` | Pending source interface investigation | Not verified |
| `mothx` | Pending source interface investigation | Not verified |
| `penguin` | Pending source interface investigation | Not verified |
| `aside` | Pending source interface investigation | Not verified |
| `omo` | Pending source interface investigation | Not verified |
| `primeAgent` | Pending source interface investigation | Not verified |
| `mu` | Pending source interface investigation | Not verified |
| `goose` | Pending source interface investigation | Not verified |
| `cursor` | Pending source interface investigation | Not verified |
| `cursorLocal` | Pending source interface investigation | Not verified |
| `zed` | Pending source interface investigation | Not verified |
| `vscode` | Pending source interface investigation | Not verified |
| `vscodeInsidersAgent` | Pending source interface investigation | Not verified |
| `vscodium` | Pending source interface investigation | Not verified |
| `zooCode` | Pending source interface investigation | Not verified |
| `copilotJetBrains` | Pending source interface investigation | Not verified |
| `air` | Pending source interface investigation | Not verified |
| `airIDE` | Pending source interface investigation | Not verified |
| `copilot` | Pending source interface investigation | Not verified |
| `crush` | Pending source interface investigation | Not verified |
| `dsh` | Pending source interface investigation | Not verified |
| `dsbot` | Pending source interface investigation | Not verified |
| `reasonix` | Pending source interface investigation | Not verified |
| `commandCode` | Pending source interface investigation | Not verified |
| `fx` | Pending source interface investigation | Not verified |
| `omp` | Pending source interface investigation | Not verified |
| `devin` | Pending source interface investigation | Not verified |
| `hermes` | Pending source interface investigation | Not verified |
| `morph` | Pending source interface investigation | Not verified |
| `kimi` | Pending source interface investigation | Not verified |
| `qwen` | Pending source interface investigation | Not verified |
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
| `vibe` | Pending source interface investigation | Not verified |
| `bub` | Pending source interface investigation | Not verified |
| `miniMax` | Pending source interface investigation | Not verified |
| `droid` | Pending source interface investigation | Not verified |
| `cline` | Pending source interface investigation | Not verified |
| `qoder` | Pending source interface investigation | Not verified |
| `qoderCN` | Pending source interface investigation | Not verified |
| `grok` | Pending source interface investigation | Not verified |
| `kigi` | Pending source interface investigation | Not verified |
| `grokApp` | Pending source interface investigation | Not verified |
| `zcode` | Pending source interface investigation | Not verified |
| `workbuddy` | Pending source interface investigation | Not verified |
| `workbuddyAI` | Pending source interface investigation | Not verified |
| `codebuddy` | Pending source interface investigation | Not verified |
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
