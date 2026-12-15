# Native Export Continuous Iteration Plan

Status: active

This plan continues the export work defined by PR #254. The completion rule
remains the full registered-agent inventory, with an implemented authorized
reader or recorded evidence that the native source is unavailable. A generic
importer, a Bridge conversation export, or a fixture-only result does not close
an agent row.

## Current baseline

The generated matrix in [`EXPORT_MATRIX.md`](EXPORT_MATRIX.md) is the source for
the current registration count and reader status.

- 96 registered agents are tracked.
- 22 registered agents have an implemented native reader.
- 74 registered agents remain pending source investigation.
- Four rows are counted as natively installed and locally verified by the matrix.
- The mainstream synthetic regression index is
  [`EXPORT_REGRESSION_MATRIX.json`](EXPORT_REGRESSION_MATRIX.json).

The first iteration delivered the matrix generator, stale-data checks and
regression links. It did not claim live installation coverage.

The Batch B installation probes and Claude/Codex/Pi/OpenCode native-local captures are recorded in
[`inventory/native-local-verification.md`](inventory/native-local-verification.md).
Pi is now native-local verified.

## Operating rules

1. Work in small source-family batches. Each batch has one owner, one base
   commit and one disjoint write scope.
2. Investigate the native storage or authorized API before writing an adapter.
   Record the vendor version, source boundary, schema evidence and unsupported
   areas in `docs/inventory/`.
3. Preserve evidence levels independently.
   `pending` means no usable source contract, `fixture` means a pinned or
   synthetic schema test, `native-local` means a local source capture was read,
   and `unavailable` means the source boundary was investigated and cannot be
   authorized or read with the available interface.
4. Every reader must expose bounded pagination, stable source identity,
   source-change detection, credential filtering, per-record failure facts and
   authorization before source I/O.
5. Every completed batch updates the coverage table, regenerates the matrix,
   adds regression tests and records limits. A green test does not promote a
   fixture row to native-local evidence.

## Iteration loop

### 1. Reconcile

Run the following before selecting work.

```text
pnpm export:matrix:check
pnpm typecheck
git status --short
git log --oneline -5
```

Confirm that the selected agent is still pending, that no existing source kind
already covers it, and that the configured source identity does not overlap an
existing archive or source root.

### 2. Investigate

Produce a short source note before implementation.

- Native storage paths, API endpoints or documented export interfaces.
- Version and commit used as schema evidence.
- Conversation, message, raw-record and attachment boundaries.
- Authentication stores that must never be read or copied.
- Migration, active-branch, external-media and malformed-input behavior.
- A decision of `implement`, `share-family`, `unavailable` or `pending-owner-input`.

### 3. Implement

Keep the adapter and its tests in one small PR. Reuse the catalog, chunk store,
authorization and CLI/MCP orchestration. Do not add a source kind when an
existing reader is correct and the row only needs a profile alias or evidence
update.

### 4. Verify

Required checks for every adapter batch are `pnpm typecheck`, `pnpm build`,
`pnpm test`, `pnpm export:matrix:check` and `git diff --check`. Tests must cover
at least one normal history, multiple pages or files, a changed source, a bad
record, credential filtering, authorization and offline query behavior. Add
attachments only when the native source provides bytes through an authorized
and bounded path.

Use Node 22 and `umask 022` for the repository gate. Tests run against
synthetic or pinned fixtures unless the matrix explicitly records a native-local
capture. Never place real account data or credentials in fixtures.

### 5. Review and integrate

Each PR receives an independent correctness review. Add a security review for
filesystem, credentials, authorization, untrusted records or network access.
Merge only after required checks are green and the coverage, inventory and
regression documents agree with the implementation.

## Priority queue

### Batch A: evidence and shared regression maintenance

Completed on 2026-12-12.

- Generate and validate the 96-row registration matrix.
- Index the Claude, Codex, Pi, Hermes and OpenCode mainstream regression paths.
- Keep the matrix and regression-link checks in the normal developer workflow.

### Batch B: native-local verification of existing mainstream readers

Completed for the available local sources on 2026-12-15. Select at most three
agents per future PR.

1. Claude Code, Codex CLI and Pi.
2. Gemini CLI, OpenCode and Goose.
3. Cline, Qwen Code and Kimi Code.

For each selected agent, capture only the minimum local history needed to prove
the reader against an installed version. Record the exact version and whether
attachments, active branches, migrations and external media were observed.
Keep live verification separate from adapter changes when the source is already
implemented.

This checkpoint promoted Claude Code, Codex CLI, Pi and OpenCode to `native-local`.
Gemini CLI and Goose remain fixture-verified only because neither CLI was
installed in the verification environment.

### Batch C: installed-source verification and shared job/scale completion

Start with installed-source verification for Gemini CLI and Goose, then run the
shared contract work when write scopes are separate.

- Durable export progress and cancellation for long native reads.
- Resume behavior across process restart and source revision changes.
- Memory and response-envelope measurements for large histories.
- Attachment retry, hash verification and missing-capability reporting.
- CLI, stdio MCP and HTTP MCP parity for each newly published source.

This batch closes shared contract gaps. It does not increase the number of
supported agents by itself.

### Batch D: high-value pending registrations

After source investigation, prioritize agents with a local, versioned and
authorized history source. Candidate groups are OpenCode schema compatibility,
Qoder and WorkBuddy families, Cursor variants, Copilot variants, OMP, Vibe,
Grok Build/App and other rows
whose neighboring source evidence already exists. Confirm family equivalence
before sharing a reader.

DeepSeek, desktop variants and rows with only MCP or ACP routing evidence remain
pending until a native history interface is documented and testable.

### Batch E: long-tail inventory closure

For every remaining pending row, record one of the following outcomes.

- Implemented reader with pinned schema evidence.
- Shared reader with explicit format equivalence.
- Authorized source unavailable, with evidence and required owner action.
- Pending investigation, with the next concrete source to inspect.

The project cannot declare the universal export goal complete while rows remain
unclassified.

## Definition of done for a batch

A batch is complete only when all of these are true.

- The source contract and provenance are recorded.
- The reader or unavailable-source decision is implemented and authorized.
- Normal, paged, changed, malformed and unauthorized cases are tested.
- Raw records are filtered without losing declared provider data.
- Attachment and external-media limits are explicit.
- CLI, stdio MCP and HTTP MCP behavior is covered where the source is exposed.
- `docs/EXPORT_COVERAGE.md`, generated matrix and regression index agree.
- Typecheck, build, full tests and independent review pass.
- The next batch has a named scope and a concrete acceptance test.

## Per-batch record

Use this structure in the progress log or PR description.

```text
Batch: <short name>
Base: <main commit>
Sources: <registered agents and source kinds>
Decision: <implement | share-family | unavailable | pending-owner-input>
Evidence: <fixture | native-local | unavailable>
Schema/version: <pinned source and revision>
Implemented: <files and tools>
Limits: <size, records, pages, attachments, media>
Checks: <commands and observed results>
Review: <correctness/security/QA findings>
Remaining: <explicit gaps>
Next: <single next operation>
```

## Immediate next operation

Batch B is complete for the available Claude Code, Codex CLI, Pi and OpenCode
sources. Resume with one of these concrete operations.

- Install or expose Gemini CLI and Goose sources, then run their existing
  producer capture checks.
- If neither source is available, record the owner decision and leave the rows
  pending without claiming native support.

OpenCode's event-log reader is implemented and verified. No further OpenCode
runtime work is required for this checkpoint.
