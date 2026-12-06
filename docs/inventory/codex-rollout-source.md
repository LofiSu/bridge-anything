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
and response rows. It does not replay an active branch. Rollout media remains
in raw when present but is not copied to the attachment store, and the catalog
reports this missing capability. Original JSON byte representation is not
retained.

The schema basis is the pinned first-party recorder and history definitions
listed in `docs/EXPORT_COVERAGE.md`. Verification uses synthetic fixtures;
there is no claim of a live Codex installation capture or compressed rollout
support. V1 `export_run` remains separately available.
