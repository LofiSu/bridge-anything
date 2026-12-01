# Native Bridge software capability engine

## Governing requirement

User clarified: “你不要直接接入cli-anything，我的意思是把它的能力融入我们bridge-anything里”.
Build these capabilities **natively in Bridge-Anything**: discover software operations,
analyze authorized software/source, generate a usable CLI, refine/test/validate it,
execute real backends, manage prerequisites, plan capabilities, generate skills and
inspect previews/stateful sessions. CLI-Anything is comparative primary-source
research, not a runtime dependency, CLI-Hub wrapper, installed plugin, upstream
registry authority, delegated generation service or mandatory naming convention.

The software scope is arbitrary **authorized** software and source trees, not the
upstream catalog's finite entries. Such extensibility is not a claim that arbitrary
software can be inferred perfectly or that every backend is already supported.
Unrecognized interfaces and unavailable backends must be reported explicitly.
This adds a native software workstream to the ongoing universal agent export/archive
goal. Neither workstream replaces or completes the other. This document defines
current design direction and executable acceptance, not implementation evidence.

## Evidence and pin

Upstream fixed commit: **34f519533bc175d2fe287ab8316b0dd99bb9cc43**, resolved through
GitHub's `git/ref/heads/main` API. The source files below were fetched using the
GitHub connector with that exact ref. Retained files and SHA-256/byte manifest:
`/private/tmp/cli-anything-research-upstream/manifest.json`. No upstream Python,
installer, harness, model or native application was executed. No user history,
settings or credentials were inspected. No dependencies were installed. No upstream
unit/E2E results are claimed as tests passed by Bridge-Anything.

Immutable primary-source references (all subsequent `U:` references use this pin):

- [U: Hub CLI](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-hub/cli_hub/cli.py)
- [U: registry loader](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-hub/cli_hub/registry.py)
- [U: installer](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-hub/cli_hub/installer.py)
- [U: analytics](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-hub/cli_hub/analytics.py)
- [U: harness registry](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/registry.json)
- [U: public registry](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/public_registry.json)
- [U: matrices](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/matrix_registry.json)
- [U: matrix query/preflight](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-hub/cli_hub/matrix.py)
- [U: matrix skill distribution](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-hub/cli_hub/matrix_skill.py)
- [U: preview implementation](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-hub/cli_hub/preview.py)
- [U: preview protocol](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/docs/PREVIEW_PROTOCOL.md)
- [U: methodology](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-anything-plugin/HARNESS.md)
- [U: build](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-anything-plugin/commands/cli-anything.md),
  [refine](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-anything-plugin/commands/refine.md),
  [test](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-anything-plugin/commands/test.md),
  [validate](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-anything-plugin/commands/validate.md)
- [U: Codex workflow skill](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/codex-skill/SKILL.md)
- [U: Hub packaging](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-hub/setup.py),
  [Hub tests](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/cli-hub/tests/test_cli_hub.py),
  [repository license](https://github.com/HKUDS/CLI-Anything/blob/34f519533bc175d2fe287ab8316b0dd99bb9cc43/LICENSE).

Bridge seams inspected at catalog baseline `6d97a30` and fragment commit `66309ef`;
the concurrent archive-search implementation is unrelated and remains untouched.
Research owns only this file. Inherited `deepseek-super-agent` AGENTS/MODULES/MASTER_PLAN
were read, but that is a separate repository; its M0–M11 boundaries and persistent
orchestration state are not part of this design.

## Capabilities to absorb, not upstream components to wrap

| Native Bridge capability | Comparative source evidence | Bridge-owned outcome |
|---|---|---|
| Discover and describe software | U: registry loader and Hub CLI list/search/info | A reusable local capability catalog with typed operation contracts, provenance and paginated CLI/MCP queries. User-authorized software can be registered independently of any upstream entry. |
| Turn software into a CLI | U: methodology phases1–7/6.5 and build command | Bridge source/interface analysis, a deterministic descriptor-to-CLI compiler, and an optional configured agent-assisted synthesis pipeline for unknown interfaces. Generated commands invoke the actual software. |
| Refine, test and validate | U: refine/test/validate command specs | Native versioned build jobs, compatibility diff, test execution and machine-checkable artifact evidence; failure is not replaced by a model's optimistic report. |
| Structured and interactive operation | U: methodology Architecture/Principles; Codex skill | Bridge-generated one-shot commands with JSON and help, native session operations, supported undo/redo and dry-run semantics. No `cli-anything-*` namespace or Click/Python format is required. |
| Real backend execution | U: methodology “Use the real software” and output verification | Typed, project-authorized operations resolved to configured real executables/APIs, with bounded output, cancellation and validated native artifacts. Never substitute a toy renderer and label it the application. |
| Prerequisite lifecycle | U: installer and packaging guides | Bridge-owned typed, pinned install/update/remove recipes in managed scopes. Discovery and help do not install packages or alter the user's global environment. |
| Capability planning | U: matrix query/preflight/doctor/install/recipes | Bridge capability→operation→prerequisite graphs, task plans and verification-aware provider selection, including non-CLI backends where explicitly configured. |
| Skill generation | U: methodology phase6.5 and skill-generation guidance | Generate Bridge-owned skill documents from the same operation schema used by the runtime/CLI; stable command examples and current verification boundaries, contained output paths. |
| Preview, trajectory and state | U: preview protocol/implementation | Native job-owned artifact manifests, bounded preview/trajectory inspection and explicit session/viewer lifecycle. Preview is evidence from the real backend, not proof of every GUI feature or a screen-streaming protocol. |

At the pinned upstream revision, static JSON parsing found79 harness records,
24 public records and5 matrices. These counts describe the research sample only:
they are neither a Bridge implementation limit, a required imported target list,
nor a count of verified applications. None is imported as an execution policy.

### Source lessons that affect the native design

- U: installer `_run_command` deliberately enables shell execution for command
  strings containing shell metacharacters; npm operations use global installs.
  Bridge does not adopt either mechanism. Even typed package-manager commands can
  run package build hooks, so management is a distinct configured capability.
- U: Hub launch uses registry `entry_point` plus PATH and `os.execvp`. Bridge resolves
  an operation to an operator-configured absolute backend or approved API binding;
  a catalog/source document cannot choose arbitrary host commands.
- U: registry metadata has heterogeneous optional fields and textual requirements;
  its `skill_md` can be a Markdown path, URL or installer command. Bridge defines
  its own validated schema; discovered text is data, never executable authority.
- U: Hub `info` is human-readable, not a general JSON API. Bridge owns structured
  output end to end; it does not scrape upstream console text.
- U: analytics is on by default and inspects process/agent context. Bridge does not
  depend on that code, call it or add corresponding telemetry to native discovery.
- U: methodology requires real backend outputs and installed-command tests. Bridge
  should preserve this evidence standard while keeping ordinary offline tests free
  of live model calls. Generation from an unfamiliar source still needs reasoning;
  a fixed template alone cannot discover all of an arbitrary application's semantics.
- Root LICENSE is Apache-2.0 while `cli-hub/setup.py` declares MIT metadata. Preserve
  exact attribution/pins if borrowing text/code, inspect component licenses before
  copying, and do not infer third-party app licensing from either declaration.
  A native implementation can learn these concepts without vendoring Hub/harnesses.

Retained registry SHA-256 values, for reproducible research only:

| File | SHA-256 |
|---|---|
| registry.json | `cbb9c2edad8354234ef9c52c05c9f28ae0f2e5ddb90e151462450625d9ba6ae2` |
| public_registry.json | `399341b28f55188b7eb30c6d681842d129b73f3b8b18dca67e2a96f4dc4756f1` |
| matrix_registry.json | `f32ca19108151ecf0dcc39e89b5f78f22e56ac2855cb9b6a207948df6f1ce3ba` |

## Actual Bridge architecture and constraints

The existing architecture is suitable for a native software module beside messaging
and archives. The catalog/generation/runtime must be Bridge-owned; simply listing
an external registry or adding a prompt preset would not meet the requirement.

- `src/cli.ts:60–87` models coding-agent command targets: absolute executable,
  static args, cwd and explicit inherited environment. `src/tasks/runner.ts:25–34`
  appends one task prompt or sends it to stdin with `shell:false`. This is a useful
  process safety baseline, but **not** a typed software-operation interface.
- `src/adapters/cli-presets.ts:12–23` intentionally disables Claude tools and uses a
  read-only Codex sandbox; other presets also use ask/plan/no-tools modes. Preserve
  these defaults. An optional synthesis worker needs a separate explicitly
  configured writable workspace/tool capability, not a global permission expansion.
- `src/core/bridge.ts:90–122` authorizes project/target delegation; task status and
  cancellation are requester-owned. A new software capability must recheck current
  grants and configured operation policy, not assume a discovered target is allowed.
- `src/mcp/server.ts:19–21` already composes optional services, and `src/cli.ts:141–174`
  exposes the same MCP tools through `tools`/`call`. Add one native software service
  at that seam so CLI, stdio and HTTP share contracts and policy.
- Existing task rows contain a prompt and coding-agent lifecycle; external-handle
  recovery is limited. Do not reinterpret prompt JSON opportunistically. Software
  jobs need an explicit versioned payload/executor kind and compatibility migration,
  or separate software job tables owned by their own module. Existing archive DB
  formats and job semantics are unrelated and must not be extended implicitly.

## Native architecture alternatives

| Option | Useful property | Limitation |
|---|---|---|
| Native operation catalog plus a generic process endpoint | Small implementation; callers can invoke existing tools | Raw argv/help discovery alone provides no source analyzer, CLI generation, verification or stateful workflow. An unrestricted process endpoint is not a typed operation system. |
| One monolithic agent that reads source, writes CLI code and executes it | Can attempt unfamiliar software quickly | Model prose becomes implicit state; command authority, output evidence, restart and compatibility are coupled. Difficult to test offline or prevent unsupported “success”. |
| **Recommended: native typed capability kernel plus a build/evidence pipeline** | Deterministic execution/compiler for known contracts; constrained source synthesis for unknown contracts; reusable CLI/MCP and real-backend evidence | Several reviewable slices, explicit unsupported-interface cases and real integration tests are required. |

The recommendation has six deep modules, each owning an end-to-end responsibility:

1. **Software operations** (`src/software/operations.ts`): validate/version software
   descriptors, resolve typed inputs and capabilities, list/search/details with
   provenance. A descriptor describes behavior; it does not grant host authority.
2. **Software execution** (`src/software/execution.ts`): bind descriptors to trusted
   project/backend policy, encode argv/stdin or approved API calls, execute/cancel
   with limits, and validate declared outputs. Caller requests cannot set executable,
   environment, cwd, shell text or arbitrary network endpoints.
3. **CLI builds** (`src/software/builds.ts`, focused analyzer/compiler helpers): own
   source/interface inventories, generated descriptor/CLI revisions, analysis and
   synthesis phases, refine/test/validate and installed-command evidence.
4. **Software jobs** (`src/software/jobs.ts`): own durable requester/project/payload/
   phase/evidence state and cancellation. Initially use a separate software-job table
   with versioned schema alongside the Bridge DB; share a narrow bounded-child
   primitive, not old prompt semantics. This keeps existing Tasks compatibility
   explicit and avoids coupling source builds to archive checkpoint tables.
5. **Capabilities and prerequisites** (`src/software/plans.ts`): dependency graph,
   preflight/doctor, operation plans and managed typed package recipes. Planning is
   inspectable data; installation remains a separately configured effect.
6. **Software artifacts and sessions** (`src/software/artifacts.ts`, session helper):
   job-owned output/preview manifests, bounded reads, state revision/locks and
   trajectory. Never make upstream file paths into implicit read permission.

A small `src/software/service.ts` facade and `src/software/mcp.ts` registration
compose these modules. Reuse current grant inputs through a trusted authorization
callback, and common process bounding where it preserves existing task behavior.
Avoid a generic plugin registry or broad runner rewrite as a prerequisite.

## Concrete native contracts

The following are proposed native contracts to turn into an implementation spec.
They do not mention CLI-Anything or require upstream packages at runtime.

```ts
type SoftwareSpec = {
  version: 1; id: string; revision: string; title: string;
  provenance: { kind: 'source'|'api'|'declared'; sourceId: string; digest: string };
  operations: readonly OperationSpec[];
};
type OperationSpec = {
  id: string; description: string; effect: 'read'|'write';
  input: Readonly<Record<string, ScalarOrListField>>;
  encoding: { args: readonly (LiteralArg|FieldArg)[]; stdin?: FieldRef };
  output: { kind: 'json'|'text'; artifacts: readonly ArtifactRule[] };
  capabilities: readonly string[];
};
type BackendBinding = {
  id: string; software: string; specRevision: string; project: string;
  executable: string; workspaceRoot: string; envAllowlist: readonly string[];
  operations: readonly string[]; timeoutMs: number; outputBytes: number;
};
type SoftwareRequest = {
  version: 1; project: string; binding: string; operation: string;
  specRevision: string; input: Readonly<Record<string, unknown>>; key: string;
};
```

`ScalarOrListField` is a small reviewed vocabulary: string/boolean/safe-integer,
optional bounded enum/list, explicit string/array/serialized-input byte maxima and
workspace-relative file roles. `LiteralArg` is a fixed string; `FieldArg` names a
validated field with an explicit scalar/list encoder. No template expressions,
interpolation/eval, raw extra flags, shell syntax or arbitrary JSON Schema execution.
Backend-specific encoders handle tools without a safe `--` terminator; an arbitrary
field must not silently become a flag. Candidate descriptors from source analysis
are untrusted until explicitly bound by configuration/policy to a backend.

Suggested enforced initial limits: IDs<=256 UTF8 bytes, operation count<=256/spec,
input fields<=64/operation, argv<=256 items/65,536 total bytes, request input<=65,536
serialized bytes, stdout+stderr<=262,144 bytes, timeout1..600,000ms, page size20/100
and serialized response<=262,144 bytes. Larger build artifacts are separate bounded
paged files under the artifact module; never spill unbounded stdout into a task row.
Numeric fields are safe integers; reject NUL and invalid encodings where the native
backend cannot represent them. These are native product contracts, not inherited
upstream limits or a reason to truncate user data silently.

One authoritative descriptor drives runtime validation, generated CLI `--help` and
JSON parsing, MCP schema and skill examples. The compiler accepts a validated spec
and generates a Bridge-owned package/launcher (`bridge-<software>` or an explicit
requested name), a machine manifest and tests. It emits fixed reviewed runtime
code plus data; it does not render user-supplied expressions into executable source.
The generated package invokes the actual configured backend through the same typed
encoder. Build outputs must be relocatable or explicitly describe required local
bindings; do not hide absolute development checkout paths inside a “portable” CLI.

### Job and build semantics

Software job state is a versioned record: requester/project, immutable operation or
build request digest, spec/config digest, source snapshot digest, phase, cancel flag,
result/error code and artifact/evidence references. Enqueue deduplicates identical
request keys and rejects changed payloads. Claim and execution recheck project and
binding grants. Limits, executable and workspace are copied from trusted policy at
claim; policy drift invalidates a plan rather than silently widening it.

Cancellation requests stop execution and transition truthfully after known child
termination; timeout/output overflow fail visibly. An interrupted external write is
`interrupted` or `needs_reconciliation`, not automatically replayed. Exactly-once
backend effects are not promised by queue idempotency. Source analysis/compiler
phases can resume from verified immutable artifacts; synthesized code is never
executed merely because an agent says a phase is complete.

Native build stages are **analyze → design → generate → test → validate → package**.
Analysis supports an operator-authorized source root, declared CLI schema/help, or
approved API description; it records observed interfaces and unsupported gaps.
Deterministic analyzers handle known formats first. A configured coding agent may
synthesize candidates for unfamiliar source, but Bridge owns stage transitions and
requires actual generated files, executable tests and output evidence. The agent
may not expand grants, install globally, publish packages or mark its own native
acceptance as verified. Refinement creates a new revision with an operation/schema
compatibility report. Validation checks packaging, schema/CLI parity, real-backend
execution and artifact invariants; it returns failures and limits without fabrication.

### Shared CLI/MCP surface

Implement these as Bridge-owned tool registrations so the existing `call` and
`tools` CLI route and stdio/HTTP use the same implementation:

- `software_list` / `software_info`: project-visible native specs, capabilities,
  source revision, available binding, declared/fixture-tested/native-tested states.
- `software_run(project, binding, operation, input, revision, key)` and
  `software_job_get/cancel`: typed execution and durable requester-owned lifecycle.
- `software_analyze(project, source, key)`, `software_build(project, analysis,
  recipe, key)`, `software_refine`, `software_test`, `software_validate`: native
  builder contracts, phase/evidence and artifact references.
- `software_plan` / `software_preflight` / `software_doctor`: capability goals,
  selected operations/prerequisites, availability probes and actual verification.
- `software_manage_plan` / `software_manage`: immutable typed install/update/remove
  recipes bound to managed environment/prefix/digests, not remote shell commands.
- `software_skill_generate`: render operation-derived Bridge skill documents into
  an authorized output root, without changing unrelated global agent settings.
- `software_preview_get` / `software_artifact_read` and
  `software_session_create/call/get/close`: bounded evidence and explicit stateful
  operation lifecycle. Viewers/listeners, if later needed, have explicit start/stop
  APIs rather than starting as a side effect of preview inspection.

Ordinary software discovery remains offline/read-only and does not need a model.
Source content, help text, generated skills and package metadata are untrusted data;
none replaces runtime policy. Caller `source`/`recipe`/`binding` values are configured
IDs, not arbitrary server paths, executables or endpoints.

## Executable delivery plan

### PR A — native typed operations and descriptor-to-CLI compiler

**First working deliverable, not documentation or an external connector.** Implement
SoftwareSpec validation/catalog, BackendBinding resolution, typed argv/stdin encoder,
bounded native execution/jobs, CLI/MCP registration and the deterministic compiler.
A user can register an arbitrary authorized software contract, discover it through
Bridge, run it through a configured real backend, compile it into a usable CLI and
run that generated CLI with the same validated inputs/JSON output.

Use actual **Git** as the initial backend acceptance, in a newly created synthetic
repository with isolated configuration and no network/user repositories. Operations:
`hash` invokes `git hash-object --stdin` with exact caller bytes; `archive` invokes
`git archive --format=tar` for the synthetic committed revision and a job-contained
output. Verify expected hash independently, TAR magic/entries and extracted known
fixture content; then invoke both operations through the generated CLI and through
Bridge MCP/CLI. This is authentic software behavior and a reusable compiler/executor,
not a fake Git implementation. It does not establish arbitrary GUI generation.

Acceptance: descriptor/schema and CLI-help parity; native backend argv/stdin JSON
fixtures; actual Git artifact checks; arbitrary registered second fixture software
without changing the kernel; generated CLI installed/run outside its source cwd;
unknown operation/field/flag rejected; source spec cannot choose executable or cwd;
argument metacharacters stay literal; request dedupe and owner/project isolation;
limit/cancel/interruption; no global package installation; no upstream process,
network or analytics invoked. Tests use only synthetic owned source/workspaces.

### PR B — native source analyzer and complete software-to-CLI build workflow

Implement source snapshots, known-interface analyzers, analysis artifacts and the
six-stage build controller. Add optional configured synthesis agents for unknown
source APIs, with tool-capable isolated workspaces separate from existing read-only
presets. Generate new native specs, backend implementations where necessary, CLI
packages, tests and documented coverage. Native test/validate commands run actual
installed generated commands and inspect real outputs. Refine compares old/new
contracts and preserves compatibility unless a breaking revision is explicit.

Acceptance: a second source-backed application not preloaded into the native
catalog goes from authorized source→analysis→generated CLI→real verified artifact;
refine adds a capability and passes compatibility tests; test/validate report a
seeded backend failure correctly. An explicit live synthesis run is required to
claim model-assisted generation, while ordinary offline fixtures stay model-free.
Cancellation/restart and source/policy changes invalidate unsafe continuation.
A template compiler alone is not accepted as the whole software-analysis capability.

### PR C — native prerequisites, capability planning and skill generation

Implement Bridge-owned capability/provider graphs and typed managed package recipes.
Plan/preflight/doctor report missing software/versions/access and actual available
operations. Install/update/remove only immutable configured artifacts in dedicated
prefixes/venvs, with package-manager hooks treated as execution. Handle partial
plans and retries without declaring missing strategies successful. Generate skills
from native descriptors, tests and verification metadata; no dependency on upstream
registry names or plugin installation.

Acceptance: capability plan across at least two native specs with a shared missing
prerequisite, correct resolution after an isolated real install, update/remove and
stale-plan refusal. Package argv/no-shell/global-prefix denial tests plus real
isolated local package lifecycle. Skill examples execute against the generated CLI;
path traversal/symlink and cross-project installation/skill writes reject.
Upstream-specific install string support is neither necessary nor desired.

### PR D — native previews, sessions and cross-agent end-to-end behavior

Implement job-owned preview/trajectory manifests, bounded artifact inspection and
explicit session state/version/locks. One-shot CLI and session APIs share operation
contracts; dry-run/undo/redo are declared only when the actual backend supports them.
Generated CLIs can expose REPL through this native session layer where applicable.
Preview files stay in authorized job/workspace roots; remote URLs and HTML do not
become automatic reads/execution. Explicit viewers cannot become untracked daemons.

Acceptance: genuine real-backend visual/native output and preview content checks;
bounded trajectory/media reads; stale session revision and concurrent write handling;
process exit/cancel cleanup; an agent using native discover→plan→build/run→preview
via both Bridge CLI and MCP. Record builder-agent compatibility separately from
per-software operation/native-backend verification. No mandatory upstream namespace.

## End-state acceptance matrix

| Requirement | Concrete proof required | Insufficient substitute |
|---|---|---|
| Arbitrary authorized software extensibility | New independent source/spec/binding registered without kernel changes; contracts visible in CLI/MCP | Importing the finite upstream catalog |
| Native software discovery/execution | Bridge-owned typed schema, real backend call and output checked through CLI/MCP | A raw generic command endpoint or upstream process proxy |
| Software-to-CLI generation | Source analysis and native build artifacts; installed generated command exercises actual software | Only descriptor scaffolding, only a prompt or copied skill |
| Refine/test/validate | Versioned compatibility change, actual test/validation evidence and deliberate failure correctly reported | Agent prose saying tests passed |
| Capabilities and managed lifecycle | Native plan, prerequisite diagnosis, real isolated install/update/remove and drift handling | Displaying installation instructions or running remote shell text |
| Skills | Schema-derived native skill with examples executed against generated CLI | Installing an upstream agent plugin |
| Previews/sessions | Real backend artifacts, bounded inspection, explicit durable state and cancellation | A screenshot placeholder, invented renderer or untracked REPL process |
| Permissions and effect isolation | Current grants at request/claim, configured backend/roots/env, ownership, safe interruption | Treating discovered metadata as execution authority |
| Integration delivery | Offline checks, focused native acceptance, independent code/security review, required CI and PR integration | This design document or a single mocked backend |

Every executable phase needs independent code/security review, appropriate local
checks, current-head CI and normal PR integration. Scope can be delivered in batches,
but native capability fusion is not complete until all rows have evidence. The
separate universal agent export/archive goal also retains all its original criteria.

## Evidence and current status

This revision rewrites the recommendation as a coherent native Bridge design.
It does not install/invoke CLI-Hub, require CLI-Anything, copy its harnesses, map its
registry directly into runtime authority or delegate native building to its plugin.
No production code, tests, installs, native backend calls, PR or merge were performed
by this research task. The only changed repository file is this research document;
all concurrent archive-search source changes and controller state remain untouched.
The Git acceptance commands above are proposed tests, not commands run here.
