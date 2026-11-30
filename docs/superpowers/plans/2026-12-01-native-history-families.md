# Native history format families implementation plan

> **For agentic workers:** Execute inline with executing-plans and TDD. Obtain one independent whole-branch correctness/security review before integration.

**Goal:** Implement evidence-backed Qoder/Qoder CN and WorkBuddy/WorkBuddy AI/CodeBuddy native history readers as the next five of 96 registered targets, without treating all Magpie registrations as transcript support.

**Architecture:** Extend NativeKind with explicit platform names and dispatch two verified storage families. Reuse the Claude JSONL parser for Qoder only because upstream code and versioned fixtures establish that schema. Add a WorkBuddy item parser for its OpenAI Agents SDK JSONL records. Keep safe discovery, file-scoped archive identities, raw-record retention, authorization, pagination and common CLI/MCP flow.

**Tech Stack:** TypeScript, Node.js 22+, node:test, existing archive services. No new runtime dependency.

## Evidence

All source below is pinned to Magpie revision 95fe12464144898126db2056c5ad7963696ef122.

- internal/sessions/qoder.go (blob 66ef34cfd8c94d41bcaa170dca6e93dcba0dd320) documents Qoder and Qoder CN as Claude-style projects/<sessionId>.jsonl and subagent files. The 1.1.89 fixture internal/sessions/testdata/qoder-1.1.89/qoder/projects/-Users-me-proj/5f0c9a3e-2b7d-4c1a-9e8f-3a6b1d2c4e51.jsonl (blob beed8104c1bc0baeb770634195899f18614453f5) has uuid, sessionId, timestamp, parentUuid and message.content text/tool blocks.
- internal/sessions/workbuddy.go (blob ade29091b1b3031f5d3417b92d02d48d7e1c06b4) explicitly maps WorkBuddy, WorkBuddy AI and CodeBuddy to the same item format. JSONL message/reasoning/function_call/function_call_result records use timestamp milliseconds, sessionId and providerData; ai-title/custom-title records name sessions.
- internal/sessions/transcript_workbuddy.go (blob a210fd7871a26b50cb6baf34482e9308a165eac4) shows content as strings or input_text/output_text/text blocks, function call arguments and result output. Preserve full user context; UI-specific filtering is not an archive requirement.
- WorkBuddy fixture internal/sessions/testdata/workbuddy/projects/Users-me-WorkBuddy-magpie/33333333-aaaa-4bbb-8ccc-000000000002.jsonl (blob c916cdb6948391a92dab8484c99b919d3ab1dada) verifies id, numeric timestamp, type, role, content, aiTitle, sessionId and providerData shapes.
- Magpie internal/sessions/transcript.go HasTranscript lists only 21 source IDs, not every registered agent. Its CLI/MCP text interface is therefore not proof of universal/native/raw export. Keep remaining registrations pending until actual sources are investigated.

## Tasks

1. Add failing schema tests in test/native-families.test.ts for both Qoder variants and all three WorkBuddy variants. Cover UUID/item IDs, nested subagent files sharing a session ID, timestamps, titles, tool calls/results, raw provider usage and mixed-session rejection.
2. Extend src/archive/native.ts (or factor focused parsers into adjacent modules if needed). Preserve every original parsed record. Derive IDs only when native IDs are missing, with explicit provenance. Reject unsupported shapes without emitting a complete result.
3. Extend CLI configuration's local source enum. Existing ExportService uses NativeKind; ensure remote-source narrowing still works. Add CLI/MCP export-and-offline-read tests for at least one source in each newly verified family.
4. Update README/EXPORT_COVERAGE with five explicit registration rows and pinned provenance. Fixture coverage does not establish live installation or attachment extraction. No blanket claim for Claude/Pi-like names.
5. Run typecheck, test, build, diff check; independent review and regressions for substantive findings. Open PR and integrate only after normal CI/review gates.

## Full-goal continuation

After this batch, investigate Hermes, OpenCode, Kimi, OMP and remaining formats from actual source definitions/fixtures. Also implement scalable storage, durable export jobs, additional attachment interfaces and live-account acceptance. Eight registered readers plus Grok.com sources will still not complete the universal-export goal.
