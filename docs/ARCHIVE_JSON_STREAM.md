# Archive JSON token streams

This pure module is a prerequisite for version2 archive storage and large native
readers. It does not remove existing v1/source limits or implement Gemini export.
Current native coverage remains11/96. See the scale decision in superpowers/plans.

`parseJsonStream` consumes strict UTF8 byte chunks and emits structural tokens.
Object keys are bounded strings; value strings are start/chunk/end tokens. Numbers
remain exact validated JSON lexemes rather than JavaScript numeric conversions.
`serializeJsonTokens` independently validates token grammar and emits byte chunks.
`cleanJsonTokens` independently validates all input grammar, including discarded
subtrees, and replaces credential-named object values with `[REDACTED]` tokens.
Literal transcript strings are never parsed or scrubbed as embedded documents.
The shared predicate/recursive clean policy is unchanged and store.clean remains
available through its compatible re-export.

| Option | Default | Ceiling | Unit |
|---|---:|---:|---|
| maxInputChunkBytes |65536|1048576|bytes per producer chunk |
| maxOutputChunkBytes |65536|1048576|bytes per serialized output chunk |
| maxStringChunkChars |16384|262144|UTF16 code units per value chunk |
| maxKeyChars |4096|65536|UTF16 code units per key |
| maxNumberChars |4096|65536|ASCII characters per number lexeme |
| maxDepth |128|1024|open containers |

All budgets require positive safe integers within ceilings. Oversized chunks,
keys, numbers and depth fail explicitly; there is no whole-document aggregate
limit in this module. Invalid UTF8, incomplete documents, extra roots, BOM, bad
escapes/control characters, malformed punctuation/numbers/literals and invalid
direct token sequences fail. Duplicate keys retain token order and normal JSON
last-wins semantics; credential filtering applies to each occurrence. Escaped lone
surrogates and pairs split across chunks preserve their decoded UTF16 meaning.

Do not publish partial output. A transform may emit valid prefix bytes/tokens
before later input proves invalid; successful complete iteration is required before
any caller transaction/generation is published. Output chunks may split a UTF8
sequence: consume them as a byte stream or through a streaming decoder, never
independently decode each chunk. The module creates no files, database or jobs.

Pull-based iteration provides backpressure. AbortSignal is checked before pulls,
after upstream results and during processing/output. Iterator return releases
upstream on early return/error/cancel. It cannot preempt an upstream next() promise
that never settles; source adapters need their own bounded I/O/cancellation policy.
No unbounded source/document/string collection is used. Small bounded key/string
chunks alone may use JSON.stringify for escaping.

Offline evidence includes byte-split grammar/Unicode/lexeme cases, malformed direct
tokens and skipped subtrees, policy/literal controls, budgets and iterator cleanup.
A synthetic child under48MiB V8 old-space limit processed66000071 input bytes and
61000051 output bytes with matching incremental count/SHA256. Instrumented example:
endingheap14002312B, sampled externalmax10631290B/arrayBuffers2657998B and peakRSS
109376KiB. Heap limits do not bound external buffers/RSS; these samples are evidence,
not an exhaustive allocation proof or acceptance for arbitrary infinite producers.
The real pinned Gemini54MiB fixture has not been exported by this module. Actual
version2 storage/query/source integration and its end-to-end acceptance remain
required by the full goal.
