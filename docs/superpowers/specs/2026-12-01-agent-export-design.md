# Unified agent export design

## Objective and scope
Implement the scope in PR #254 across all 96 built-in agent registrations, profile variants and configured custom targets. Native history export is distinct from exporting Bridge conversations. Do not count an unsupported source, a generic importer or a passing Worker test as native export support.

## Chosen architecture
Use a shared TypeScript archive engine and source adapters. Compared with shelling out to independent exporters, this centralizes project authorization, cursor validation, private file handling and portable output. Compared with exporting only Bridge records, it preserves native conversations that were never routed through Bridge.

An operator configures named sources under project grants, with source roots or API endpoints and environment variable names for credentials. MCP callers select configured source IDs, never arbitrary paths, executables or endpoints. Adapters expose capability discovery, paginated conversation and message reads, metadata and attachment streams. Source IDs, account/profile identity and format version bind cursors and checkpoints.

## Archive contract
A versioned manifest records project, source, export time, capabilities, completion state, missing fields and failures. Each conversation contains metadata, Markdown, normalized JSONL, original source records and attachment files. Stable source IDs determine deduplication; missing IDs require deterministic source-scoped keys explicitly marked as derived. Preserve timestamp precision and unknown timestamps. Preserve provider-specific data while filtering credential fields and never copying authentication stores.

Write under an operator-configured private archive root using generated safe identifiers. Reject path traversal and symlink escapes for input and output. Use private permissions, atomic checkpoint/manifest replacement and a single-writer lock. Verify attachment identity and size before reusing existing files. Interrupted exports resume without duplicating records; partial failures remain visible and never receive a complete status.

## CLI and MCP
Expose source capability discovery, export execution/status, archive listing, conversation reading and search through the same service and existing CLI call path. Apply current project grants to every operation, including stored archives. Results are paginated with source/archive-bound cursors and bounded response sizes. Archive queries work offline without a model. Long exports report progress and support cancellation; cancelled and failed runs remain resumable.

## Platform delivery
Inventory every registered source and verify the documented native storage/export interface before implementation. Group targets only when evidence proves a shared storage format. Begin with native file-backed formats and Grok Bot/chat, then API-backed and application-specific sources. Implement authorized readers for each available interface; report genuinely unavailable interfaces with evidence and required owner action. Never silently downgrade the final objective to the first adapters.

Grok uses the reference tool as behavioral evidence: Bot roster, transcript and attachments; regular chat transcript and original records; text-only selection, pagination and retries. Do not assume its MCP indexes regular chats or that it downloads chat attachments. Never send a new chat to obtain history.

## Verification and integration
Use offline fixtures representing actual native schemas, including multiple pages, edited/duplicate messages, unknown timestamps, malformed input, interrupted writes, rate limiting, attachment failures, traversal and grant revocation. CLI/MCP tests prove shared behavior and authorization. Each source needs a recorded format/version and evidence distinguishing native local verification, fixtures and unavailable live credentials. Run repository typecheck, test and build gates. Obtain independent correctness and security reviews, fix findings, and integrate small PRs only after required CI and approval gates pass.

## Delivery sequence
1. Validate inventory and source interfaces; record a per-agent export matrix.
2. Implement archive contract, private filesystem operations and meaningful regression tests.
3. Implement source families with native fixtures and provenance.
4. Wire shared CLI/MCP orchestration, progress, cancellation and offline queries.
5. Complete the remaining agent inventory, independent reviews and integration audit.

## Completion rule
The goal stays active while any supported agent lacks an implemented authorized export path or evidence that its platform makes that path unavailable. Missing live access is recorded as pending verification, never passed. Documentation, core-only functionality and single-platform delivery are intermediate milestones.
