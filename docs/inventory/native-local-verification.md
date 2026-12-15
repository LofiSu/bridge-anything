# Native-local verification probes

This note records the Batch B environment probes on 2026-12-15. Claude Code,
Codex CLI, Pi and OpenCode each have one native-local capture. No credential
store was opened or copied.

| Registered agent | Installed command | Version | Native boundary exposed by the CLI | Capture status |
|---|---|---|---|---|
| `claude` | `claude` | `2.1.325` | Persistent sessions are supported by default. `--no-session-persistence` disables them for print mode. | Native-local capture completed: 1 conversation, 15 messages, 0 failures, 1 missing capability, published partial |
| `codex` | `codex` | `0.164.0` | Local session operations include `resume`, `archive`, `unarchive`, `delete` and `migrate-rollouts`. | Native-local capture completed: 1 conversation, 650 messages, 0 failures, 1 missing capability, published partial |
| `pi` | `pi` | `1.4.0` | Session storage is selectable with `--session` and `--session-dir`; `PI_CODING_AGENT_SESSION_DIR` sets the default directory. | Native-local capture completed: 1 conversation, 6 messages, 0 failures, 1 missing capability, published partial |
| `opencode` | `opencode` | `1.19.0` | Local history is stored under `~/.local/share/opencode/opencode.db` with a WAL companion. | Native-local capture completed: 1 conversation, 2 messages, 0 failures through bounded event-log replay |

The commands were discovered on `PATH` and queried with `--version` and
`--help`. The Claude capture copied one operator-local JSONL file into a private
temporary root, ran the v2 CLI export, recorded only bounded counts and removed
the temporary source and archive afterward. Pi 1.4.0 also generated a real
session JSONL in an isolated profile. Its direct fixture model stream ended
without the CLI finish marker, but the session file was valid and the v2 export
published one conversation with six messages and one explicit attachment
capability fact. OpenCode was also probed from a private copy of its database and
WAL. The bounded event-log replay reader was verified against the same private
source and published one conversation with two messages and no failures.

The schema-only probe found `event`, `event_sequence`, `session`,
`session_context_epoch`, `session_input`, `session_message` and `session_share`
history tables. The database also contains account and credential tables, which
were excluded from the probe and must remain excluded from any future reader.
The private copy contained 17 events, 1 event sequence, 1 session and 5 parts,
while `session_message` and `session_input` were empty. The observed event types
were `session.created.1`, `session.updated.1`, `message.updated.1` and
`message.part.updated.1`. The implemented reader replays these event types with
bounded identity, event-count and conversation-size checks.

## Promotion rule

Promote an agent from installation evidence to `native-local` only after a
versioned local source capture is read in a private temporary copy and the
existing regression contract passes. The capture must record the source root,
file or database format, message and raw-record boundaries, attachments,
credential filtering and any missing capabilities. Do not copy the original
source into the repository or fixtures.

## Next batch source boundaries

Gemini CLI documents project-scoped session history under
`~/.gemini/tmp/<project_hash>/chats/`. Its current source defines append-only
JSONL records, rewind and patch records, and a legacy whole-session JSON form.
The repository reader already has a bounded Gemini producer, so the next step
is installed-version capture when the CLI is available. The authoritative
references are the [session management guide](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/session-management.md)
and [chat recording types](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/services/chatRecordingTypes.ts).

Goose documents Unix session records at
`~/.local/share/goose/sessions/sessions.db`, with older releases using JSONL
files in the same sessions directory. The database and legacy reader must
exclude configuration, keyring and provider secret stores. The authoritative
references are the [logging guide](https://github.com/aaif-goose/goose/blob/main/documentation/docs/guides/logs.md)
and the [session manager source](https://github.com/aaif-goose/goose/blob/main/crates/goose/src/session/session_manager.rs).
