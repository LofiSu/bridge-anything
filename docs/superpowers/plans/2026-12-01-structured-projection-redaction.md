# Filter structured history before serialization

Spec: ../specs/2026-12-01-agent-export-design.md (approved).
Base: main2daee3b651e80a796d2f7bafa96bf65e4ca3980e (OpenCode PR262).
Evidence: /private/tmp/archive-projection-redaction-audit.md confirmed the existing
WorkBuddy-family object-arguments/output path keeps credential canaries in text
although raw keys are redacted. Grok has the same structured fallback pattern;
Bot encoded-body shadows must be evaluated with protocol-shaped offline fixtures.

## Global constraints

- Reuse the existing pure ArchiveStore.clean policy; do not invent divergent
  credential matchers or parse arbitrary plain transcript strings as JSON.
- Redact structured fields before generating normalized JSON text. Original
  string arguments/output/text/content remain unchanged, even literal examples.
- A decoded structured record cannot leave an unfiltered JSON/base64/raw byte
  shadow in exported raw. If filtering changes original encoded data, mark it
  as redacted/not-original and retain only a safe representation.
- Keep IDs, sequence/time precision, source authorization, RPC allowlists,
  size/retry/cancellation/attachment safeguards and safe usage counters intact.
- No live accounts, source histories, settings, cookies, models or arbitrary
  referenced file/URL reads. Tests use synthetic local/protocol fixtures only.
- This fixes regenerated exports. Do not silently rewrite existing user archives;
  existing derived text may need explicit re-export/repair, and historical retained
  projections belong in the later versioned-storage migration audit.

## Task 1: Shared projection boundary and regressions

Own src/archive/native.ts, src/archive/grok-bot.ts, src/archive/grok-http.ts and
focused native/Grok/history/export test files. Reuse exported clean from store.ts
(or extract a pure shared module with a compatible re-export if justified; do not
change the policy). No reader kind, CLI input or account-source widening is needed.

WorkBuddy/workbuddy-ai/codebuddy structured function_call arguments and arbitrary
object/array function_call_result output are filtered before JSON.stringify.
Preserve string arguments/output, output.text and text-block contents. Prove both
raw and normalized read/search/Markdown/JSONL artifacts agree, with safe counters,
path/name/tool linkage and originally plain-string controls preserved.

Validate Grok Bot structured message/richText/send-message/runtime-event fallback
branches against existing fixed protocol fixtures. Apply the same structured-field
boundary before stringify while leaving plain message content unchanged. Bot
entry.body is base64-encoded JSON: if its decoded object is changed, exported raw
must not retain the original encoded payload in either message.raw or entries.
Keep an explicitly marked filtered encoding/object so consumers cannot mistake
it for original bytes; unchanged bodies should retain their prior representation.
Cover HTTP non-string response.message with protocol-shaped tests and document
that this is boundary validation, not evidence of live credential-bearing records.
Do not expand transformations based on guessed richText schemas.

Observe real failing regressions before implementation. Use existing HTTP/WS
fixtures and real archive persistence; test direct normalized objects plus
archive.json/raw JSON/JSONL/Markdown/read/search and decode encoded-body shadows
when asserting canary absence. Preserve originally plain transcript JSON examples.
Retain existing Bot text-only/failed-download/unchanged-record attachment tests,
immutable attachment publication and cancellation/resume tests. A representation
changed by security redaction follows the existing edited-record reconciliation;
no blind attachment union or covert legacy-data rewrite is added.

## Task 2: Independent review and integration

Run typecheck, focused/full offline tests, build, compiled CLI smoke and diff checks.
Independent code/security reviews must compare structured/string branches and
all raw representations, not only readable text. Fix findings with observed
regression evidence. Create focused PR, wait required CI/reviews, merge normally
and verify main. Reader coverage stays10/96; remaining native sources, media,
scalable archives, durable jobs and native/live acceptance remain unfinished.
