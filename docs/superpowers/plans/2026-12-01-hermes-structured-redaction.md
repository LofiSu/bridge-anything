# Hermes structured-history redaction implementation plan

> For agentic workers: use subagent-driven-development for implementation and independent task/final reviews.

Goal: remove confirmed credential-key bypasses in explicit Hermes structured history, without parsing ordinary transcript strings or silently rewriting old archives.
Architecture: field-specific native codecs at the SQLite adapter boundary, then existing shared clean policy before normalized text and all raw encodings. Keep snapshot/pagination/store interfaces unchanged.
Tech stack: TypeScript, Node22 node:sqlite, existing fixture tests.
Base:94b5c429c2eb9b18a0655b6b3842360ddd6d8499; branch codex/hermes-structured-history-redaction.
Spec: ../specs/2026-12-01-agent-export-design.md (approved universal export design).
Evidence: /private/tmp/hermes-projection-audit.md; pinned field contracts in docs/inventory/hermes-structured-field-contracts.md.

## Global constraints

- Reuse existing exported clean from store.ts. No divergent credential classifier.
- Decode only explicit native structure. Ordinary content, api_content, reasoning/reasoning_content, string function.arguments, IDs and decoded JSON-string values remain strings. Exactly one explicit content sentinel layer; escaped sentinel literal strings never recursively decoded.
- Both message.raw and conversation raw rows must agree; no original encoded/text/base64 shadow may retain filtered structured values. Mark changed cells with originalBytesRetained:false and explicit field-level reason; preserve safe unchanged bytes and SQL storage-type provenance where possible.
- Null and absent legacy columns are distinct from malformed input. Recognized malformed structured cells are fail-closed marked placeholders, not copied opaque/base64 payloads. This deliberately changes old exact-byte malformed-sidecar retention; document that loss accurately.
- Do not reinterpret display_identity BLOB, scalar classification/identity fields, session tool_names hash/reference or original plain transcript bytes as JSON containers. Existing model_config stronger filtering remains intact.
- Keep physical ALL membership, native chronology/identity/precision, snapshot cleanup, grants/cursors/limits/cancellation and current store/attachment semantics. No native migration/writes, live accounts, history/settings/auth reads, models, networks or dereferencing referenced paths.
- Fresh/regenerated exports only; retained historical projections and explicit old-artifact repair remain pending. Coverage stays10/96. No claim that generic formats, CI worker acceptance or fixtures prove native/live/media support.

## Task 1: Hermes native structured codecs and regression coverage

Own src/archive/hermes.ts, optional focused pure src/archive/hermes-fields.ts, test/hermes-export.test.ts and focused fixture helper/tests. Controller owns docs/inventory/plan/progress, worker may propose exact documentation corrections in report.

Consumes hermesPage(root,source,limit,cursor,options):Promise<ConversationPage>, preservedRow storage bytes/types and clean(value):unknown. Produces same public API and safe marked raw projections. No CLI/source widening.

- [ ] Add real regression using synthetic SQLite and actual hermesPage + ArchiveStore save/read/search. Observe RED for explicit sentinel object credential canary before any patch. Assert archive.json/raw JSON/JSONL/Markdown and both raw collections, not only decodedContent.
- [ ] Add native JSON sidecar probes: tool_calls, reasoning_details, codex_reasoning_items, codex_message_items decoded once as JSON values; display_metadata at most two layers with final object. Use source contracts verbatim, not guessed object-only constraints for permissive JsonValue fields. Cover nested credential keys, arrays/scalars/JSON-string controls, safe counters/tool linkage and SQL TEXT/BLOB/UTF8/NUL fidelity.
- [ ] For identity sidecars absorbed_message_uids and tool_call_uids use pinned list/map validation and bound decoding. Preserve IDs as literal values; handle dynamic-key cleaner collision transparently. Keep unrelated BLOB/scalar fields unchanged.
- [ ] Preserve ordinary JSON-looking content/api_content/reasoning strings and escaped native sentinels exactly. Nulls, optional absent fields, malformed sentinel/sidecars, invalid UTF8/BLOB in recognized structured fields must have explicit tests. No exception/error text may echo credential values.
- [ ] Implement one field codec boundary, structurally clean before content projection, replace changed raw encoding with filtered representation and mark not-original. Unchanged valid raw representations stay byte-exact. For malformed recognized encodings retain bounded marker/reason only and no original shadow. Example algorithm:

```ts
const filtered = clean(decoded)
const changed = JSON.stringify(filtered) !== JSON.stringify(decoded)
// Serialize only filtered when changed; retain original safe bytes otherwise.
// Decode once per field contract, never recursively parse decoded strings.
```

- [ ] Reuse real persistence artifact regression helper where suitable; do not copy logic or change shared cleaner policy. Run node --test test/hermes-export.test.ts (confirm actual filename first), typecheck, full pnpm test once, build, compiled CLI smoke and git diff --check. Loopback suite requires approved escalation only for synthetic fixtures. No lint script exists.
- [ ] Self-review own diff, commit only owned implementation/tests and write report with exact base/head, actual RED/GREEN commands/output/logs, field contract references and preservation costs. No push/PR/merge or controller state/doc edits.

## Task 2: Independent review and normal integration

- [ ] Generate base-to-head diff package. Fresh task reviewer checks spec/quality/security including every encoded shadow, string controls and warning provenance; fix important findings with original implementer and covering regressions, scoped rereview.
- [ ] Controller updates coverage/inventory exact-byte claims and records field-level warning semantics, unchanged coverage, old-artifact/live/media limits. Fresh whole-branch security review.
- [ ] Confirm required local gates, create/attach focused PR, wait latest-head required CI/reviews, normal expected-head merge, merged-main typecheck/full offline suite. Preserve evidence and continue remaining universal goal.
