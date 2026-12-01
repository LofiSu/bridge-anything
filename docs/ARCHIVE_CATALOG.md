# Private archive catalog

`src/archive/catalog.ts` provides the metadata catalog over sealed
`ArchiveChunkStore` blobs. It is an internal module, not an enabled CLI/MCP backend.
It does not add native agent coverage. Existing-source copy, merge and retention
are implemented on this branch and remain under acceptance testing and review.

## Interface and scope

Construct `ArchiveCatalog(root, { authorize, chunks, verifyAttachment?,
maxJobRecords?, maxWalValidationBytes? })`. The callbacks are trusted application
code. `authorize` checks current access; it is called again during operations.
`verifyAttachment` checks source-local immutable attachment descriptors by digest,
without taking a path from the caller. Nonempty attachments require this verifier.

Each operation takes `{ principal, project, source }`. Physical storage is shared
by project/source. Currently authorized principals can read published history;
only a job's original principal can stage, inspect private status/facts, cancel,
reissue tokens or resume that job. Job IDs, blob IDs and cursors are not grants.

The public methods are:

- `command(scope, command, { signal? })`: begin, resume, cancel, resume-token or
  explicit publish. Begin fixes source fingerprint, adapter version, initial
  producer position and requested history/raw/attachment manifest. A source with
  an existing head returns preparing promptly; owner resume performs the bounded
  baseline copy. Stage refuses preparing jobs.
- `stage(scope, job, records, { signal? })`: consume conversation, message,
  conversation-end, failure, missing-capability and checkpoint frames.
- `query(scope, query)`: list conversations, read message metadata, read private
  job facts or inspect private status. Content is returned as sealed blob IDs;
  use the scoped chunk reader to stream it.

See `catalog-types.ts` for the exact unions and response types. Errors expose a
bounded `CatalogError.code`, without upstream SQL, filesystem paths or tokens.

## Publication and retry

Sealing a blob, ending the iterable or accepting a checkpoint does not publish.
Only explicit publish switches the catalog head. Sealed blobs precede that switch;
head and published job state change in one catalog transaction. There is no
cross-database atomicity guarantee. Failed publication can leave orphan blobs.

Checkpoints acknowledge only complete conversation boundaries. Resume returns the
actual acknowledged producer position after bounded durable recovery removes
unacknowledged rows/facts. Replayed records therefore do not become duplicates;
true duplicates still fail. Public status contains neither producer position nor
resume tokens. An authorized owner can explicitly reissue a lost receipt token.

Abort pauses the operation. Explicit cancellation invalidates old tokens and
interrupts pending producer waits without waiting for the producer's `return()`.
Cancellation prevents subsequent catalog writes/publication, not arbitrary
external effects of producer code. Cancelled and failed jobs retain checkpoints
and permit owner retry after the old lease is released and source identity,
fingerprint, adapter version and base still match. Published and source-conflict
jobs are terminal. Resume never silently rebases onto another published head.

Complete publication requires a final acknowledged inventory assertion, closed
conversations, valid sealed references and no unresolved failures or missing
requested capabilities. If raw was requested, each exported conversation/message
requires an originating raw-json reference. Partial publication must explicitly
account for missing raw or failure; it cannot silently claim complete output.
Attachment inventory assertions remain the adapter's responsibility.

## Updating a source

Preparation copies immutable base metadata in bounded batches, referencing existing
blobs. Its internal cursor never replaces the adapter's producer position. Copy
can be cancelled and resumed through the existing owner commands; readers keep
seeing the published base until explicit publication of the update.

Delta updates preserve old archive order, upsert existing messages and append new
messages. They clear latest-source membership. A completed snapshot puts incoming
messages in source order, followed by absent retained messages in old archive
order. An empty snapshot retains old messages as absent from the latest source;
untouched conversations retain their prior membership. Source absence never
implies archive deletion. Queries expose membership only when known.

Omitted attachments inherit only when role, timestamp, text digest/code-unit count
and raw token fingerprint are unchanged. Explicit empty arrays clear attachments;
changed messages do not silently inherit old files. Raw emitted-byte digest is not
a substitute for token identity across equivalent surrogate/chunk encodings.
Unacknowledged modifications restore the immutable base before adapter replay.

## Storage and limits

`catalog.sqlite` is separate from the frozen `chunks.sqlite` format. Both use the
same private project/source namespace and bounded pre-open DB/WAL approval policy.
The catalog has six fixed tables and ten schema cells. Unknown formats and unsafe
paths fail closed; they are not adopted or repaired. Catalog SQL disables automatic
WAL checkpoints and checkpoints/truncates before short write batches. Contention
can fail with `write_conflict`; callers must not infer an uncertain commit rolled
back. Read status before deciding how to retry.

Default job budget is 1,000,000 records, configurable by the operator. This is not
an aggregate archive byte limit. Metadata records must be smaller than 65,536 UTF8
bytes; conversation/message IDs retain up to 4,096 UTF16 units, valid UTF8 and no
NUL. Metadata transactions affect at most 64 rows, including conversation and job
progress rows; data-write batches therefore reserve those control rows. No transaction spans a producer
await; metadata reads do not load whole message bodies.

Pages default to 20 items and 131,072 response bytes; maxima are 100 items and
262,144 bytes. An individual row that cannot fit fails explicitly. Signed keyset
cursors bind scope, operation, query and revision; stale/tampered cursors fail.
The WAL validation default is 64 MiB, configurable by the operator.

Private Unix UID/mode/nofollow/link and directory-fsync assumptions match the chunk
store. Same-OS-user mutation is outside the trusted-path policy. Unknown stale
leases are never stolen; verified operator recovery is still manual. There is no
automatic GC, general SQLite repair or power-loss proof.

## Verification boundary

`test/archive-catalog.test.ts` exercises real sealed chunks and publication,
maximal escaped identities and schema growth, unchanged unknown-file rejection,
SIGKILL/checkpoint/recovery/publication, cold WAL, owner/grant isolation, signed
budgets, raw completeness and same-/independent-process cancellation. Synthetic
processes recover only their known dead test leases. Tests do not read live user
history, credentials, model settings or native CLI state.

A standalone synthetic acceptance helper runs with a 96 MiB V8 heap limit:
`node --max-old-space-size=96 test/helpers/archive-catalog-scale.ts`. It generates
more than 64 MiB of logical normalized metadata (excluding database/index overhead),
publishes and updates it, then checks full paginated count/tail/hash and streamed
large text/raw digests. The final committed-code run observed 71,196,045 metadata bytes, 17,000
conversations, about 61.8 MB sampled heap and 222.1 MB process maximum RSS. Complete
counts, tails and hashes matched before and after update; large blob hashes also
matched. Subsequent preparation-failure fixes require separate focused acceptance,
tracked with the full source/command evidence in the implementation report. These are synthetic observations, not universal memory or
latency guarantees.

These tests do not establish native-source fidelity, portable views, text search,
v1 conversion or CLI/MCP integration. Existing-source and large-scale acceptance
are tracked separately in the current implementation report. Those features
and the remaining agent adapters are required by the broader export goal.
