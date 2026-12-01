# Private archive chunks

ArchiveChunkStore is an internal version2 storage prerequisite. It persists sealed
large fields and supports bounded reads; it does not yet implement an archive
catalog, conversation order/membership, manifests, durable export jobs, conversion,
CLI/MCP activation or Gemini. Existing v1 files, tools and limits remain unchanged;
native reader coverage stays11/96. Successful blob sealing is not source-export
completion. The full-goal map and scale decision still apply.

## Interface and scope

Construct with an operator-controlled existing private root and a current
`authorize({principal,project,source})` callback. Source is the configured identity,
not a path. Generated storage is SHA256(project)/SHA256(source)/v2/chunks.sqlite.
Principals granted the same project/source share data; principal is checked on every
operation and producer pull, not included as a separate storage partition. A UUID
blob ID never grants permission or selects a filesystem path.

- putText accepts bounded string chunks and returns a sealed text reference.
- putRaw accepts JSON tokens, independently validates grammar and filters fields before
  durable chunks, and returns a sealed raw-json reference.
- stat returns sealed reference metadata only.
- readText returns bounded content with offsetCodeUnits/nextOffsetCodeUnits.
- readRaw returns bytes with offsetBytes/nextOffsetBytes.

Text is UTF16LE, preserving exact JavaScript code units, including lone surrogates.
Raw is serialized JSON UTF8; raw ranges can split UTF8 or JSON escapes, so callers
must stream-decode/parse the full byte stream. Text slices may split a surrogate
pair; concatenating slices preserves the original code units. Current JSON budgets
and literal-string rules are documented in ARCHIVE_JSON_STREAM.md.

| Budget | Default / maximum |
|---|---|
| Stored chunk |65536 bytes maximum |
| Text producer chunk |16384 UTF16 code units maximum |
| Text range |16384 default,32768 code units maximum |
| Raw range |65536 bytes default/maximum |
| Staging transaction |16 chunks maximum |
| SQLite page cache |1MiB, mmap disabled |
| maxBlobBytes |8GiB default; positive safe-integer operator budget |
| maxWalValidationBytes |64MiB default; positive safe-integer per-validation I/O budget |

The WAL budget is not a total archive/DB capacity cap. Exceeding it fails visibly;
an operator may explicitly choose another budget. No whole body or archive-sized
message/index set is loaded into JavaScript. Each touched stored chunk is checked
for size/ordinal/hash. stat/range reads do not rehash every byte of the whole blob.

## Identity and publication

Stored byte SHA256 and per-chunk SHA256 describe actual bytes. Raw tokenSha256 uses
the version-prefixed `archive-json-token-utf16hex-v1` framing, preserving ordered
keys, duplicate occurrences and exact numeric lexemes. String code units hash
independently of token boundaries, including split surrogate pairs; actual JSON
escape bytes can differ without changing token identity. This is token identity,
not universal numeric-equivalence or duplicate-key last-wins normalization. Literal
transcript/embedded JSON strings remain literal and may contain user-provided secrets.

Writes acquire one private source writer lock and stage bounded transactions.
Only complete validated EOF, final current permission/cancel checks and successful
seal commit make a reference readable. Required directory synchronization occurs
before that final commit; retries synchronize the full captured namespace chain,
including directories left by an earlier failed creation. SQLite uses WAL/FULL.
No fallible namespace check/sync is surfaced after a successful seal commit.
Hardware/COMMIT I/O uncertainty is not an absolute rollback guarantee.

Cancelled, failed and killed writes can leave unreadable staging rows and a stale
writer lock. Unknown locks are not stolen, and sealed data is not overwritten.
A failure while publishing a newly created DB directory entry can leave an owned
zero-byte file; it is intentionally not adopted on retry and requires explicit
recovery. Explicit recovery/GC, stage/job receipts and source-level completion
remain later work. Old sealed blobs remain available under current grants. A previously obtained blob
reference does not confer permission after grant revocation.

## Write-free format approval

A readonly SQLite connection can create SHM before rejecting an unknown WAL DB.
Approval therefore uses a private sparse metadata probe before SQLite opens the
original. The fixed internal format initializes page_size4096, reserve0 and no auto
vacuum. Its five schema cells and single immutable identity row/overflow fit the
first32 pages; relocated/interior/oversized header layouts are unsupported.

The probe copies at most32 pages and overlays only committed relevant WAL pages,
with a streaming full-frame salt/checksum/endianness check and bounded scan budget.
Valid uncommitted frames do not become committed metadata. Corrupt checksums/salts,
half frames, unsupported layouts or mutation fail closed; this is not arbitrary
SQLite recovery. The original unknown DB/WAL/SHM/journal and directory entries stay
unchanged on rejection. Approved real cold WAL is read, not ignored as an immutable
main-only snapshot. The probe approves schema/identity only, not every body page.

A sparse probe can have the source DB's logical size while allocating only the fixed
header window; observed on a70,889,472-byte DB, allocated probe bytes were131,072.
Sparse-file, directory-fsync and POSIX ownership/permission behavior are required;
this is not proof for every filesystem or OS. Private generated temporary probe
files are identity-checked and cleaned, never reused as source history artifacts.

Root/ancestors/entries reject symlinks, mutable DB/sidecars reject hardlinks, all
owned directories/files require0700/0600 and current UID, and inode checks guard
operation paths. These are trusted-owner Node path checks, not openat-style
confinement against malicious concurrent same-user mutation. No permission repair,
unknown-format migration/adoption or native-source CLI/config/auth access occurs.
Tests exercise process death and injected sync ordering/failure, not real power loss.
