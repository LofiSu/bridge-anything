# Grok online history export implementation plan

> **For agentic workers:** Execute inline with executing-plans and TDD; independently review correctness and credential/network/filesystem handling before integration.

**Goal:** Read Grok ordinary chat and Bot history from an authorized account, retaining raw metadata and records, and download Bot attachments through the same archive and CLI/MCP service.

**Architecture:** Fixed-origin HTTPS chat reader and authenticated WebSocket JSON-RPC Bot reader, with cookie values sourced only from named environment variables. Operator configuration binds a source to a project and account/profile label. Extend asynchronous export dispatch without changing offline local-reader semantics. All remote operations are reads, including POST load-responses and the Bot readAttachmentChunk command; never start a chat or Bot run.

**Tech Stack:** TypeScript, Node.js 22+, pinned ws dependency for authenticated WebSocket headers, existing archive and MCP services. No shelling out to Python and no browser cookie decryption.

## Source evidence

Reference: LofiSu/grok-export-tool/grok-bot-export.py, inspected blob 259f86bd9f507761a5fd8dd41b7e80f7acb98696.

- Chat list: GET https://grok.com/rest/app-chat/conversations?pageSize=200&limit=200 with nextCursor.
- Chat response IDs: GET /rest/app-chat/conversations/<encoded-id>/response-node?includeThreads=true.
- Chat bodies: POST /rest/app-chat/conversations/<encoded-id>/load-responses with {responseIds:[...]}, batches of at most 50.
- Bot connection: wss://grok.com/ws/bot/, Cookie header and Origin https://grok.com. Initial greeting {protocol_version:'1.0.0',kind:'bot_client',capabilities:[]}.
- Bot roster: bot.roster; Bot history: bot.transcript.offbox with {agentId,cursor}; entry bodies are base64 JSON and source seq orders records.
- Bot attachments: bot.command with name readAttachmentChunk and args {path,offset,length}. Reply contains totalSize and bytesBase64; requests are at most 4 MiB.

## Ordered tasks

1. Write failing local-fixture tests for fixed-origin chat requests, 429/5xx retry, redirects, cursor loops, incomplete response batches, missing credentials and safe errors. Implement transport validation and bounded response parsing; no credential header may reach a different origin.
2. Write failing Bot RPC fixture tests for greeting, response correlation, timeout/close, error responses, roster/history pagination and body decoding. Pin ws and @types/ws, implement one outstanding bounded RPC per source connection and close it in finally.
3. Write attachment regression tests for interruption/resume, content mismatch, range/size limits, hashes, traversal/link rejection and partial errors. Persist private generated-name partial files and checkpoints; validate expected total and offsets, atomically publish verified bytes and metadata. Text-only requests skip attachment extraction explicitly.
4. Configure grok-chat/grok-bot sources using project, account/profile label and cookieEnv. Add async export dispatch to shared CLI/MCP tool; credentials never become returned data, raw metadata or logs. Preserve local native tests and offline archive access without cookies/network.
5. Validate offline HTTP/WebSocket integration, listing/search, retries, error reporting and authorization. Record live account verification as pending if no authorized test session is available; do not count fixture results as live success.
6. Run typecheck/test/build, independent correctness/security review, normal PR/CI integration. Continue remaining 93 registrations, storage/job lifecycle work and final goal audit.

## Boundaries

Grok's ordinary chat attachment download protocol is not supplied by the reference; retain raw attachment references and mark extraction unsupported until actual interface evidence exists. Do not substitute unsafe arbitrary URL fetching. Cookie extraction from user browsers is not part of this batch. Sources require explicit operator-provided authorized credentials.
