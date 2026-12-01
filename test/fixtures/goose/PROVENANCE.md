Pinned first-party repository test constants, not live user captures or native CLI execution.

Repository: https://github.com/aaif-goose/goose
Commit: d7c357e31ae53d389abecc2b1204c61bcfab8dbf

- session-first-party.json: crates/goose/src/session/session_manager.rs, test_import_session_drops_approval_state SHARED_JSON (lines 5328–5412), blob f3ae63634144b8198c3e6c3535acbd2ebef22d1b. Extracted literal plus final newline. SHA256 2946ebfa7d325a94ed28b1ea531597d3437d2667952ba272a15a1cd5a80a1b8f.
- legacy-first-party.jsonl: crates/goose/src/session/legacy.rs, test_load_legacy_session_without_metadata legacy_content, blob 0d90d4fa68ee050998336941b58067c7c4827d63. SHA256 844d932d04bacc2b7c4a892f8024654a02892f77c4cebd403816949401cfa91f.

Fixture shell commands are inert data. Synthetic SQLite/schema/WAL, toolResponse/media/security cases are generated separately by goose-export.test.ts using pinned schema18 fields. No live Goose producer, migration, importer, model, configuration or user-history access was used.
