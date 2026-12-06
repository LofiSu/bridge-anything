# Codex rollout source

The explicit v2 `codex` producer expects a configured root at the Codex `sessions`
directory. It admits `YYYY/MM/DD/rollout-*.jsonl` files only. The inventory is
bounded to 8,192 directory entries, 256 files, 32 MiB per file and 64 MiB total.
An inventory fingerprint binds resume and publication. Source changes reject
resume or publication; malformed UTF-8/JSONL and invalid rollouts become file
failure facts.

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
support. V1 `export_run` remains separately available.
