# Codex rollout source

The explicit v2 `codex` producer expects a configured root at the Codex `sessions`
directory. It admits `YYYY/MM/DD/rollout-*.jsonl` files only. The inventory is
bounded to 8,192 directory entries, 4,096 files and 8 GiB of source file sizes.
Files are read in 64 KiB chunks and framed one JSONL record at a time, with a
1 GiB per-file limit, 32 MiB per-record limit and 20,000 records per file. Files
over 1 GiB produce individual failure facts, allowing smaller sessions in the
same inventory to publish. Only sealed chunk references and small metadata
remain in memory after a record is processed; conversation publication starts
after the whole source identity and framing have been validated. A late malformed
record publishes a file failure without exposing the partially sealed conversation.
Each file is first validated without allocating persistent blobs, then read again
for sealing. Both passes validate file identity; this doubles source read/parse
work but prevents stable malformed-tail retries from accumulating orphan chunks.
The inventory fingerprints file paths and
device/inode/size/mtime/ctime metadata. Each selected file is read with
`O_NOFOLLOW` and checked against its expected identity before and after reading.
Metadata changes reject resume or publication; malformed UTF-8/JSONL and
invalid rollouts become file failure facts. The fingerprint does not hash every
source byte at inventory time.

Physical `session_meta`, `response_item`, `event_msg` and other events are kept
in order as normalized, credential-filtered raw records. Assistant and user
text is projected from supported `response_item` content and user-message
events. This is an event view, so the same user text may appear in both event
and response rows. It does not replay an active branch. Supported `input_image`
and `input_audio` data URLs in messages and structured tool output arrays,
including JSON-encoded arrays in tool output strings, are
decoded with strict base64 validation and copied
to the private attachment store, up to 8 MiB each and 128 per file. Their URLs
are replaced in normalized raw. File IDs, external URLs and unsupported media
are never fetched; they produce a missing-capability fact. Original JSON byte
representation is not retained.

An interrupted export can leave a content-addressed attachment written before
its catalog checkpoint. It is not visible through catalog queries; archive
storage garbage collection for such files is still pending.

The schema basis is the pinned first-party recorder, history definitions and
`ContentItem`/`ImageReference`/`AudioReference` variants in
`codex-rs/protocol/src/models.rs`, inspected blob
`6ee9844a1d889a4522ca820cd6e06d468a6e0306`. The other definitions are
listed in `docs/EXPORT_COVERAGE.md`. Verification uses synthetic fixtures;
there is no claim of a live Codex installation capture or compressed rollout
support. A read-only scan of one real local Codex installation on 2026-12-07
found 1,064 rollouts and eight files above 32 MiB; the revised inventory
accepted all 1,064 paths, while content export from that installation was not
run. A synthetic 34 MiB-plus rollout with 36 physical records now exports and
returns its final text/raw record under a 96 MiB V8 heap limit. This does not
prove the worst-case 32 MiB individual record fits that heap limit. Active rollouts changing between pages still invalidate resume. V1
`export_run` remains separately available.
