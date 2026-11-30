# Native history export implementation plan

> **For agentic workers:** Execute inline with executing-plans and TDD. One fresh whole-branch correctness/security review before integration.

**Goal:** Add source-backed export for Codex rollout JSONL, Claude Code transcript JSONL and Pi v3 session JSONL; expose bounded export and offline archive queries through shared CLI/MCP tools.

**Architecture:** Configured source IDs bind project, format and operator-owned history root. A read-only file reader recognizes native schemas and preserves all raw records. A project-authorized service exports a bounded file page per call and uses ArchiveStore for retry-safe message merging. Export failures are per-file safe error codes. This batch is not all-agent or attachment completion.

**Tech Stack:** TypeScript, Node.js 22+, Zod, existing MCP server and CLI call path.

## Global constraints
- Source roots are explicit operator configuration; callers cannot choose paths or commands.
- No credentials, new chats or live model calls are needed. No source writes.
- Reject symlinks and unsupported schema versions rather than claiming completeness.
- Preserve native IDs, timestamps and raw records, including non-message events.
- Cursor binds source config and file inventory; changed history requires restart.
- Native source support remains separate from live-account and attachment verification.

## Tasks and files

1. `src/archive/native.ts`, `test/native-export.test.ts`: failing native-format tests first, then safe recursive discovery and parsers for Pi v3, Codex rollout response items and Claude transcript records. Test unknown version, malformed/truncated data, links, text blocks, tools and IDs. Source provenance goes in `docs/EXPORT_COVERAGE.md`.
2. `src/archive/export.ts`, `test/export-service.test.ts`: failing real filesystem service tests first; configure named sources, validate grants before source access, export at most ten files per call, include safe per-file errors, bind cursors to source inventory. Tests prove retries, source separation and read revocation.
3. `src/archive/store.ts`, `test/archive.test.ts`: failing artifact tests first; write hashed conversation Markdown and JSONL views from authoritative snapshots using existing private atomic writes. Derived views are rebuildable on retry.
4. `src/mcp/server.ts`, `src/mcp/http.ts`, `src/cli.ts`, `test/export-cli.test.ts`: optional archive configuration, five new tools only when configured: export_sources, export_run, archive_list, archive_read, archive_search. (Exports page synchronously.) Existing unconfigured tool count remains unchanged. CLI `call` uses the exact same server schemas as stdio/HTTP. Tests cover two projects and invalid callers, bounded read pages and default configs.
5. Run `pnpm typecheck`, `pnpm test`, `pnpm build`, `git diff --check`. Independent correctness/security review; fix substantive findings with regression tests. Open PR, observe all required CI, merge without bypass and verify main.

## Explicit remaining work
Attachments, Grok online Bot/chat readers, scalable storage, export job lifecycle/cancellation, native history readers for the other 93 registrations, complete account/live evidence and whole-goal audit remain required. This batch does not reduce that scope.
