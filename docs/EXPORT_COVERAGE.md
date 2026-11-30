# Native export coverage

This inventory tracks export separately from MCP messaging and task execution.
No agent is counted as natively exportable by the initial archive-store batch.
There are 96 built-in registrations; profile variants and custom targets also
need an explicit configured source and format verification.

The initial core supports versioned normalized snapshots, source message ID
merging, project authorization, private file permissions, atomic snapshot
replacement, offline listing/search and source/query-bound pagination. It is
an internal API, not yet exposed through CLI or MCP. It has a 64 MiB per-source
snapshot limit. Attachments, native readers, export jobs, cancellation, source
credentials and source-specific completeness proofs are subsequent work.
Credential-named raw fields are redacted; this does not detect arbitrary secrets
inside transcripts. Source adapters must never load authentication stores.
The private root is trusted against concurrent mutation by the same OS user;
it is not a filesystem sandbox against a malicious owner.

| Registered agent | Native source reader | Verification |
|---|---|---|
| `claude` | Pending source interface investigation | Not verified |
| `claudeDesktop` | Pending source interface investigation | Not verified |
| `claudeScience` | Pending source interface investigation | Not verified |
| `codex` | Pending source interface investigation | Not verified |
| `gemini` | Pending source interface investigation | Not verified |
| `agy` | Pending source interface investigation | Not verified |
| `dim` | Pending source interface investigation | Not verified |
| `antigravity` | Pending source interface investigation | Not verified |
| `opencode` | Pending source interface investigation | Not verified |
| `openChamber` | Pending source interface investigation | Not verified |
| `mimocode` | Pending source interface investigation | Not verified |
| `deveco` | Pending source interface investigation | Not verified |
| `pi` | Pending source interface investigation | Not verified |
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
