# Bounded archive JSON token stream implementation plan

> For agentic workers: use subagent-driven-development with independent task/final reviews.

Goal: provide genuinely bounded incremental JSON parsing, serialization and exact
existing credential-field filtering as the common prerequisite for large native
sources and version2 archive chunk storage. No Gemini/source/store scaling completion
claim until actual subsequent integration passes the large fixture.
Architecture: pure token transforms and shared credential-key predicate, no files,
SQL, source configuration or persistence behavior changed. Inputs/outputs are pull-
driven async iterables with explicit bounded chunks, stack/key/number budgets.
Base6c35406d25c30f4c40614c6f5f463bcabeb986bb; branch codex/archive-json-stream.
Spec approved ../specs/2026-12-01-agent-export-design.md and scale decision above.

## Global constraints

- No whole-document/whole-JSONL-line JSON.parse, buffering or concatenation. String
values must stream in bounded decoded chunks even when a single value is huge.
Memory O(inputchunk+outputchunk+maxDepth*boundedKey/grammarstate), not document/record.
Backpressure: do not eagerly collect iterables; release upstream on cancel/error/return.
- Exact existing clean credential policy. Extract pure predicate/clean into neutral
credential-fields.ts with compatible store.ts clean re-export. No divergent regex,
configuration-policy change, arbitrary parsing of literal JSON-looking strings,
secret-like plaintext scrubbing or changes to current ArchiveStore semantics/limits.
- Preserve JSON semantic strings including escaped lone surrogates/split surrogate
pairs and all valid escapes. Native UTF8 bytes must decode strictly across chunks;
reject malformed/truncated UTF8, raw controls, BOM/trailing roots and incomplete JSON.
Number lexemes retain exact JSON spelling/precision (never Number conversion).
- Grammar must reject malformed punctuation, invalid token sequences, unclosed
containers/strings and invalid numbers/literals at EOF. Reject over-budget keys,
numeric lexemes/depth/chunks explicitly before unbounded copies; no silent truncation.
- Streaming serializer independently validates token grammar; JSON structural
filter must not leave original value/container/token shadows when replacing a
credential field. Strings/keys are never evaluated as tools/instructions/paths.
Partial output before an error is not valid/published data; callers must stage and
publish only after successful complete iteration. No persistence side effects here.
- No live/user history/settings/auth/models/network or native CLI. Tests synthetic
plus small source-backed semantic cases only. Existing11/96 coverage remains.

## Task 1: Token module, unchanged shared policy, meaningful regressions

Own new src/archive/json-stream.ts, src/archive/credential-fields.ts, store.ts pure
clean extraction/re-export only, test/json-stream.test.ts and focused helper tests.
Controller owns design/plan/progress/coverage docs. No other readers/store refactor.

Public types/functions (names exact):

```ts
export type JsonToken =
 | { kind: 'object-start' | 'object-end' | 'array-start' | 'array-end' |
     'string-start' | 'string-end' }
 | { kind: 'key'; value: string }
 | { kind: 'string-chunk'; value: string }
 | { kind: 'number'; lexeme: string }
 | { kind: 'literal'; value: boolean | null }
export interface JsonStreamOptions {
 signal?: AbortSignal
 maxInputChunkBytes?: number // default65536
 maxOutputChunkBytes?: number // default65536
 maxStringChunkChars?: number // default16384 UTF16 code units
 maxKeyChars?: number // default4096
 maxNumberChars?: number // default4096
 maxDepth?: number // default128
}
export function parseJsonStream(input: AsyncIterable<Uint8Array>,
 options?: JsonStreamOptions): AsyncIterable<JsonToken>
export function serializeJsonTokens(tokens: AsyncIterable<JsonToken>,
 options?: JsonStreamOptions): AsyncIterable<Uint8Array>
export function cleanJsonTokens(tokens: AsyncIterable<JsonToken>,
 options?: JsonStreamOptions): AsyncIterable<JsonToken>
// credential-fields.ts exports clean(value:unknown):unknown and
// isCredentialField(key:string):boolean, byte-equivalent original classification.
```

Options must be safe positive integers with documented conservative ceilings; reject
invalid budgets before iteration. Output chunks never exceed maxOutputChunkBytes,
including JSON escapes/base64-free UTF8. Grammar permits exactly one root value.
Object keys use bounded key tokens; values use string-start/chunks/end. Duplicate
keys are retained in stream order (native stringify does not produce them); parsed
semantics remain standard last-wins. Sanitization still handles every occurrence.

- [ ] Write actual failing tests before module implementation. Feed every byte split
of representative valid/malformed syntax, Unicode UTF8/escaped codeunits, scalars,
arrays/objects, empty strings, number exponents/negativezero and exact huge numeric
lexeme. Compare parsed small output to JSON.parse + existing clean where equivalent;
lexeme tests compare spelling instead of Number-roundtripped values.
- [ ] Extract exact existing clean matcher with same camelCase/dot/hyphen/trim/case
rules and store re-export. Test credential key families + safe token/cost counters,
literal transcript JSON examples, nested arrays/objects and duplicate sensitive keys.
No semantic policy changes hidden in refactor.
- [ ] Implement incremental finite-state parser, strict streaming UTF8 decoder,
string escapes including incomplete unicode state, bounded stack/key/number state.
No JSON.parse whole input/record/string token. String escape validation may use
bounded direct state; keys remain small validated strings. Emit text chunks as soon
as bounded, without collecting an entire string or raw document.
- [ ] Serializer validates its own token sequence and budgets, writes one complete
JSON document in bounded chunks, preserves number lexemes, correctly escapes string
chunks independently so split surrogate pairs remain equivalent code units. Small
bounded JSON.stringify on individual key/string chunks is allowed; document-wide
stringification is forbidden.
- [ ] cleanJsonTokens validates grammar/budgets even when caller does not serialize
its output; matching object keys replace the entire next valid JSON value with one
literal '[REDACTED]' string. Drain and validate skipped value tokens without retaining
or yielding them. Preserve ordinary value strings exactly. Invalid skipped values
must still fail; no accepting malformed JSON by redaction. Check cancellation before
pull/processing/output and upstream finally cleanup on early consumer return.
- [ ] Synthetic streaming input larger than54MiB, one many-MiB escaped string, nested
credential values, tail sentinel, cross-chunk sensitive keys and malformed/truncated
EOF. Use a child with a conservative fixed max-old-space-size budget to prove no
whole-source/string materialization; child counts/digests output rather than collecting.
Test oversized producerchunk rejection, key/number/depth/options boundaries,
serializer malformed direct tokens, redactor malformed skipped subtree and no plaintext/
encoded canary output. Do not claim exhaustive unbounded adversarial proof.
- [ ] Run focused node --test test/json-stream.test.ts, all existing relevant archive
policy/safety tests, typecheck/build/full pnpm test once in approved synthetic loopback
environment, meaningful compiled transform smoke and diff checks. No lint script.
Self-review own diff, commit only owned implementation/tests; write report with
base/head, actual RED/GREEN/logs, memory child command and digest/count evidence,
policy equivalence and remaining integration limitations. No push/PR/merge/docs edits.

## Task 2: Independent review and integration

- [ ] Fresh spec/quality/security review of parser state/UTF8/surrogates/numbers,
skipped-value validation/canary absence, resource/cancel/backpressure and exact old
policy compatibility. Original implementer fixes findings with scoped regression and
rereview. Controller documents exact budgets/error/partial-output contract.
- [ ] Fresh whole-branch security review, required local checks, focused PR/attach,
current-head CI/reviews, normal expected-head merge and merged-main checks. Goalactive;
this parser alone never counts as scalable archive or Gemini native support.
