# Magpie agent coverage

The [inventory](inventory/magpie-agents.json) tracks all 96 statically
registered built-in constructors from Magpie commit
[`95fe124`](https://github.com/yetone/magpie/blob/95fe12464144898126db2056c5ad7963696ef122/internal/agent/agents.go).
Magpie can add profile variants and plugin agents at runtime. Those entries
must be inventoried where installed; each registered Bridge identity still
gets its own connection. The inventory is a coverage checklist.

For each entry, verify native MCP discovery and a durable Bridge tool call
where the client exposes MCP. Verify delegated execution where the product
exposes a documented headless or API interface. Record the version and
the evidence for each capability. A desktop connector can use its own MCP
configuration or Magpie's Library. Configure one Bridge entry per Agent
identity to preserve caller attribution. Registering a shared Bridge entry
for multiple clients would give them the same Bridge identity.

## Newly requested agents

- OpenCode 1.19.6 connected to Bridge over native stdio MCP in an isolated
  configuration. The `opencode` Worker preset uses `run` with one positional
  prompt. The ACP Worker completed a task with a local streaming model, and
  OpenCode executed a model-requested Bridge MCP send with durable delivery.
  OpenCode 2.2.6 also completed an ACP task with a stdio connector
  supplied only through `acpMcpServers`. Its native tool call returned the
  exact persisted Bridge message ID to the local scripted model.
  Authenticated provider execution remains pending.
- DeepSeek Harness 0.2.2-rc.5 ships a CLI that documents stdin in the
  headless profile. The `deepseek-harness` preset uses that entry point.
  Native MCP initialization and tool listing passed. The ACP Worker completed
  a task using a local streaming DeepSeek Messages endpoint. Live provider
  execution remains pending.
- WorkBuddy desktop 5.11.3 trusted the native MCP connector and executed
  a model-driven reply that appeared in the peer inbox. WorkBuddy AI has a
  separate Magpie entry and a documented MCP configuration. Its native
  round trip remains unverified. Worker delegation remains unverified for
  both editions. See [the WorkBuddy test and setup](#workbuddy-and-workbuddy-ai-mcp).
- Keyorder is an explicitly requested entry. Its exact product and official
  interface have yet to be identified from the name.

[Magpie Library documentation](https://usemagpie.ai/docs/library) ·
[OpenCode MCP documentation](https://opencode.ai/docs/mcp-servers/) ·
[DeepSeek Harness CLI reference](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/reference/README.md) ·
[Magpie WorkBuddy guide](https://usemagpie.ai/docs/workbuddy)


## OpenCode ACP session registration

Set `args: ["acp"]` and `promptMode: "acp"` on the OpenCode target. Declare
the stdio connector under `acpMcpServers` with the `opencode` principal.
The isolated fixture authorizes only `bridge_send_message` in OpenCode's
permission settings and has no preconfigured MCP server.

```sh
node scripts/verify-native-agent.mjs opencode-acp-mcp /absolute/path/to/opencode
```

## DeepSeek Harness MCP

Apply an explicit Cordis patch to the desired profile:

```yaml
- insert:
    - id: bridge-anything
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: bridge
        transport: stdio
        command: /absolute/path/to/node
        args:
          - /absolute/path/to/bridge-anything/src/cli.ts
          - mcp
          - /absolute/path/to/bridge.json
          - deepseek-harness
```

Use `dsh --profile headless --patch ./bridge.patch.yml --dump-config` to
check composition. The installed 0.2.2-rc.5 client sent initialization and
`tools/list` over stdio with this patch in a temporary Harness home.
For ACP delegation, set `args: ["--profile", "acp"]`,
`promptMode: "acp"`, and pass the stdio Bridge connector in
`acpMcpServers`. DeepSeek Harness 0.2.2-rc.5 completed the task without a
Cordis patch or a globally registered connector. Its local scripted
DeepSeek Messages model received the exact ID persisted in the peer inbox.

The headless test reached the DeepSeek credential check. See the ACP
verification below for the successful local model round trip. In a separate
headless test a local model requested a Bridge MCP send, the peer inbox
received one message, and the model received the tool result.

```sh
node scripts/verify-native-agent.mjs dsh-mcp /absolute/path/to/dsh
node scripts/verify-native-agent.mjs dsh-acp-mcp /absolute/path/to/dsh
```

## WorkBuddy and WorkBuddy AI MCP

WorkBuddy desktop exposes local and cloud MCP connectors in the app.
Tencent also publishes an outbound integration for **WorkBuddy Enterprise
Managed Agents**. Its control plane creates a session and obtains a token.
Its ACP data plane pairs an SSE stream with JSON-RPC HTTP requests. Treat
this as a separate hosted transport and track its execution evidence
separately from desktop MCP.

- [Tencent WorkBuddy desktop MCP setup](https://docs.ardot.tencent.com/ardot-mcp/ide-integration.html)
- [Tencent WorkBuddy Managed Agents connection flow](https://cloud.tencent.com/document/product/1831/140759)


Add a server with `type: "stdio"`, `command`, and `args` under
`mcpServers` in the app's `mcp.json`. For WorkBuddy, the file is in
`WORKBUDDY_CONFIG_DIR` or `~/.workbuddy`. For WorkBuddy AI it is in
`~/.workbuddy-ai`. Use a separate Bridge principal for each. Enable the
server in the corresponding app to approve its command.

In WorkBuddy 5.11.3, the desktop path is **Experts · Skills · Connectors →
Connectors → Custom connectors → Add MCP**. The editor identifies
`~/.workbuddy/mcp.json` as its configuration file. Prepare a disposable
message and connector entry, then merge only the generated server entry into
the editor and send the generated task prompt in a new test chat.

```sh
node scripts/verify-workbuddy.mjs prepare
node scripts/verify-workbuddy.mjs prepare workbuddy-ai
node scripts/verify-workbuddy.mjs check /absolute/path/to/generated-fixture
```

Choose one prepare command for the edition you are testing. The check
requires exactly one reply from that edition in the original conversation.
Both fixture identities passed with a generic stdio MCP client.
WorkBuddy desktop 5.11.3 saved and trusted the generated connector and
reported all 11 tools enabled. A live desktop task then called Bridge's
`reply` tool. The peer inbox contained one reply attributed to WorkBuddy,
with the same conversation ID and the marker sent in the desktop prompt.
The CodeBuddy Lite runtime bundled with WorkBuddy 5.11.3 also completed
a Bridge Worker task and sent a model-requested MCP message with an
isolated loopback provider. For this build on macOS, use the absolute Node
executable and the installed bundle as an explicit Worker command:

```json
{
  "command": "/absolute/path/to/node",
  "args": ["/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs", "--print", "--tools", "", "--output-format", "text"],
  "promptMode": "stdin",
  "cwd": "/absolute/path/to/project",
  "inheritEnv": ["PATH", "HOME", "CODEBUDDY_CONFIG_DIR", "CODEBUDDY_API_KEY", "CODEBUDDY_MODEL", "CODEBUDDY_BASE_URL"]
}
```

The acceptance test used the CodeBuddy fixture identity and separate
profiles. The entry point is an app bundle path specific to that build.
Delegation into the running WorkBuddy graphical app and the separately
hosted Managed Agents API remain unverified.

[Magpie's pinned MCP target configuration](https://github.com/yetone/magpie/blob/6dcac2a08bef7ff03ff0c4e7876ff2b8117cf1b8/internal/library/targets.go)

## Generate separate Magpie registrations

Use the current CLI to produce a JSON plan for agents that Magpie's Library
can configure:

```sh
bridge-anything magpie-plan ./bridge.json claude=claude codex=codex dsh=deepseek-harness
```

Use canonical Magpie Agent IDs and a distinct Bridge principal for each.
Magpie 0.1.4174 resolves `cursor-agent` and `Cursor` to the same
`cursor` target. Use `cursor` once for that client. The planner rejects
case-only duplicates for plain IDs. Use canonical IDs when entering aliases
or profile mappings.
The command validates the principals against the Bridge config and prints
argument arrays. It does not run Magpie or write agent settings. Each array
targets one Magpie agent and marks the entry local to this machine. Review
the arguments before running a registration, then verify the connection
in that agent.

The inventory also records 44 literal Agent IDs with an MCP file mapping
in the pinned Magpie Library source. This includes PI-Desktop and the
`omp` mapping delegated to its profile-aware helper. This count excludes dynamic
profiles, plugins, aliases, shared configurations and WSL targets. It
describes configuration paths; each Agent still needs a connection check.
The planner accepts profile IDs such as `hermes#profile-name`. Magpie
0.1.4174 accepted the default Hermes target but rejected a named Hermes
profile created in the same isolated home. Hermes 0.18.2 registered the
named profile directly and discovered all 11 tools:

```sh
hermes --profile bridgefixture mcp add bridge-profile --command /absolute/path/to/node --args /absolute/path/to/bridge-anything/src/cli.ts mcp /absolute/path/to/bridge.json profile
hermes --profile bridgefixture mcp test bridge-profile
```

In this example, `profile` is a separate Bridge principal. Hermes wrote
the connector only to the named profile's configuration. In separate local
model fixture runs, the named profile completed a Worker task and dispatched
`send_message` under its own Bridge principal. The peer inbox received one
message and the tool result returned to the model.

```sh
node scripts/verify-native-agent.mjs hermes /absolute/path/to/hermes --named-profile
node scripts/verify-native-agent.mjs hermes-mcp /absolute/path/to/hermes --named-profile
```

For session-scoped registration, use a Worker with `args: ["acp"]`,
`promptMode: "acp"`, and the stdio Bridge connector in `acpMcpServers`.
For a named Hermes profile, use `args: ["--profile", "bridgefixture", "acp"]`.
In both cases, Hermes 0.18.2 discovered the connector passed at session
creation, sent through its native tool path, and returned the persisted
message ID to the local scripted model. Bridge saved the final task
reply. The test does not pre-register a global connector.

```sh
node scripts/verify-native-agent.mjs hermes-acp-mcp /absolute/path/to/hermes
node scripts/verify-native-agent.mjs hermes-acp-mcp /absolute/path/to/hermes --named-profile
```

## Cursor CLI

Set the target's preset to `cursor` for one-shot read-only Ask-mode tasks.
Cursor CLI version 2026.10.22-27dcf5f advertises the preset flags and
recognized a Bridge server in a temporary project's `.cursor/mcp.json`.
In an isolated user directory, explicitly approving the test server enabled
native tool discovery. The Bridge process observed initialization and
`tools/list`, and Cursor listed all 11 tools. Running an authenticated
Worker task and dispatching a model-requested tool remain pending. The
authenticated smoke reached the Cursor service, where Auto reported an
exhausted weekly quota. The optional Worker check trusts only the temporary
workspace it creates:

```sh
node scripts/verify-native-worker.mjs --cursor /absolute/path/to/cursor-agent
```

```sh
cursor-agent mcp enable bridge
cursor-agent mcp list-tools bridge
```

[Cursor CLI and MCP documentation](https://cursor.com/docs/cli/using)

## Check a Magpie registry revision

Run the inventory checker with the registry and target files from the same
Magpie commit. It reports added and removed entries and exits nonzero on
drift. Review both changes when updating the pinned revision.

```sh
node scripts/check-magpie-inventory.mjs /path/to/magpie/internal/agent/agents.go /path/to/magpie/internal/library/targets.go
```

## CodeBuddy Code CLI

Set the target's preset to `codebuddy` for one-shot stdin execution with
the built-in tools disabled. CodeBuddy Code 2.187.0 reported the Bridge
server connected from an isolated `CODEBUDDY_CONFIG_DIR` using:

```sh
codebuddy mcp add --scope user bridge -- /absolute/path/to/node /absolute/path/to/bridge-anything/src/cli.ts mcp /absolute/path/to/bridge.json codebuddy
codebuddy mcp list
```

The installed CodeBuddy Code CLI and WorkBuddy desktop are separate coverage
entries. CodeBuddy Code 2.187.0 also completed a Worker task with the
official third-party model environment settings and a local streaming
OpenAI-compatible fixture. The same CLI executed a model-requested MCP
send using delayed tool discovery and dispatch. Bridge persisted exactly one
peer message, and the tool result returned to the model.

```sh
node scripts/verify-native-agent.mjs codebuddy /absolute/path/to/codebuddy
node scripts/verify-native-agent.mjs codebuddy-mcp /absolute/path/to/codebuddy
```

[CodeBuddy model environment settings](https://www.codebuddy.ai/docs/cli/env-vars)

[CodeBuddy Code CLI reference](https://www.codebuddy.ai/docs/cli/cli-reference)

## Qoder CLI

Qoder CLI 1.1.101 connected to Bridge stdio MCP in a disposable user
directory. The Bridge process observed `initialize`,
`notifications/initialized`, and `ping` from the native client.

```sh
qoder mcp add bridge -- /absolute/path/to/node /absolute/path/to/bridge-anything/src/cli.ts mcp /absolute/path/to/bridge.json qoder
qoder mcp list
```

For Worker execution, configure the Qoder binary with `args: ["--acp"]`
and `promptMode: "acp"`. Allowlist `QODER_PERSONAL_ACCESS_TOKEN` in the
target's `inheritEnv` for token-based authentication. The isolated Qoder
1.1.101 probe negotiated ACP v1 and advertised `qodercli-login`. Session
creation returned authentication required without credentials. Authenticated
Worker execution and model-driven MCP calls remain pending. The requested
Keyorder entry still requires separate evidence.

Qoder CLI CN 1.1.101 was verified separately with the official
`@qodercn-ai/qoderclicn` distribution. In an isolated home the same
registration and listing commands, using `qoderclicn` and the Bridge
principal `qodercn`, connected to Bridge and sent `initialize`,
`notifications/initialized`, and `ping`. A separate `qoderclicn --acp`
probe negotiated ACP v1 and advertised `qoderclicn-login`. Session creation
required authentication. Model-driven execution remains pending.

- [Qoder CN MCP configuration](https://docs.qoder.cn/en/cli/mcp-reference)

- [Qoder MCP configuration](https://docs.qoder.com/cli/mcp-servers)
- [Qoder ACP documentation](https://docs.qoder.com/cli/acp)

## Gemini CLI, Qwen Code, and Goose

The `gemini`, `qwen`, and `goose` Worker presets pass one prompt over
stdin. Gemini CLI 0.71.1 and Qwen Code 0.29.0 both reported Bridge connected
over native stdio in temporary projects with isolated settings. Gemini
required trusted-folder configuration for the fixture. Qwen required
approval of the specific Bridge registration. Goose 1.61.1 ran the stdin
preset and completed MCP initialization and tool listing using a temporary
`GOOSE_PATH_ROOT` and an explicit stdio extension. Its model endpoint was
intentionally unavailable in that check. Gemini CLI subsequently completed a
Worker task through its stdin preset using a local Gemini streaming endpoint.
The fixture uses a disposable workspace with explicit trust and API-key
authentication configured for the local endpoint. A separate run verified a
model-requested `send_message` through native MCP, exactly one durable
peer message, and the tool result returned to Gemini's model endpoint. Qwen Code also
completed this MCP round trip using native deferred tool discovery and
dispatch, with the test invocation allowing the Bridge send tool. Goose
1.61.1 completed the same round trip using only the Bridge stdio extension.

```sh
node scripts/verify-native-agent.mjs gemini /absolute/path/to/gemini
node scripts/verify-native-agent.mjs gemini-mcp /absolute/path/to/gemini
node scripts/verify-native-agent.mjs qwen-mcp /absolute/path/to/qwen
node scripts/verify-native-agent.mjs goose-mcp /absolute/path/to/goose
```

- [Gemini CLI headless reference](https://geminicli.com/docs/cli/headless/)
- [Qwen Code headless reference](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)
- [Goose stdin and CLI execution reference](https://github.com/aaif-goose/goose/blob/main/documentation/docs/guides/running-tasks.md)

Qwen Code 0.29.0 also supports direct user-level registration. This is a
verified route for Magpie 0.1.4174, which refused its Qwen Library target
even with the Qwen executable on PATH and an isolated settings file present.

```sh
qwen mcp add --scope user bridge /absolute/path/to/node /absolute/path/to/bridge-anything/src/cli.ts mcp /absolute/path/to/bridge.json qwen
qwen mcp list
```

The native command reported Bridge connected, and the stdio observer
recorded the initialization exchange. Grant the `qwen` principal access
to the intended Bridge project before registration.

## Cline CLI and Kimi Code

The `cline` Worker preset uses Cline's plan mode. Cline 3.0.76 completed
the native MCP handshake and tool listing before the provider rejected the
unauthenticated fixture request. The test used a temporary `CLINE_DIR` and
its `data/settings/cline_mcp_settings.json`. In a separate test, Cline
completed a Worker task through its plan-mode preset, using a local streaming
model configured with `cline auth`. In a model-requested MCP test, the peer
received exactly one message from Cline and the tool result returned to the
model. The isolated profile preapproved only the Bridge send tool.

```sh
node scripts/verify-native-agent.mjs cline /absolute/path/to/cline
node scripts/verify-native-agent.mjs cline-mcp /absolute/path/to/cline
```

The `kimi` Worker preset uses Kimi Code 2.x's one-shot `--prompt` interface.
The official 2.8.1 binary completed MCP initialization and sent
`tools/list` from a temporary `KIMI_CODE_HOME` containing `mcp.json`. The
test used a model endpoint on an unavailable loopback port. Kimi 2.8.1
rejects combining `--plan` and `--prompt`. Its preset leaves approval
behavior to the CLI's configuration and adds no approval override. The real
CLI also executed a model-requested Bridge MCP send against a local model
fixture. The peer received exactly one Kimi message, and the tool result
reached the model.

```sh
node scripts/verify-native-agent.mjs kimi-mcp /absolute/path/to/kimi
```

- [Cline CLI overview](https://github.com/cline/cline/blob/main/docs/usage/cli-overview.mdx)
- [Kimi Code 2.x MCP configuration](https://moonshotai.github.io/kimi-code/en/customization/mcp)

## Shared ACP execution adapter

Targets with a native ACP stdio entry point can declare `promptMode: "acp"`
and their documented start arguments. The adapter uses ACP v1 and the
official TypeScript SDK. Kimi Code 2.8.1, Goose 1.61.1, Qwen Code 0.29.0,
and OpenCode 1.19.6 each accepted a Worker task through a real ACP session and returned the expected durable
result using a deterministic HTTP model fixture. Reproduce with:

```sh
node scripts/verify-native-agent.mjs kimi /absolute/path/to/kimi
node scripts/verify-native-agent.mjs goose /absolute/path/to/goose
node scripts/verify-native-agent.mjs qwen /absolute/path/to/qwen
node scripts/verify-native-agent.mjs opencode /absolute/path/to/opencode
node scripts/verify-native-agent.mjs opencode-mcp /absolute/path/to/opencode
node scripts/verify-native-agent.mjs dsh /absolute/path/to/dsh
```

DeepSeek Harness 0.2.2-rc.5 also completed the Worker round trip via `dsh --profile acp`
using a local streaming DeepSeek Messages fixture.

The fixture verifies the real binary and Bridge Worker without a live model
account. Each additional ACP implementation needs its own interoperability
evidence.

Linux CI runs the pinned Grok Build 1.0.92 binary with a loopback model.
It verifies that the Bridge Worker stores the expected task reply and
that Grok sends a Bridge MCP message and receives its tool result.

[Native Grok Build Linux acceptance](https://github.com/LofiSu/bridge-anything/actions/runs/46293360406)

Grok Build 1.0.92 starts ACP v1 with `grok agent stdio`. The unauthenticated
binary advertised `grok.com` during the isolated initialization probe.
A Grok target that requires ACP authentication can select an advertised
method via `acpAuthMethod`. Live authenticated ACP execution still needs a
configured Grok account.

[Grok ACP authentication reference](https://docs.x.ai/build/cli/headless-scripting#acp)

## Native Magpie Library registration check

```sh
node scripts/verify-magpie-registrations.mjs /absolute/path/to/magpie
```

The check runs the installed Magpie CLI in a disposable home and reads back
the entry for every direct mapping in the pinned inventory. It verifies the
target ID, transport, local-only flag, and Bridge principal in the command.
A rejected registration is reported by ID and causes a nonzero exit.

Magpie 0.1.4174 stored 35 of the 43 entries with the expected settings.
It did not recognize `bub`, `kigi`, or `trae-cn`. It reported no
user-wide MCP location for `cindy`, `ds-bot`, `openclaw`, or `qwen`
in the disposable home, and required an installed Kiro CLI for `kiro-cli`.
The check also reads the Claude and WorkBuddy entries from the generated
client configuration files and starts Bridge with their exact commands.
An SDK client sends from the Claude identity and verifies that a reply
from the WorkBuddy identity retains the conversation ID. This round trip
passed on 0.1.4174. Native agent-side execution has separate coverage evidence.

Kiro CLI 3.7.1 was tested using the official macOS archive with its
published SHA-256. Adding its directory to PATH resolved Magpie 0.1.4174's
`kiro-cli` installation check. Magpie wrote the Bridge entry to
`~/.kiro/settings/mcp.json` in an isolated home. An SDK client launched
the written command and listed all 11 tools. Kiro's native `mcp add`
command required login, so native Kiro discovery and dispatch remain pending.
With Kiro on the temporary PATH, a repeat of the full batch registered
36 of 43 targets and preserved the Claude to WorkBuddy routed reply.
A separate `kiro-cli acp` probe negotiated ACP v1 and advertised
`kiro-login`. Session creation required a CLI login or `KIRO_API_KEY`.
An authenticated Worker target can use `args: ["acp"]` and
`promptMode: "acp"`. Task execution remains pending.

[Official Kiro CLI installation](https://kiro.dev/docs/getting-started/installation/) · [Kiro ACP documentation](https://kiro.dev/docs/cli/acp/)

Magpie [0.1.5054](https://github.com/yetone/magpie/releases/tag/v0.1.5054)
registered 41 of 43 targets using the official macOS arm64 CLI after
checking the binary against the published SHA-256. Relative to 0.1.4174
without Kiro on PATH, this version also registered `bub`, `cindy`,
`ds-bot`, `kigi`, `openclaw`, and `qwen`. The CLI reported that
`kiro-cli` and `trae-cn` were unavailable in the isolated environment.
The Claude to WorkBuddy routed reply passed again.

With the SHA-256-verified Kiro CLI 3.7.1 temporarily added to PATH,
Magpie 0.1.5054 registered 42 of 43 targets in the same batch, including
`kiro-cli`. The Claude to WorkBuddy reply still passed. The only
remaining registration was `trae-cn`, reported as client not installed.

The 42 registrations count Library rows read back from Magpie. A fresh
0.1.5054 run with Kiro and Antigravity CLI on PATH showed explicit writes
for nine rows. For the other 33, Magpie returned success with
`every agent already has it`. The probe now reports these under
`unconfirmedApplications` and exits nonzero when any application remains
unconfirmed. In a separate clean-home check, Magpie accepted the
`workbuddy-ai` Library row while its expected MCP file was absent.
The `workbuddy` file was present and the Claude to WorkBuddy SDK reply passed.
Running `magpie library sync` in an isolated home without WorkBuddy AI
installed did not create its file, even after creating `~/.workbuddy-ai`.
Use the manual MCP setup above when Magpie cannot apply the Library
entry. Check the file or the app's connector list after applying it.

## TRAE CN and TRAE CLI

TRAE CN desktop accepts custom MCP servers through **Settings → MCP**,
including a project-scoped entry in `.trae/mcp.json` when project MCP is
enabled. The native desktop registration still needs a TRAE CN installation.

TRAE CLI 0.217.0 was tested using the official macOS arm64 offline bundle
in a disposable home. Its native MCP commands stored and read back an
enabled stdio entry with its own Bridge principal:

```sh
traecli mcp add bridge -- /absolute/path/to/node /absolute/path/to/bridge-anything/dist/cli.js mcp /absolute/path/to/bridge.json trae-cli
traecli mcp get bridge --json
```

The Bridge config must grant the `trae-cli` principal access to the
project. The standalone CLI also negotiated ACP v1 over stdio. For
delegation, configure a Worker target with an absolute `command`,
`args: ["acp", "serve"]`, and `promptMode: "acp"`. The tested CLI
advertised enterprise SSO and PAT authentication and reported a missing
TRAE token during model discovery. ACP `session/new` returned
`Authentication required`. The read-only headless command also stopped
at its Codebase Git authentication check. Native tool dispatch and
authenticated task execution remain pending.

[TRAE desktop MCP configuration](https://docs.trae.cn/ide_add-mcp-servers) ·
[TRAE CLI installation and authentication](https://docs.trae.cn/cli_get-started-with-trae-cli-2)

## ZCode

ZCode desktop 3.17.1's bundled CLI 0.17.1 executed a Bridge MCP
`send_message` call in a disposable workspace. Put the stdio server
under `mcp.servers.bridge` in the user-level `~/.zcode/cli/config.json`,
set its command and arguments to launch Bridge as the `zcode` principal,
and enable `features.mcp`. Select the model in the personal provider
config. The test used `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` to select a
local OpenAI Chat Completions fixture and ran a single `--mode plan
--prompt` turn.

The fixture saw `mcp__bridge__send_message` in the advertised tools,
requested it, and received the tool result on the next model request.
A fresh Bridge connection read exactly one durable message from
`zcode` in the peer inbox.

The dispatch also passed with a fresh stdio entry written by Magpie
0.1.5054 from `bridge-anything magpie-plan ./bridge.json zcode=zcode`.
After enabling the CLI's MCP feature, the model saw
`mcp__bridge-zcode__send_message`, received its tool result, and a fresh
Bridge database contained exactly one message from the `zcode` principal.

Set `preset: "zcode"` on a Worker target to start the CLI in plan mode
and bind the task to `--prompt=` in one argument. The built-in preset
passed the local fixture test with ZCode CLI 0.17.1.

A separate Worker run used the same local model fixture and a command
target with `promptMode: "argument"`. Its argument list ended in
`"--mode", "plan", "--no-color", "--prompt"` so Bridge could append the
task prompt as one argument. After `worker --once`, reopening the database
returned a succeeded task with the expected output. The Worker test
disabled MCP to isolate task execution. Live model-provider execution
remains pending.

[ZCode MCP configuration](https://zcode.z.ai/en/docs/mcp-services) ·
[ZCode CLI provider configuration](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/03-config.md)

Reproduce the Worker and MCP checks with an installed ZCode CLI:

```sh
node scripts/verify-native-agent.mjs zcode /absolute/path/to/zcode
node scripts/verify-native-agent.mjs zcode-mcp /absolute/path/to/zcode
```

## Antigravity CLI

Antigravity CLI 1.5.19 registered an enabled Bridge stdio server with a
dedicated `agy` principal in a disposable home. The test used the official
macOS arm64 binary and verified the archive against the release manifest's
SHA-512. To register the same server with your own paths:

```sh
agy mcp add bridge /absolute/path/to/node /absolute/path/to/bridge-anything/dist/cli.js mcp /absolute/path/to/bridge.json agy
agy mcp list
```

Give that principal access to its project in the Bridge config. The same
CLI also listed the enabled `bridge-agy` entry generated by Magpie
0.1.5054 from `bridge-anything magpie-plan ./bridge.json agy=agy`.
Keep `agy` on PATH when applying the plan so Magpie detects the client.

Applying separate `agy=agy` and `antigravity=antigravity` mappings
preserved both entries in the shared `~/.gemini/config/mcp_config.json`.
Two SDK clients launched the exact generated commands and verified a
correlated reply under the two principals. The focused probe reproduced
this on Magpie 0.1.4174 with the official `agy` on PATH.

```sh
node scripts/verify-magpie-registrations.mjs /absolute/path/to/magpie --antigravity
```

Each app can see the entries
in the shared file. Use one principal per shared trust boundary if those
apps must not be able to select each other's entries, or keep their
configuration environments isolated.

For Worker delegation, the CLI negotiated ACP v1 with `agy acp`. Configure its absolute
binary path with `args: ["acp"]` and `promptMode: "acp"`. The isolated
session advertised Google and Enterprise sign-in, Gemini API key, and
Enterprise Agent Platform authentication. Without authentication,
`session/new` returned `Authentication required`. Native tool dispatch
and authenticated task execution remain pending for `agy`. For the
`antigravity` desktop entry, the evidence above covers the generated
connector and identity routing. Desktop model execution and Worker
delegation remain pending.

[Antigravity MCP documentation](https://antigravity.google/docs/cli/mcp/) ·
[Antigravity CLI changelog](https://antigravity.google/docs/changelog)

## Crush

The official macOS arm64 Crush 0.104.0 release, verified against its
published SHA-256, dispatched Bridge's `send_message` from a disposable
workspace. Configure the Bridge stdio command in `crush.json` under
`mcp.bridge`, use a dedicated `crush` principal, and allow
`mcp_bridge_send_message` in `permissions.allowed_tools` for the smoke
test. The model fixture used a `completions` provider. The native
`crush run --quiet --model fixture/fixture-model --small-model fixture/fixture-model`
turn exposed the Bridge tool and forwarded its result. Reopening Bridge
confirmed one durable message from `crush` in the peer inbox.

Set `preset: "crush"` on a Worker command target to run
`crush run --quiet` with the task as a single positional argument.
Configure the desired model and permissions in Crush before running the
Worker. The built-in preset passed with the local fixture configured as
both the primary and small model.

A separate Worker test passed with that command's flags in `args` and
`promptMode: "argument"`. The same test using Bridge's stdin mode
exited with code 1. With the prompt passed as a positional argument,
`worker --once` completed and a fresh Bridge connection read the
expected output from the succeeded task. Live model-provider execution
remains pending.

[Crush configuration reference](https://github.com/charmbracelet/crush/blob/main/docs/config/README.md)

Reproduce the Crush Worker and MCP checks with the installed binary:

```sh
node scripts/verify-native-agent.mjs crush /absolute/path/to/crush
node scripts/verify-native-agent.mjs crush-mcp /absolute/path/to/crush
```

## Mistral Vibe

Vibe 3.1.5 discovered Bridge's stdio MCP tools in an isolated
`VIBE_HOME`. Add a `[[mcp_servers]]` entry to `config.toml` with
`name = "bridge"`, `transport = "stdio"`, and the Bridge command and
arguments for a dedicated `vibe` identity. Vibe cached the descriptor
for `send_message`. The local model fixture used Vibe's tool discovery
to resolve `mcp_bridge.send_message` and dispatched it through the
built-in TypeScript tool runner. Vibe's default headless policy denied
the call because it required approval. In a disposable workspace with
the deterministic model and test-only auto-approval, Vibe returned the
tool result to the model. Reopening Bridge confirmed exactly one
durable message under the `vibe` identity.

Set `preset: "vibe"` to delegate a single task through the Vibe CLI. It
binds the prompt to `--prompt=` and uses Vibe's configured approval policy.
The preset passed with the isolated profile and a local
OpenAI-compatible model fixture. The fixture returned streaming token
usage. The Worker completed successfully, and a fresh Bridge connection
read the expected task output. Live provider execution remains pending.

[Mistral Vibe documentation](https://github.com/mistralai/mistral-vibe)

Magpie 0.1.5054 rejected the generated `vibe=vibe` Library plan
with the official Vibe binary on PATH because it had no user-wide MCP
mapping for this target. Add the equivalent entry directly to Vibe's
`config.toml`:

```toml
[[mcp_servers]]
name = "bridge"
transport = "stdio"
command = "/absolute/path/to/node"
args = ["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "vibe"]
```

The Bridge configuration must grant `vibe` access to the intended
project. Use Vibe's normal approval flow for message and memory writes.

The official `vibe-acp` binary also completed a delegated turn. Use its
absolute path as the Worker command with `promptMode: "acp"`. Reproduce
that path against the local fixture with:

```sh
node scripts/verify-native-agent.mjs vibe /absolute/path/to/vibe
node scripts/verify-native-agent.mjs vibe-acp /absolute/path/to/vibe-acp
node scripts/verify-native-agent.mjs vibe-acp-mcp /absolute/path/to/vibe-acp
node scripts/verify-native-agent.mjs vibe-acp-inbox /absolute/path/to/vibe-acp
node scripts/verify-native-agent.mjs vibe-mcp /absolute/path/to/vibe
```

With Vibe 3.1.5, a separate test passed the connector in ACP
`session/new`. Vibe discovered the message tool and ran a delegated
turn. Its tool runner asked the ACP client for approval, and Bridge's
current permission handler cancelled that request. The model got an
explicit denial and the inbox stayed empty. The repro uses a local
model and confirms this behavior without changing the Worker policy.
A second run seeded the agent inbox and tested the read-only `inbox_list`
tool. Vibe requested approval for this call too. The persisted inbox
stayed intact and the model received the denial without the message ID.

## Factory Droid

The official macOS arm64 Droid 0.174.0 binary passed its published
SHA-256 check. In a disposable home, `droid mcp add` registered the
Bridge stdio command with a dedicated `droid` principal and
`droid mcp list` reported it connected. Grant that principal access to
the intended project in Bridge. The same check passed with the
`bridge-droid` entry written by Magpie 0.1.5054 from
`bridge-anything magpie-plan ./bridge.json droid=droid`. Keep the
official Droid binary on PATH when applying the plan. The native
`droid mcp list` command reported the generated entry connected. In the
same clean home, `droid exec --list-tools` listed all 11 Bridge tools
without signing in.

With `droid` on PATH, reproduce this check by comparing Droid's reported
tools with the same Bridge server's stdio tool list:

```sh
node scripts/verify-magpie-registrations.mjs /absolute/path/to/magpie --droid
```

For delegation, `droid exec --output-format acp` negotiated ACP v1.
Use those arguments and `promptMode: "acp"` on a Worker target. Droid
advertised device pairing and Factory API key authentication, then
required authentication at `session/new` in the isolated environment.
Native tool dispatch and authenticated task execution remain pending.

[Factory Droid CLI reference](https://docs.factory.com/droid-cli/cli-reference) ·
[Factory ACP configuration](https://docs.factory.com/ide-integrations)

## GitHub Copilot CLI

The official GitHub Copilot CLI 1.0.117 registered and read back the
Bridge stdio configuration in a disposable home. Use a dedicated
`copilot` principal with access to the intended Bridge project:

```sh
copilot mcp add bridge -- /absolute/path/to/node /absolute/path/to/bridge-anything/dist/cli.js mcp /absolute/path/to/bridge.json copilot
copilot mcp get bridge --json
```

The command reported the user-level entry enabled and returned the
expected executable and arguments. With a loopback OpenAI-compatible
BYOK model and permission limited to `bridge(send_message)`, a native
Copilot turn exposed and called `bridge-send_message`. The model received
its tool result. Reopening the Bridge database confirmed one durable
message from `copilot` in the peer inbox.

A separate Worker task completed through Copilot's `--acp` mode without
GitHub login, using the local BYOK model. Configure a Worker target with
`args: ["--acp", "--disable-builtin-mcps"]`, `promptMode: "acp"`, and the
approved provider environment. A fresh Bridge connection read the
expected output from the succeeded task. Live model execution remains
pending.

[GitHub Copilot CLI MCP configuration](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers)

Reproduce both checks with the official CLI and the local fixture:

```sh
node scripts/verify-native-agent.mjs copilot-mcp /absolute/path/to/copilot
node scripts/verify-native-agent.mjs copilot-acp /absolute/path/to/copilot
```

Magpie 0.1.5054 also wrote the `bridge-copilot` entry from
`bridge-anything magpie-plan ./bridge.json copilot=copilot`. Copilot
used that entry to send a message and to write shared project memory
in separate runs. A second MCP principal retrieved the memory from a
fresh Bridge process. To reproduce the native write and peer read
with a directly registered fixture:

```sh
node scripts/verify-native-agent.mjs copilot-memory /absolute/path/to/copilot
```

A cross-client run verified a Copilot-to-Vibe conversation. Copilot
CLI 1.0.117 used the Magpie-generated stdio entry to send to `vibe`.
Vibe 3.1.5 used its own stdio entry to read `mcp_bridge.inbox_list`
and passed the ID returned by that tool to `mcp_bridge.reply`. Both
local model fixtures received their tool results. A fresh Bridge connection found exactly one reply
in the `copilot` inbox, attributed to `vibe` and carrying the original
conversation ID. The Vibe fixture used test-only approval in a
disposable workspace.

## OpenClaw

The official OpenClaw CLI 2026.9.2 discovered all 11 Bridge tools
using `openclaw mcp probe bridge` in a disposable configuration.
Add a server to `mcp.servers.bridge` in `openclaw.json` with
`transport: "stdio"`, an absolute Node command, and the CLI arguments
`mcp <bridge.json> openclaw` after the path to Bridge's CLI script.
Grant `openclaw` access to the intended project in Bridge.
The probe starts the configured stdio server without a model account.
An embedded `openclaw agent --local` turn also dispatched
`bridge__send_message` with a loopback OpenAI-compatible fixture and
that tool alone in the configured allowlist. The model received the
tool result, and reopening Bridge confirmed one durable message from
`openclaw`.

A separate Worker run used `promptMode: "argument"` and the arguments
`["agent", "--local", "--agent", "main", "--json", "--message"]`. It
completed with the same loopback provider. Reopening the Bridge database
confirmed that the persisted task succeeded and its JSON result contained
the expected reply in `payloads[0].text`. Use an explicit `--session-key`
before `--message` if the target should use a particular OpenClaw session.
Live model execution remains pending.

[OpenClaw MCP registry reference](https://docs.openclaw.ai/cli/mcp/registry)

With OpenClaw on PATH, Magpie 0.1.5054 wrote the native stdio entry
from `bridge-anything magpie-plan ./bridge.json openclaw=openclaw`.
The isolated probe compared OpenClaw's reported tools with Bridge's
stdio tool list and found all 11.

```sh
node scripts/verify-magpie-registrations.mjs /absolute/path/to/magpie --openclaw
```

Run the isolated OpenClaw Worker and message checks against the local
model fixture:

```sh
node scripts/verify-native-agent.mjs openclaw /absolute/path/to/openclaw
node scripts/verify-native-agent.mjs openclaw-mcp /absolute/path/to/openclaw
```

Set `preset: "openclaw"` on a Worker target for an isolated
`openclaw agent exec --json` turn. Configure the intended provider in
OpenClaw. Two sequential tasks tested in one Worker configuration had
distinct session IDs, and the second model request did not contain the
first task's prompt. Bridge stores the JSON envelope as the task result.

## JCode

The official Apple Silicon JCode 1.0.3 archive passed its published
SHA-256 check. In a disposable home, `jcode --no-update mcp test bridge`
connected to Bridge, listed all 11 tools, and disconnected cleanly.

Add the stdio command and arguments under `mcpServers.bridge` in
`~/.jcode/mcp.json`. Use a dedicated `jcode` principal with access to the
intended Bridge project. The native probe did not require a model login.
A separate `jcode run --json` turn used a named OpenAI-compatible
loopback provider and eager MCP exposure. The model requested
`mcp__bridge__send_message` and received the tool result. Reopening
Bridge confirmed one durable message from `jcode` in the peer inbox.
A separate Bridge Worker run used the named loopback provider,
`promptMode: "argument"`, and these command arguments:

```json
["--no-update", "--quiet", "--provider-profile", "fixture", "--disable-base-tools", "run", "--json", "--"]
```

Configure the target's own provider profile before running the Worker.
Reopening the Bridge database confirmed the task succeeded and its
JSON result contained the expected reply in `text`. Live provider
execution remains pending.

[JCode releases](https://github.com/1jehuang/jcode/releases/tag/v1.0.3)

Reproduce the JCode Worker and native MCP checks with the local model
fixture:

```sh
node scripts/verify-native-agent.mjs jcode /absolute/path/to/jcode
node scripts/verify-native-agent.mjs jcode-mcp /absolute/path/to/jcode
```

Set `preset: "jcode"` on a Worker target to use JCode's default configured
provider in a quiet single turn. The preset disables built-in tools and
automatic updates and stores the JSON result. The native verification
script exercises the preset with the isolated fixture provider.


## Alma

The server and CLI bundled with Alma 0.4.609 loaded Bridge over stdio.
An explicit Alma CLI tool invocation sent a message with principal `alma`
to a test peer. A subsequent Alma CLI invocation read the peer reply with
the original conversation ID. Model-driven Bridge tool use remains unverified.

The packaged Alma 0.4.609 CLI can exit without emitting text even though
Alma stored the assistant response. Bridge's Alma Worker adapter uses the
local Alma turn endpoint and reads the stored assistant text after the turn
ends. The Worker completed a delegated task using Alma 0.4.609 and a local
OpenAI-compatible streaming model fixture. Execution against a live model
provider remains unverified.

To configure the Worker, set `ALMA_MODEL` to `provider-id:model`.
`ALMA_API_URL` defaults to `http://127.0.0.1:23001`. Use the following
command entry and grant the `alma` identity access to the project:

```json
{
  "commands": {
    "alma": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/bridge-anything/dist/adapters/alma-worker.js"],
      "cwd": ".",
      "inheritEnv": ["ALMA_API_URL", "ALMA_MODEL"]
    }
  }
}
```

To repeat the Worker smoke test against a disposable Alma server, run
`node scripts/verify-alma-worker.mjs 29438` after building Bridge. The
script allocates a loopback fixture port, registers a temporary model
provider, and checks that the delegated prompt and returned reply match.
It removes the provider when the check ends.

The adapter accepts a local loopback endpoint only. It requests a turn
with tools disabled and removes its temporary Alma thread after reading
the result. If Bridge forcibly terminates the process, Alma can finish the
turn independently and leave the thread behind.

For manual setup, add a command in Alma's **MCP Settings → Installed**.
Set the command to the absolute Node path and pass the absolute Bridge
CLI path followed by `mcp`, the Bridge config path, and the Alma principal.
The principal needs a project grant.

To reproduce the CLI check, build Bridge with `pnpm build`, start a local
Alma server with a disposable data directory and a dedicated loopback
port, and run:

```sh
node scripts/verify-alma-mcp.mjs /absolute/path/to/alma 29438
```

Alma 0.4.609 shares its MCP settings across data directories. The verifier
creates and removes its own `bridgeanythingfixture` connector, and fails
if a connector with that name already exists. It uses Alma's local
settings API observed in 0.4.609, which may change between versions.

[Alma MCP settings](https://alma.now/docs/settings/mcp) ·
[Alma server guide](https://alma.now/docs/guide/server)


## Muse Code

Meta Muse Code 1.4.25-R9361.1 initialized Bridge over stdio and
requested `tools/list` in a disposable Git workspace. The test used the
official macOS arm64 binary and checked its SHA-256 against Meta's
release manifest.

Register Bridge in a trusted test project:

```sh
muse mcp add bridge --project -- /absolute/path/to/node /absolute/path/to/bridge-anything/dist/cli.js mcp /absolute/path/to/bridge.json muse
```

Grant the `muse` identity access to the project. Project-scoped connectors
load when the workspace is trusted. For a one-time run in a disposable
workspace, `muse exec --trust-workspace` supplies that trust for the run.

The `muse-code` Worker preset uses headless `muse exec`, with shell and
workspace write tools disabled. For an isolated model-free fixture,
configure the command explicitly as
`exec --provider echo --preset empty --no-foreign-personal-context --no-session-log --disable-write --disable-shell --`
with `promptMode: "argument"`. The verified Worker run preserved a
prompt starting with two hyphens and persisted the exact echo reply.
A separate streaming model fixture requested `send_message`, `inbox_list`,
and `reply` through Muse's native Bridge MCP client. The peer inbox
contained one new message and one reply, both from `muse`. The reply
retained the conversation ID of the peer's original message. The verifier
also checks the persisted message ID in each tool result sent to the model. Run
`node scripts/verify-muse-mcp.mjs /absolute/path/to/muse` after `pnpm build`.
The verifier uses a temporary project, local model endpoint and SQLite
database. Authenticated provider runs remain unverified.

[Muse Code documentation](https://dev.meta.ai/docs/muse-code) ·
[Magpie's Muse Code integration](https://usemagpie.ai/docs/muse-code)


## Oh My Pi (omp)

The official macOS arm64 omp 19.2.1 binary was checked against the
publisher's SHA-256. A local streaming model requested Bridge
`send_message` through omp's native stdio MCP client. The peer inbox
contained the persisted message from `omp`, and the next model request
contained that same message ID in the tool result.

Register the stdio command in `.omp/mcp.json` or under the active
profile's agent directory. Grant the `omp` identity access to the project.

```json
{
  "mcpServers": {
    "bridge": {
      "type": "stdio",
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "omp"]
    }
  }
}
```

The test used an isolated omp profile and passed a YAML settings overlay
with `tools.commands: false`, `mcp.shared: false`, and
`mcp.startupTimeoutMs: 0` to expose the MCP tool schema directly and
wait for discovery. The default `tools.commands` setting can expose
MCP tools through omp's command catalog.

For delegation, set the command to the absolute omp executable and
use the `omp` Worker preset. It runs a single ephemeral text turn with
tools disabled and uses omp's configured model. The preset completed a
real Worker job using a local model fixture, which received a prompt
starting with two hyphens unchanged. Provider-authenticated execution
remains unverified.

After `pnpm build`, run
`node scripts/verify-omp.mjs /absolute/path/to/omp` to repeat both
checks. The verifier creates a temporary Git workspace, omp profile,
SQLite database, and local streaming model endpoint.

[omp MCP configuration](https://github.com/can1357/oh-my-pi/blob/v19.2.1/docs/mcp-config.md) ·
[omp model configuration](https://github.com/can1357/oh-my-pi/blob/v19.2.1/docs/models.md)


## OpenHanako (HanaAgent)

HanaAgent 0.450.0's official macOS arm64 server archive matched the
publisher's SHA-256. The running service loaded Bridge as a native stdio
connector and discovered all 11 tools. A local connector call sent a
message as `hanako`; a second call read the peer's reply and preserved
the original conversation ID.

In HanaAgent's Connectors settings, enable MCP and add a stdio server.
Set the command to the absolute Node path and pass the absolute Bridge
CLI path, `mcp`, the Bridge config path, and the `hanako` principal.
Grant that principal access to the intended project.

To repeat the server check, run `pnpm build` and start the official
`hana-server` with a disposable `HANA_HOME`, a dedicated loopback
`HANA_PORT`, and a local test `HANA_TOKEN`. In the same environment run
`node scripts/verify-hanako-mcp.mjs 29461` if using port 29461.
The verifier exercises the 0.450.0 connector API and removes its temporary
registration when done.

A separate read-only HanaAgent session used a local streaming model to
call Bridge's `inbox_list`. The model received the exact persisted peer
message in the tool result. The fixture enabled the connector and pinned
the inbox tool for the HanaAgent identity. It used the connector's
allowlist mode with `trustReadOnlyHint` enabled. Bridge advertises its
five read-only MCP tools as such.

The fixture used that returned message ID to request `reply` in a second
session. In the disposable connector configuration, `reply` was explicitly
allowlisted. HanaAgent returned the persisted reply to the model, and the
peer's inbox confirmed the `hanako` sender and original conversation ID.

Bridge's HanaAgent Worker adapter completed a delegated task on the
official 0.450.0 server with a loopback OpenAI-compatible model fixture.
It creates a detached read-only session, waits for the matching session's
turn to finish, and streams the assistant text back to the Worker.
HanaAgent retains the detached session for inspection. If the Worker
is forcibly stopped, the HanaAgent server may continue the turn.
The adapter speaks to the server directly because the bundled CLI
failed on an unresolved `shared/artifact-core/activation.cjs` dependency.
Execution with an authenticated model provider remains unverified.

After `pnpm build`, repeat the Worker test with
`node scripts/verify-hanako-worker.mjs /absolute/path/to/hana-server 29462`,
using an unused loopback port. The verifier starts a disposable HanaAgent
server and model fixture, checks the delegated prompt and persisted result,
then stops the server and removes the temporary data.

Set `HANA_TOKEN` to the local server token and `HANA_API_URL` to the
server's loopback origin if it uses a port other than 14500. Configure
the server's default chat model, then add the following entry and grant
the `hanako` identity access to the intended project:

```json
{
  "commands": {
    "hanako": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/bridge-anything/dist/adapters/hanako-worker.js"],
      "cwd": ".",
      "inheritEnv": ["HANA_API_URL", "HANA_TOKEN"]
    }
  }
}
```

[HanaAgent server architecture](https://github.com/liliMozi/openhanako/blob/main/README_EN.md) ·
[HanaAgent 0.450.0 release](https://github.com/liliMozi/openhanako/releases/tag/v0.450.0)


## Command Code

Command Code 1.93.5 installed from the official npm package. In a disposable
Git workspace, its native MCP CLI wrote and read back an enabled
project-scoped stdio connector:

```sh
cmd mcp add bridge --scope project -- /absolute/path/to/node /absolute/path/to/bridge-anything/dist/cli.js mcp /absolute/path/to/bridge.json commandcode
cmd mcp get bridge
```

Grant the `commandcode` principal access to the intended project.
The native `cmd acp` process negotiated ACP v1. Unauthenticated ACP session
creation stopped at the login check. A separate local-only headless run
connected to Bridge, used `search_tools` to discover
`mcp__bridge__send_message`, and dispatched it after adding an explicit
project allow rule. The peer inbox persisted the message as
`commandcode`, and the next model request included its exact message ID.

The same official CLI completed a Bridge Worker task using the
`command-code` preset and a local streaming model fixture. The fixture
selected its disposable BYOK model with `--local-only --model`, provided
a synthetic credential for the CLI startup check, and pointed all
configured endpoints at loopback.

After `pnpm build`, reproduce both checks on macOS or Linux with
`node scripts/verify-command-code.mjs /absolute/path/to/cmd`. The probe
creates a disposable Git project, user configuration, and streaming
model, then verifies the exact message ID and the Worker result.

The `command-code` Worker preset uses an ephemeral non-interactive plan
session and passes the prompt on stdin. Configure Command Code's model
and authentication first. For key-based authentication, include
`COMMAND_CODE_API_KEY` in the Worker target's `inheritEnv`. Use a separate
ordinary Command Code session to call Bridge tools, because the client hides
MCP tools in plan mode. Real-provider execution and authenticated ACP
session creation remain unverified.

[Command Code CLI](https://commandcode.ai/docs/reference/cli) ·
[Headless authentication](https://commandcode.ai/docs/headless) ·
[Command Code ACP](https://commandcode.ai/docs/acp)


## Reasonix

The official Reasonix 2.61.0 CLI loaded Bridge from a project
`.mcp.json` after explicitly approving that connector. A local streaming
model invoked `mcp-tool:bridge/send_message` through Reasonix's
`use_capability` tool. The message was persisted as `reasonix`,
and the returned tool result contained its exact ID.

```json
{
  "mcpServers": {
    "bridge": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "reasonix"]
    }
  }
}
```

Grant the `reasonix` principal access to the project, then run
`reasonix mcp enable bridge` from the project directory.

The `reasonix` Worker preset uses a read-only `reasonix run` with
plain final output. The preset completed a real Worker task using the
official binary and a local streaming model, with a prompt starting
with two hyphens. Allowlist the configured provider key variable and
`HOME` in the Worker environment. Include `REASONIX_HOME`,
`REASONIX_STATE_HOME`, and `REASONIX_CACHE_HOME` when using overrides.
Authenticated provider execution remains unverified.

After `pnpm build`, run
`node scripts/verify-reasonix.mjs /absolute/path/to/reasonix` to repeat
both checks with an isolated Reasonix profile and a local streaming model.

[Reasonix CLI and integration guide](https://github.com/indielab/Reasonix/blob/main-v2/docs/GUIDE.md)


## Reasonix and Command Code interoperability

Reasonix 2.61.0 wrote a shared project memory entry and sent a test
handoff through its native MCP client. Command Code 1.93.5 read the
persisted message and memory entry through its own MCP client. The test
checks the memory value, author, and version returned to the model.
Command Code then used the returned message ID to reply, and Reasonix
read the reply back. Both used separate Bridge principals. The test asserts
that the two clients see the same conversation ID and that the model
requests receive the persisted message and reply IDs.

In the same test, Reasonix queued a task through `delegate_task`.
Bridge's Worker ran the configured Command Code target against the local
model. Reasonix then used the task ID returned at submission to retrieve
the persisted result through `task_get`.

After `pnpm build`, run
`node scripts/verify-cross-agent-mcp.mjs /absolute/path/to/reasonix /absolute/path/to/cmd`.
The probe uses a local model fixture and temporary project configurations.

### nanobot

The official HKUDS nanobot 0.4.2 CLI was verified against a local
Chat Completions fixture. It called Bridge's native MCP `send_message` and
received the persisted message ID under the configured `nanobot` principal.
The Bridge Worker then ran a one-shot nanobot turn and persisted its output.
The fixture uses a scripted model response.

Add the server to nanobot's instance configuration and grant the
`nanobot` principal access to the Bridge project.

```json
{
  "tools": {
    "mcpServers": {
      "bridge": {
        "command": "node",
        "args": ["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "nanobot"]
      }
    }
  }
}
```

The `nanobot` Worker preset runs `nanobot agent --no-markdown --message=…`.
The Worker records stdout, including nanobot's heading. Use a dedicated
nanobot instance and configure its workspace and tool permissions.
The verifier uses an isolated home and disables nanobot's shell tool.

Run `pnpm build` followed by
`node scripts/verify-nanobot.mjs /absolute/path/to/nanobot` to repeat the check.

[Upstream configuration](https://github.com/HKUDS/nanobot/blob/v0.4.2/docs/configuration.md)

### Claude Desktop

Bridge uses a separate `claude-desktop` principal for the desktop app.
Magpie 0.1.4174 wrote the connector to the official Claude Desktop config
path in an isolated macOS home. The verifier launched both connectors
from their generated files using MCP SDK clients. A message from
`claude-desktop` and the `workbuddy` reply retained their identities and
conversation ID. Model-driven Claude Desktop calls are still pending.

```sh
node scripts/verify-magpie-registrations.mjs /absolute/path/to/magpie --claude-desktop
```

For manual setup, add a stdio server in `claude_desktop_config.json` with
the absolute Node executable as its command and the absolute Bridge CLI
path followed by `mcp`, the absolute Bridge config path, and
`claude-desktop` as arguments. Grant that principal access to the project
and restart Claude Desktop to load the connector.

[Claude Desktop configuration in the MCP SDK documentation](https://py.sdk.modelcontextprotocol.io/get-started/real-host/)

### AstrBot

Bridge can delegate a text turn using AstrBot's developer Chat API with
a `chat`-scoped API key. In Bridge's `commands` configuration, add a target
like the following, with the endpoint, key and a dedicated non-admin chat
username supplied to the Worker process via the listed environment variables.
The endpoint is an HTTPS origin or a local HTTP origin at `127.0.0.1`.
Each Worker task opens a fresh AstrBot conversation.

```json
{
  "astrbot": {
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-anything/dist/adapters/astrbot-worker.js"],
    "cwd": "/absolute/path/to/worker-directory",
    "timeoutMs": 90000,
    "inheritEnv": ["ASTRBOT_API_URL", "ASTRBOT_API_KEY", "ASTRBOT_USERNAME"]
  }
}
```

For calls in the reverse direction, add a stdio server in AstrBot's
**Extensions → MCP Servers**, then enable it for the persona used by the
built-in agent. Grant the `astrbot` Bridge principal access to the project.

```json
{
  "command": "/absolute/path/to/node",
  "args": ["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "astrbot"]
}
```

The local HTTP test covers the Worker request and rejects a stream that
closes before its completion event. A separate end-to-end check ran the
official AstrBot 4.29.4 package in an isolated instance on macOS. Bridge
delegated a task through the authenticated Chat API. AstrBot's built-in
agent called the native MCP `send_message` tool as `astrbot` and received
the ID of the message in the peer's inbox. The same task then completed
and Bridge persisted the assistant's final text. AstrBot used a local
OpenAI-compatible scripted model for this check.

To reproduce the call with your own model, configure AstrBot's built-in
agent with a tool-capable model and the Bridge stdio server above. Queue
an AstrBot task from a peer principal and instruct it to use
`send_message` with a unique body to that peer. Run the Worker once,
then check for the task's final text and a message with the same body
from `astrbot` in the peer's inbox.

[AstrBot developer Chat API](https://docs.astrbot.app/dev/openapi.html) ·
[AstrBot MCP setup](https://docs.astrbot.app/en/use/mcp.html)

### Grok App

Magpie's `grok-app` target refers to the community Grok App. Its independent
mode runs Grok Build with `GROK_HOME` pointing to the app's `agent-home`
directory. Shared mode instead uses the same home as the standalone CLI.

Magpie 0.1.4174 wrote Bridge's stdio connector and `grok-app` principal
into `$GROK_APP_HOME/agent-home/config.toml` in an isolated macOS setup.
Separate checks executed Grok Build 1.0.92 using the same independent-home
layout, a local Chat Completions fixture and a dedicated `grok-app`
principal. The CLI called Bridge's native MCP tool and received the tool
result. A Bridge Worker using the existing `grok-build` preset delegated
a turn to that runtime and persisted the matching final reply. The Grok
App graphical host and its custom-provider routing remain unverified.

```sh
node scripts/verify-native-agent.mjs grok-mcp /absolute/path/to/grok --grok-app
node scripts/verify-native-agent.mjs grok /absolute/path/to/grok --grok-app
```

[Grok App provider and home configuration](https://github.com/RongleCat/grok-app/blob/main/docs/llm-wiki/providers.md) ·
[Magpie target implementation](https://github.com/yetone/magpie/blob/6dcac2a08bef7ff03ff0c4e7876ff2b8117cf1b8/internal/agent/grokapp.go)

#### Delegate to the desktop host

To delegate to the running Grok App instead of launching Grok Build
directly, use the desktop Worker command. Open Grok App and add and
approve the project through the app. Set `GROK_APP_PROJECT_PATH` to that
project's absolute path and `GROK_APP_SESSION_API_FILE` to the absolute
path of the app's `session-api.json`. The app shows its location in
**Settings → Runtime → Connection**. The file contains a local access token.

Add this target under Bridge's `commands` and grant its principal access
to the relevant Bridge project.

```json
{
  "grok-app": {
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-anything/dist/adapters/grok-app-worker.js"],
    "cwd": "/absolute/path/to/worker-directory",
    "timeoutMs": 95000,
    "inheritEnv": ["GROK_APP_PROJECT_PATH", "GROK_APP_SESSION_API_FILE"]
  }
}
```

Each task opens a fresh desktop session and saves the last assistant
message preview exposed by the API, which is limited to 2,000 characters
by Grok App. Bridge marks the task failed if Grok App asks for user input.
The desktop session can continue after a Bridge-side cancellation or
timeout because the API has no interrupt endpoint.

The signed macOS Grok App 0.2.51 DMG started in an isolated data directory.
Its authenticated Session API returned health and session-list responses,
and refused to create a session for an unregistered project. The
successful task lifecycle was exercised against a loopback fixture.
A model turn through a trusted desktop project remains pending.

[Grok App 0.2.51 Session API](https://github.com/RongleCat/grok-app/blob/v0.2.51/docs/llm-wiki/session-api.md)

### OpenChamber

OpenChamber uses the connected OpenCode server's MCP configuration.
Configure a local MCP server on that OpenCode backend and pass
`openchamber` as the Bridge principal. Use a dedicated OpenCode backend
when the OpenChamber connection needs a separate Bridge identity.

```json
{
  "mcp": {
    "bridge": {
      "type": "local",
      "command": ["/absolute/path/to/node", "/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "openchamber"]
    }
  }
}
```

Use a locally running OpenChamber server for delegation. Add this target
under Bridge's `commands` and grant it access to the Bridge project. The
last argument is the optional OpenCode provider/model selection.
The Worker uses its configured working directory as the session's project.
It accepts natural-language prompts and rejects leading slash commands.

```json
{
  "openchamber": {
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-anything/dist/adapters/openchamber-worker.js", "/absolute/path/to/openchamber", "3000", "provider/model"],
    "cwd": "/absolute/path/to/project",
    "timeoutMs": 95000,
    "inheritEnv": ["PATH", "HOME", "OPENCHAMBER_DATA_DIR", "OPENCHAMBER_UI_PASSWORD"]
  }
}
```

Verified using OpenChamber Web 2.1.1 and an external OpenCode server on
macOS with a local Chat Completions fixture. The OpenCode agent called
Bridge's native MCP tool under `openchamber`, received the persisted
message ID, and returned the final text through OpenChamber's session CLI.
The Worker creates a fresh session per task.

[OpenChamber server setup](https://github.com/openchamber/openchamber/blob/main/packages/docs/content/docs/opencode-server.mdx) ·
[OpenCode MCP setup](https://opencode.ai/docs/mcp-servers/)

### MiniMax Code

Add a Bridge stdio server to the project's `.mcp.json` and grant the
`minimax-code` principal access to the Bridge project.

```json
{
  "mcpServers": {
    "bridge": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "minimax-code"]
    }
  }
}
```

For a Bridge Worker, use the `minimax-code` preset with the installed
`mcode` executable. It sends the prompt over stdin and retains MiniMax
Code's smart permission policy. Configure a model in MiniMax Code and
include its required profile and provider variables in `inheritEnv`.
To use ACP instead, configure the same executable with `args: ["acp"]`
and `promptMode: "acp"`.

Verified with the official `@minimax-ai/code` 0.8.0 terminal package and
a local OpenAI-compatible scripted model. A delegated CLI task called
Bridge's native `send_message` as `minimax-code`. The model received
the same message ID that appeared in the peer's inbox, and Bridge
persisted the task's final reply. A separate delegated turn through
`mcode acp` also completed. MiniMax Code Desktop and the hosted model
service remain unverified.

[MiniMax Code CLI, MCP and ACP documentation](https://github.com/MiniMax-AI/minimax-code)

### QwenPaw

In **Settings → MCP** on the QwenPaw Console, add an enabled stdio
client. Use the absolute Node executable as its command and pass the
following argument array. Grant the `qwenpaw` principal access to the
Bridge project. QwenPaw applies its own tool approval policy.

```json
["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "qwenpaw"]
```

Run a QwenPaw server with the Console channel and a working chat model.
Set `QWENPAW_API_URL` to the server's origin, which defaults to
`http://127.0.0.1:8088`. Set `QWENPAW_API_TOKEN` when the server requires
Bearer authentication. Add the target under Bridge's `commands`.

```json
{
  "qwenpaw": {
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-anything/dist/adapters/qwenpaw-worker.js"],
    "cwd": "/absolute/path/to/worker-directory",
    "timeoutMs": 95000,
    "inheritEnv": ["QWENPAW_API_URL", "QWENPAW_API_TOKEN"]
  }
}
```

The Worker submits each turn to the Console background-task API with a
fresh session and an 80-second server deadline. A Bridge cancellation stops
polling. The server can continue processing until its deadline.

Verified with the official QwenPaw 2.3.0.post1 server and a local
OpenAI-compatible scripted model. Bridge delegated a task and persisted
the final assistant text. QwenPaw's native MCP client sent a message
as `qwenpaw` and returned the persisted ID. The test explicitly approved
the Bridge MCP call using QwenPaw's own approval interface.

[QwenPaw Console](https://github.com/agentscope-ai/QwenPaw/blob/main/website/public/docs/console.en.md) ·
[QwenPaw Console task API](https://github.com/agentscope-ai/QwenPaw/blob/main/src/qwenpaw/app/routers/console.py)

### Bub

Install Bub with the `bub-mcp` and `bub-acp-server` plugins. Under
`mcpServers` in `$BUB_HOME/mcp.json`, register Bridge as a stdio server and
grant the `bub` principal access to the project.

```json
{
  "mcpServers": {
    "bridge": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "bub"]
    }
  }
}
```

Configure a Bridge command with the absolute `bub` executable,
`args: ["acp"]`, and `promptMode: "acp"`. Give it the configured Bub home
and model environment through `inheritEnv`.

Bub 0.6.2 with `bub-mcp` 0.4.0 and `bub-acp-server` 0.1.5 completed a
delegated turn against a local Chat Completions fixture. The agent used
native MCP to persist a message as `bub`, received its ID from Bridge,
and returned a final reply that the Worker recorded. The fixture sets
`BUB_MCP_DEFERRED_TOOLS=false` to present the Bridge tool directly.

```sh
pnpm build
node scripts/verify-bub.mjs /absolute/path/to/bub
```

[Bub MCP plugin](https://pypi.org/project/bub-mcp/) ·
[Bub ACP plugin](https://pypi.org/project/bub-acp-server/)

### OmO

Magpie's `omo` entry is the standalone OmO launcher backed by Senpi.
Register Bridge in the OmO agent directory's `mcp.json` (normally
`~/.omo/agent/mcp.json`, or under `OMO_CODING_AGENT_DIR`). Grant the
`omo` principal access to the relevant Bridge project.

```json
{
  "mcpServers": {
    "bridge": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "omo"],
      "includeTools": ["send_message"],
      "exposure": "direct",
      "startupTimeoutMs": 3000
    }
  }
}
```

This sample exposes only the tool used in the smoke test. Configure
`includeTools` for the Bridge operations the agent needs. For delegation,
configure a command target with the absolute `omo` executable,
`promptMode: "argument"`, and the following arguments. Set the provider and
model to entries configured in the OmO agent directory. Inherit `PATH`
with the Node version required by OmO and any environment used by its
provider and agent directory.

```json
["--provider", "provider-id", "--model", "model-id", "--print", "--no-session", "--"]
```

OmO 5.1.86 (Senpi 2026.11.23) completed a Worker turn with a local
Chat Completions model and an isolated agent directory. Its native tool
`mcp_bridge_send_message` persisted the `omo` message and returned the ID
to the model. Bridge persisted the final assistant reply. Evidence covers
the standalone CLI and the configured local provider.

[OmO configuration](https://omo.dev/docs) ·
[Magpie MCP target implementation](https://github.com/yetone/magpie/blob/6dcac2a08bef7ff03ff0c4e7876ff2b8117cf1b8/internal/library/targets.go)

### mu

Register a dedicated `mu` Bridge principal as a stdio server in
`~/.mu/agent/mcp.json` and grant it access to the project. This example
exposes the send tool directly.

```json
{
  "mcpServers": {
    "bridge": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "mu"],
      "exposure": "hidden",
      "toolExposure": { "send_message": "direct" }
    }
  }
}
```

To delegate, configure a command target with the absolute `mu` executable,
`promptMode: "argument"`, and the arguments below. Inherit the environment
needed for your mu configuration and model provider.

```json
["--provider", "provider-id", "--model", "model-id", "--print", "--no-session", "--tools", "mcp__bridge__send_message", "--"]
```

The official mu-agent 0.3.13 CLI discovered all eleven Bridge tools.
The default Judge permissions refused the unattended test call.
An isolated repeat used mu's Full mode with only the exact synthetic
`send_message` tool exposed to a local scripted model. mu persisted the
message under its own identity, returned the ID to the model, and
completed the Bridge Worker task. The desktop app and hosted model
services remain unverified.

[mu CLI and permission modes](https://github.com/qybaihe/mu)

### DimCode

Configure a provider and select its model with `dim provider switch`.
Grant the `dim` principal access to the Bridge project and add a
command target under Bridge's `commands` configuration.

```json
{
  "dim": {
    "command": "/absolute/path/to/dim",
    "args": ["acp"],
    "promptMode": "acp",
    "cwd": "/absolute/path/to/project",
    "timeoutMs": 45000,
    "inheritEnv": ["PATH", "HOME"]
  }
}
```

Verified with official DimCode 0.5.35 on macOS using an isolated home and
a local scripted OpenAI Responses endpoint. The Bridge Worker delegated
a real ACP turn and persisted the returned assistant text.

For the reverse path, DimCode accepted a stdio registration through
`dim mcp add bridge -- <command> <args...>` and an authenticated
Streamable HTTP registration through `dim mcp add --transport http`.
Its native test reported zero tools on both transports, and the
HTTP-configured ACP turn made no Bridge MCP call.

The one-shot CLI exposes the configured stdio tools when the server
is selected with `--mcp-server bridge`. Register the connector with
`dim mcp add bridge -- <node> <bridge-cli> mcp <config> dim`. For a Worker
that uses this entry point, set `promptMode: "stdin"` and use:

```json
["exec", "--policy", "workspace-write", "--mcp-server", "bridge", "--stdin"]
```

The isolated fixture used a disposable working directory. DimCode's
read-only policy denied the test send. With the workspace-write policy,
the same configured client exposed the eleven Bridge tools, called
`bridge__send_message`, and returned the persisted message ID to the
scripted model. Bridge saved the delegated CLI turn's final reply.
With DimCode 0.5.35 and an isolated provider profile, Bridge also passed
the stdio connector directly in `session/new` using `acpMcpServers`. The ACP
task completed against the local Responses model. A launch probe saw no
connector process, the model request contained only built-in tools, and the
peer inbox was empty. Use the verified `exec --mcp-server bridge` entry point
when the delegated turn needs Bridge tools.

[DimAgent ACP documentation](https://www.dimcode.dev/en/docs/acp/) ·
[DimAgent CLI documentation](https://dimagent.com/en/docs/cli/)

To distinguish MCP transport and discovery failures, run the stdio
probe using the installed DimCode binary.

```sh
pnpm build
node scripts/probe-dimcode-mcp.mjs /absolute/path/to/dim
```

On DimCode 0.5.35 the probe negotiated MCP 2025-11-25 and observed
Bridge returning 11 tools to `tools/list`. DimCode reported zero tools.
The probe exits nonzero when the counts disagree. In a separate
diagnostic run DimCode also reported zero when the relay returned only
one minimal tool.

### Zed

In **Settings → AI → MCP Servers**, add a local server or merge this
entry into `context_servers` in Zed's settings. Grant the `zed`
principal access to the Bridge project.

```json
{
  "context_servers": {
    "bridge-zed": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "zed"]
    }
  }
}
```

Magpie 0.1.4174 wrote the Zed and WorkBuddy connectors in an isolated
configuration. MCP SDK clients launched the exact generated commands.
A message attributed to `zed` and its `workbuddy` reply retained the
same conversation ID. Calls from the native Zed Agent Panel and
delegation to Zed remain pending.

```sh
node scripts/verify-magpie-registrations.mjs /absolute/path/to/magpie --zed
```

[Zed MCP configuration](https://zed.dev/docs/ai/mcp)

### fx

Register the local MCP server with the official fx CLI and grant the
`fx` principal access to the Bridge project.

```sh
fx mcp add bridge -- /absolute/path/to/node /absolute/path/to/bridge-anything/dist/cli.js mcp /absolute/path/to/bridge.json fx
fx mcp show bridge
```

Use the `fx` Worker preset with the absolute fx executable. The preset
runs `fx ask --no-save`, accepts the prompt on stdin, and uses the model
and permissions from the configured profile. Inherit `HOME` or `FX_HOME`
and environment variables required by the selected model.

The official macOS arm64 fx 0.0.18 release passed SHA-256 verification.
It discovered all eleven Bridge tools. A delegated run with a local
Chat Completions fixture called `mcp_bridge_send_message` through fx's
native `toolbox` tool. The model received the persisted ID and Bridge
saved the assistant reply. The isolated fx profile allowed that exact
tool using its native permissions configuration.

For ACP delegation, set `args: ["acp"]`, `promptMode: "acp"`, and
declare the same stdio Bridge command under `acpMcpServers` on the Worker
target. In a clean fx home with no global MCP registrations, fx 0.0.18
launched the session-scoped connector. The local scripted model received
the exact message ID persisted in the peer inbox under the `fx` principal.
Bridge then recorded the final assistant text from the ACP turn.

The reproducible check launches two separate fx ACP sessions under
`fx-sender` and `fx-receiver`. It verifies that both task results persist,
both fixtures receive the IDs of their durable MCP operations, and the
reply keeps the request's conversation ID.

```sh
node scripts/verify-fx-acp.mjs /absolute/path/to/fx
```

[fx CLI](https://fx.sh/docs/using-fx/cli) ·
[fx permissions](https://fx.sh/docs/configure-fx/permissions) ·
[fx ACP](https://fx.sh/docs/using-fx/acp)

### Paseo

Start a Paseo daemon on the Worker host with a configured provider. Add
a dedicated `paseo` principal to the Bridge project and configure its
Worker target:

```json
{
  "paseo": {
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-anything/dist/adapters/paseo-worker.js", "/absolute/path/to/paseo", "claude"],
    "promptMode": "argument",
    "cwd": "/absolute/path/to/project",
    "timeoutMs": 75000,
    "inheritEnv": ["PATH", "HOME", "PASEO_HOME"]
  }
}
```

Replace `claude` with the configured provider or provider/model ID. The
Worker uses the structured-output form of `paseo run` and records the
assistant's `reply` value. Cancellation ends the Bridge Worker task.
A turn on the Paseo daemon may continue and can be cancelled from Paseo.

Configure Bridge MCP in the provider that actually runs the session.
For the Claude Code provider used by Magpie's Paseo integration, register
the stdio connector in the daemon host's Claude Code configuration under
the `paseo` principal. Use a separate provider configuration if direct
Claude Code sessions need a different Bridge identity.

The official Paseo 0.18.1 daemon delegated a Bridge Worker task through
Claude Code 2.1.332 to a local model fixture and returned the expected
structured reply. The Worker emits Draft 7 JSON Schema because the native
Paseo compiler rejects Draft 2020-12. The native provider sent a Bridge
message and retrieved the correlated reply through MCP in a second
delegation. Live model execution remains unverified.

[Paseo CLI](https://github.com/getpaseo/paseo/blob/v0.18.1/public-docs/cli.md) ·
[Magpie Paseo integration](https://github.com/yetone/magpie/blob/6dcac2a08bef7ff03ff0c4e7876ff2b8117cf1b8/internal/agent/paseo.go)

### Copilot for Obsidian

Magpie's `obsidian` entry targets Copilot for Obsidian v4. In a test vault
with Copilot's desktop Connectors feature enabled, open **Settings →
Copilot → Connectors → Add custom connector**. Paste the generated
`mcpServers` object from the prepare output, then use its prompt in a new
Copilot Chat. The temporary Bridge database grants access to the
`obsidian` principal and a synthetic peer.

```sh
node scripts/verify-workbuddy.mjs prepare obsidian
node scripts/verify-workbuddy.mjs check /absolute/path/to/generated-fixture
```

The check requires a single reply under `obsidian` in the original
conversation. A stdio MCP SDK client loaded the generated configuration,
discovered all 11 tools, read the inbox and persisted a correlated reply.
Linux CI also used Copilot's native `StdioServer` at commit `8a66bd0`
to discover Bridge tools, send a message, and read the correlated reply.
Testing a model-driven desktop chat still requires a licensed test vault
and a configured chat backend. Worker delegation into Copilot Chat remains
unverified.

[Native Obsidian Copilot acceptance](https://github.com/LofiSu/bridge-anything/actions/runs/46296103594)

[Magpie reference](https://github.com/yetone/magpie/blob/6dcac2a08bef7ff03ff0c4e7876ff2b8117cf1b8/docs/reference.md) ·
[Copilot Connectors](https://docs.obsidiancopilot.com/connectors/#add-a-custom-connector)

### VS Code, VS Code Insiders, and VSCodium

For Copilot sessions, add Bridge to the workspace-root `.mcp.json` or
the Copilot user `mcp-config.json`. Use a separate workspace or Copilot
profile for each edition when you want separate Bridge identities.
VSCodium needs a compatible Copilot Chat extension. Grant each principal
access to the relevant Bridge project.

```json
{
  "mcpServers": {
    "bridge": {
      "type": "stdio",
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "vscode"]
    }
  }
}
```

Replace the last argument with `vscode-insiders` or `vscodium` for those
editions. For editor-managed configurations, use the editor's `mcp.json`
format with the top-level key `servers` and check whether the selected
harness forwards the definition. Verify tool visibility in the intended
chat and approve the connector according to the editor's trust prompts.

The fixture starts the three generated stdio registrations with MCP SDK
clients. Each identity sends to the next, reads its own inbox, and replies
under the original conversation. Linux CI also used VS Code Stable 1.148.0,
VS Code Insiders 1.149.0, and VSCodium 1.143.17232 to register Bridge with
`--add-mcp` in isolated editor profiles and read back the exact command and
identity from each profile. Native editor tool calls and delegation into an
editor chat remain unverified.

[Editor registration acceptance](https://github.com/LofiSu/bridge-anything/actions/runs/46292020103)

```sh
node scripts/verify-vscode-mcp.mjs
```

[VS Code MCP configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) ·
[Magpie editor variants](https://github.com/yetone/magpie/blob/6dcac2a08bef7ff03ff0c4e7876ff2b8117cf1b8/internal/agent/vscode.go)

### Cherry Studio

In Cherry Studio, open **Settings → MCP → MCP Servers → Add → Import from
JSON** and paste the generated `mcpServers` object. Bind the resulting
server to the test Agent, choose a model that supports tool calls, and
send the prompt produced by the fixture.

```sh
node scripts/verify-workbuddy.mjs prepare cherry-studio
node scripts/verify-workbuddy.mjs check /absolute/path/to/generated-fixture
```

The connector runs Bridge's stdio MCP server under the dedicated
`cherry-studio` principal. The SDK fixture discovered all 11 tools and
verified that the reply appears once in the peer's inbox in the original
conversation. Linux CI also ran Cherry Studio's own stdio connection at
`835beb3` against two Bridge identities. It discovered the tools, sent
a message, and read the correlated reply. The test uses the upstream
test harness for Electron. Model-driven desktop execution and delegation
into a Cherry Agent remain unverified.

[Native Cherry Studio acceptance run](https://github.com/LofiSu/bridge-anything/actions/runs/46291647180)

[Cherry Studio MCP setup](https://www.cherryai.com/docs/en/advanced-basic/extensions/mcp/)

### Kiro Crew

Run a configured Kiro Crew gateway on the Worker host and grant a
dedicated `kiro-crew` principal access to the Bridge project. Set the
target's command to the absolute `kirocrew` executable and its preset to
`kiro-crew`. The preset calls `spawn run` in foreground mode and saves
the result it prints. For an explicitly selected Crew agent, use a
custom target with `promptMode: "argument"` and
`args: ["spawn", "run", "--agent", "your-agent", "--"]`. Pass the Crew
environment needed to find the intended local gateway and workspace.
A Bridge task cancellation terminates the local CLI. A run already
submitted to the gateway may continue there.

In the Crew dashboard's **MCP Servers** page, add a stdio connector with
the absolute Node executable and these arguments:

```json
["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "kiro-crew"]
```

Enable it for the selected Crew agent under its existing tool permission
policy. The official Kiro Crew 0.13.1 CLI submitted a Bridge Worker task
to an isolated local gateway in test mode. With no dashboard connected,
the gateway refused the spawn under its normal approval policy, and Bridge
persisted the failed task. The native MCP gateway backend separately
discovered Bridge tools over stdio and sent and retrieved a correlated
reply between two identities. This test invokes the backend directly.
Approved task completion and an agent-driven MCP call remain unverified.

[Kiro Crew command parser](https://github.com/kirodotdev/KiroCrew/blob/main/src/kiro_crew/cli_parser_agent.py) ·
[Kiro Crew MCP integrations](https://kiro.dev/docs/crew/capabilities/mcp-tools/)

### Devin CLI

Magpie's `devin` entry targets the local Devin CLI. Grant the `devin`
principal access to the project and register Bridge with:

```sh
devin mcp add --scope user bridge -- /absolute/path/to/node /absolute/path/to/bridge-anything/dist/cli.js mcp /absolute/path/to/bridge.json devin
devin mcp list
```

Use the `devin` Worker preset with the absolute Devin executable. It
runs `devin --print -- <prompt>` in the configured working directory,
which must already be trusted for non-interactive use. Keep Devin's
workspace trust and tool permission settings in force. Inherit the
environment required by the intended Devin profile and authenticate it
through Devin's normal login flow. The documented stdio ACP entry point
can also be selected explicitly with `args: ["acp"]` and
`promptMode: "acp"`.

The official macOS CLI 3000.15.14 passed SHA-256 verification against
Cognition's release manifest. In a fresh profile, `mcp add` saved the Bridge
command and `mcp list` returned it. A headless prompt stopped at Devin's login
gate. MCP tool discovery, tool calls, and authenticated task completion
remain unverified.

[Devin CLI commands](https://docs.devin.ai/cli/reference/commands) ·
[Devin CLI MCP configuration](https://docs.devin.ai/cli/extensibility/mcp/configuration) ·
[Magpie Devin entry](https://github.com/yetone/magpie/blob/6dcac2a08bef7ff03ff0c4e7876ff2b8117cf1b8/internal/agent/devin.go)

### Raycast AI

On desktop, open Raycast's **Install MCP Server** command and choose
**Standard Input/Output**. Use the generated connector name, paste its
`command` into Command, and paste its `args` JSON array into Arguments.
Open **Manage MCP Servers** to check the connection. In AI Chat, mention
the connector with `@` and submit the fixture prompt. Approve the reply
tool when Raycast asks.

```sh
node scripts/verify-workbuddy.mjs prepare raycast
node scripts/verify-workbuddy.mjs check /absolute/path/to/generated-fixture
```

The Bridge SDK fixture discovers all 11 tools and checks that one reply
from `raycast` is persisted in the original conversation. Native validation
requires Raycast Pro with an enabled AI model. Delegation into a Raycast AI
session remains pending.

[Raycast MCP manual](https://manual.raycast.com/ai/model-context-protocol)

### Step Code

Set a dedicated `stepcode` principal's project grants, then register
Bridge with the installed Step Code CLI:

```sh
step mcp add bridge -- /absolute/path/to/node /absolute/path/to/bridge-anything/dist/cli.js mcp /absolute/path/to/bridge.json stepcode
step mcp list
```

Use the `stepcode` Worker preset with the absolute `step` binary. It
reads the task on stdin in an ephemeral session. Step Code 0.1.8
completed a Worker task with `--no-tools` and sent no tool definitions
to the local scripted model. Use an explicit tool allowlist for a
target that needs Bridge MCP during its turn. Authenticate Step Code in the Worker profile using
its normal credential flow.

The official macOS arm64 Step Code 0.1.8 archive matched its SHA-256
manifest. The extracted CLI registered Bridge and listed it in an
isolated home. With a local scripted Step endpoint, the default
headless approval policy denied the attempted send. A Bridge Worker task
then succeeded using this explicit argument list with `promptMode: "stdin"`:

```json
["--print", "--no-session", "--tools", "bridge__send_message", "--tool-override", "bridge__send_message=allow"]
```

The model received only the listed tool and got the exact message ID that
Bridge persisted under `stepcode`. The Worker recorded the final assistant
reply. Authenticated Step-hosted model execution remains pending.

Reproduce the local model and native MCP round trip with the executable
and its accompanying release resources installed:

```sh
node scripts/verify-native-agent.mjs stepcode-mcp /absolute/path/to/step
```

[Step Code CLI usage](https://github.com/stepfun-ai/Step-Code/blob/main/packages/coding-agent/docs/usage.md) ·
[Step Code MCP settings](https://github.com/stepfun-ai/Step-Code/blob/main/docs/step-unified-config-and-mcp.md)


### Pi Desktop

Magpie's new `piDesktop` entry refers to PI-Desktop by vastsa. Its
desktop MCP settings accept project-scoped stdio servers. For a test
project, use the absolute Node executable and these arguments in
**Settings → Agent → MCP**:

```json
["/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "pi-desktop"]
```

Grant the dedicated `pi-desktop` principal access to that project and use
the desktop's **Test connection** before testing a chat tool call.
To delegate to an explicitly enabled PI-Desktop control server, start the
app with `PI_DESKTOP_MCP_CONTROL=1` and set
`PI_DESKTOP_MCP_MANIFEST` to the absolute path of its generated
`mcp-control.json`. Configure this Worker target:

```json
{
  "pi-desktop": {
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-anything/dist/adapters/pi-desktop-worker.js"],
    "cwd": "/absolute/path/to/project",
    "timeoutMs": 85000,
    "stopGraceMs": 12000,
    "inheritEnv": ["PI_DESKTOP_MCP_MANIFEST"]
  }
}
```

To select a model explicitly, append the configured PI-Desktop
`providerId` and `modelId`, in that order, to the adapter arguments.
With both omitted, PI-Desktop chooses its configured default. Add
the provider through PI-Desktop settings before running the Worker.

The Worker uses the manifest's loopback endpoint and bearer token,
creates a fresh desktop session, and waits for assistant text. If it
observes an approval request, it fails the task and requests an abort.
With `stopGraceMs` configured, Bridge signals the local Worker first.
It requests a desktop turn abort during that window when it has a
session ID. Bridge forcibly stops the process if the window expires.
The authenticated Worker contract passed a loopback fixture.
Magpie 0.1.5091 also wrote `servers/bridge-pi-desktop.json` under the
isolated `PI_DESKTOP_AGENTS_DIR`. The verifier opened the resulting
stdio command with the MCP SDK, sent a message as `pi-desktop`, and
received a reply from `workbuddy` on the same conversation.

```sh
node scripts/verify-magpie-registrations.mjs /absolute/path/to/magpie --pi-desktop
```

The official macOS ARM64 PI-Desktop v0.23.0 release exposed the native
control tools, created a session, and returned its idle status and empty
transcript over authenticated loopback MCP. For a dedicated test
instance, use the generated manifest and a disposable project:

```sh
node scripts/verify-pi-desktop-control.mjs /absolute/path/to/mcp-control.json /absolute/path/to/test-project
```

PI-Desktop also persisted explicitly provided model identifiers on a new
session and returned both via `pi_session_get`. Add optional provider
and model IDs to the verifier to reproduce the readback. This check
creates a session without prompting the model.

Native Worker delegation also passed with PI-Desktop v0.23.0 and a
scripted loopback OpenAI-compatible provider. The desktop sent the
delegated marker to the selected model. Bridge reopened its database
and read the exact reply. With a test provider configured in the
isolated app, run:

```sh
pnpm build
node scripts/verify-pi-desktop-worker.mjs /absolute/path/to/mcp-control.json /absolute/path/to/test-project provider-id model-id
```

The official desktop also loaded the stdio connector under
`PI_DESKTOP_AGENTS_DIR/servers`. In a separate disposable chat, a
loopback scripted model activated `mcp_bridge_pi_desktop_send_message`
via `ToolSearch` and invoked it. The model received a receipt containing
the exact ID persisted in the peer inbox under `pi-desktop`.

The first probe encountered PI-Desktop's normal approval prompt. The
successful dispatch used PI-Desktop's explicit session permission mode
in a disposable profile whose local scripted model only requested the
test send. The Worker does not configure the approval mode. Hosted
model execution remains unverified.

[Magpie PI-Desktop entry](https://github.com/yetone/magpie/blob/de0d0831724d269aab12fb78ec48f85f00be18df/internal/agent/pidesktop.go) ·
[PI-Desktop MCP configuration](https://github.com/vastsa/PI-Desktop/blob/main/docs/spec/07-plugins/01-plugin-system.md) ·
[PI-Desktop loopback control](https://github.com/vastsa/PI-Desktop#MCP)

### MiMo Code

Set the `mimocode` Worker preset with the absolute Xiaomi `mimo`
executable. It starts one headless turn using `mimo run -- <prompt>`.
Set the target's working directory to a project whose configuration
and plugins you trust. The headless CLI loads project settings without
the interactive workspace trust prompt.

Grant the `mimocode` principal access to the project and configure an
OpenCode-format local connector in MiMo Code's configuration:

```json
{
  "mcp": {
    "bridge": {
      "type": "local",
      "command": ["/absolute/path/to/node", "/absolute/path/to/bridge-anything/dist/cli.js", "mcp", "/absolute/path/to/bridge.json", "mimocode"]
    }
  }
}
```

The official macOS arm64 MiMo Code 0.1.18 binary was extracted from
its SHA-256-verified release. In an isolated profile, `mimo mcp list`
reported the Bridge connector connected. A Worker task used that
configuration and a local scripted Chat Completions endpoint. MiMo Code
discovered `bridge_send_message` through `mcp_tool_search`, executed it
through `mcp_tool_use`, and returned the exact durable message ID to
the model. Bridge persisted the final task reply. The test allowed only
the named send tool in the MiMo Code permissions and used no hosted
model account.

Reproduce the Worker and native tool round trip with:

```sh
node scripts/verify-native-agent.mjs mimocode-mcp /absolute/path/to/mimo
node scripts/verify-native-agent.mjs mimocode-acp-mcp /absolute/path/to/mimo
```

MiMo Code 0.1.18 also completed the same round trip over ACP with
`args: ["acp"]`, `promptMode: "acp"`, and the connector declared in
`acpMcpServers`. The fixture has no persistent MCP registration in this
mode and checks the returned ID against the peer inbox.

[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code) ·
[Non-interactive behavior](https://github.com/XiaomiMiMo/MiMo-Code/blob/main/SECURITY.md) ·
[Magpie MCP mapping](https://github.com/yetone/magpie/blob/de0d0831724d269aab12fb78ec48f85f00be18df/internal/library/targets.go)

### Prime Agent

Grant `prime-agent` access to the Bridge project, then configure its
stdio registration:

```sh
prime-agent mcp add bridge -- /absolute/path/to/node /absolute/path/to/bridge-anything/dist/cli.js mcp /absolute/path/to/bridge.json prime-agent
prime-agent mcp list
```

Use the `prime-agent` Worker preset with the absolute executable. It
runs print mode in an ephemeral session and leaves Prime Agent's own
tool and workspace policies in effect. Configure the intended model
and credentials in the Worker profile.

The SHA-256-verified official macOS arm64 Prime Agent 0.10.5 executable
added and listed the Bridge stdio registration in an isolated home.
The same executable completed a Bridge Worker task in a fresh profile
with a loopback custom model. Bridge saved the assistant reply. Hosted
model execution and durable MCP dispatch remain pending.

```sh
node scripts/verify-native-agent.mjs prime-agent /absolute/path/to/prime-agent
node scripts/verify-native-agent.mjs prime-agent-acp /absolute/path/to/prime-agent
node scripts/verify-native-agent.mjs prime-agent-acp-mcp /absolute/path/to/prime-agent
```

[Prime Agent CLI](https://github.com/PrimeIntellect-ai/prime-agent/tree/main/crates/pa-cli) ·
[Prime Agent release](https://github.com/PrimeIntellect-ai/prime-agent/releases/tag/v0.10.5)

With the same fixture, the `--mode acp` entry point completed a Worker
turn. The verifier gives each ACP run its own `--daemon-socket` so a
running daemon cannot select a different model. The isolated daemon
accepted a session-scoped stdio declaration and completed the turn,
but the model request did not expose any direct Bridge tools and no
message was persisted. Session-scoped MCP dispatch remains pending.

### Kigi

Register a stdio connector for the dedicated `kigi` principal:

```sh
kigi mcp add --scope user bridge -- /absolute/path/to/node /absolute/path/to/bridge-anything/dist/cli.js mcp /absolute/path/to/bridge.json kigi
kigi mcp list
```

Grant that principal access to the project. Use the `kigi` Worker
preset with the absolute Kigi executable and a configured model. The
preset passes one task via `--single=` and captures plain output.

The official SHA-256-verified macOS arm64 Kigi 0.1.20 registered and
listed Bridge in an isolated home. The same CLI completed a delegated
Worker task with a local scripted Chat Completions endpoint and Bridge
saved the reply. In a separate headless turn, the native MCP tool
dispatched a message as `kigi`. The local model received the exact message
ID found in the peer inbox. The fixture allows the one named send tool.
Hosted model execution remains pending.

```sh
node scripts/verify-native-agent.mjs kigi-mcp /absolute/path/to/kigi
```

[Kigi CLI](https://www.kigicli.dev/) ·
[Kigi 0.1.20](https://github.com/ZacharyZhang-NY/Kigi-CLI/releases/tag/v0.1.20)

### Shelley

Start Shelley with a configured model and a local Unix socket, and
grant a `shelley` principal access to the Bridge project. Configure
the Bridge Worker target as follows:

```json
{
  "shelley": {
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-anything/dist/adapters/shelley-worker.js", "/absolute/path/to/shelley", "/absolute/path/to/shelley.sock"],
    "cwd": "/absolute/path/to/project",
    "timeoutMs": 70000
  }
}
```

The Worker passes its working directory to the server, disables tools
and waits for the new ephemeral conversation to finish. Shelley archives
it, then the adapter reads the final response by conversation ID. A
Shelley turn accepted before Worker cancellation may continue.

For outbound MCP, use Bridge's authenticated HTTP listener and add a
server with `shelley mcp add` pointing to its `/mcp` URL. Supply the bearer
header for the separate `shelley` principal using the options documented
by `shelley mcp add -h`. Run `shelley mcp list bridge` to check discovery.

The official SHA-256-verified macOS arm64 Shelley v0.2095.947501542
completed a Bridge delegation with its built-in predictable model.
In a separate native CLI call, `shelley mcp call bridge.send_message`
returned exactly the ID persisted under `shelley` in the peer inbox.
An agent-driven MCP call during a delegated turn and hosted model
execution remain pending.

To reproduce both checks locally with the Shelley executable:

```sh
pnpm build
node scripts/verify-shelley.mjs /absolute/path/to/shelley
```

The script starts isolated Unix socket and loopback HTTP listeners and
uses Shelley's built-in predictable model.

[Shelley CLI and MCP FAQ](https://shelley.dev/docs/faq) ·
[Shelley release](https://github.com/boldsoftware/shelley/releases/tag/v0.2095.947501542)

### Craft Agents

Create a workspace MCP source with the stdio transport. Set `mcp.command`
to the absolute Node executable and `mcp.args` to the absolute Bridge CLI
path, `mcp`, the absolute Bridge config path, and `craft-agents`.
Grant that principal access to the desired Bridge project and enable the
source in the Craft session. Magpie maps Craft's global skills directory.
Craft manages MCP sources per workspace.

The official Craft Agents v0.16.2 MCP client initialized the Bridge CLI,
discovered `send_message`, and returned the exact durable ID in the peer
inbox. Reproduce with the upstream TypeScript file and its dependencies
installed in the Craft checkout:

```sh
pnpm build
node scripts/verify-craft-mcp.mjs /absolute/path/to/craft-agents-oss/packages/shared/src/mcp/client.ts
```

For delegation, set the Worker target's `preset` to `craft-agents`,
`command` to the absolute `craft-cli` executable, and `cwd` to the intended
workspace directory. The preset selects Craft's `safe` permission mode and
passes the prompt over stdin. Explicitly include any required provider
environment variable names in the target's `inheritEnv` list. For a
delegated turn that needs a workspace MCP source, use an explicit command
configuration with the same arguments and add `--source bridge`, where
`bridge` is the Craft source slug.

The MCP test exercises Craft's stdio client directly. Workspace source
loading in the desktop app, a model-driven tool call, and execution
through the Worker with an installed Craft server remain pending.

[Craft MCP source configuration](https://thecraftagents.com/docs/sources/mcp-servers/overview/) ·
[Craft v0.16.2 headless CLI](https://github.com/craft-ai-agents/craft-agents-oss/blob/v0.16.2/apps/cli/src/index.ts) ·
[Craft v0.16.2 MCP client source](https://github.com/craft-ai-agents/craft-agents-oss/blob/v0.16.2/packages/shared/src/mcp/client.ts) ·
[Magpie workspace mapping](https://github.com/yetone/magpie/blob/e6cfc4335ba4019dd48b89c6c4417e41b20980e1/internal/library/targets.go)

### Orca

Orca is an Agent host. To expose Bridge tools in an Orca-launched session,
add the Bridge connector to the underlying Agent using that Agent's
documented MCP configuration. Use a distinct Bridge principal for each
Orca-hosted identity you want to distinguish. Orca also documents
**Settings → Integrations → MCP** for host-managed endpoints available to
compatible Agent CLIs. That path must be verified per underlying Agent
before depending on it for identity routing.

The installed Orca 1.4.277 CLI documents machine-readable launch and
transcript commands:

```sh
orca agent launch --help
orca agent read --help
```

Launch acknowledges that a session was started. The transcript can report
a turn as `working`, or omit the turn state when it is unknown. Configure a Worker target with these fields. Register the project folder
in the local Orca host and set the target's `cwd` to that folder.

```json
{
  "orca": {
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-anything/dist/adapters/orca-worker.js", "/absolute/path/to/orca", "codex"],
    "cwd": "/absolute/path/to/project",
    "timeoutMs": 270000
  }
}
```

The adapter requests a structured chat, requires a journaled prompt, and
polls the returned session until Orca records completion. It returns the
final assistant text. Orca applies the underlying Agent's host settings.
Canceling the Bridge task can leave the Orca chat running. An offline CLI
fixture verified that a partial reply was ignored and the final reply was
returned.

On a local Orca 1.4.277 host, structured launches journaled the prompt
for Cursor, Claude, and Grok. The Bridge Worker read Cursor's completed
transcript and persisted the assistant text. The text was a payment
setup prompt and did not contain the requested test marker. In separate
Orca CLI launches, Claude's configured provider reported quota exhaustion
and Grok requested sign-in. Codex required installation of its Orca chat
runtime. Successful model execution and native MCP dispatch through Orca
remain unverified. A provider notice delivered as an assistant message
in a completed transcript is returned as text, exactly as Orca reports it.

[Orca MCP settings](https://orca.dev/docs/cli/skills) ·
[Orca CLI reference](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/cli/reference.mdx)

Run the live Worker check against a registered test workspace and an
Agent with a working structured chat runtime and provider:

```sh
pnpm build
node scripts/verify-orca-worker.mjs /absolute/path/to/orca /absolute/path/to/test-workspace cursor
```

This opens a chat on the local Orca host, then checks that the exact
random marker survives reopening the isolated Bridge database. A
completed transcript containing only a provider notice fails the check.

### AionUi

In AionUi's MCP settings, add a stdio server with the absolute Node
executable as its command. Set the arguments to the absolute Bridge CLI
path, `mcp`, the absolute Bridge configuration path, and `aionui`. Grant
the corresponding Bridge principal access to the intended project.
Configure a distinct principal for each underlying Agent whose messages
need separate attribution.

The official macOS arm64 AionCore v0.2.2 binary passed the native
`config mcp test-connection` check in a temporary loopback-only instance.
It discovered 11 tools, including messaging, shared memory, and
delegation. The same probe passed over Streamable HTTP using the
`http` transport type and the bearer credential for `aionui`. The
credential-free probe was rejected. To reproduce, build Bridge and run
the following with
`AIONUI_BASE_URL`, `AIONUI_CONVERSATION_ID`, and `AIONUI_USER_ID` set for
a local AionCore test instance on the same machine:

```sh
pnpm build
node scripts/verify-aionui-mcp.mjs /absolute/path/to/aioncore
```

A separate check in an isolated AionCore v0.2.2 instance created the
stdio connector with `config mcp servers create`, enabled it using
`config mcp servers toggle`, and read it back using
`config mcp servers list`. The active connector retained the
`aionui` principal in its arguments. The CLI accepts a JSON object with
`name` and `transport` on stdin for creation and a JSON object with the
returned `server_id` for toggling. Inspect the enabled state before
toggling an existing connector.

For a Worker that runs AionUi's built-in Aionrs Agent, configure an
absolute Node command with these arguments:

```json
[
  "/absolute/path/to/bridge-anything/dist/adapters/aioncore-worker.js",
  "http://127.0.0.1:31887",
  "aioncore-provider-id",
  "model-id"
]
```

Use a dedicated loopback-only AionCore v0.2.2 instance in local mode.
The adapter creates a fresh conversation per task, waits for the turn
to finish, and returns only visible completed text associated with the
turn ID that AionCore acknowledged. A tool approval request fails the
Bridge task. The AionCore conversation can remain after cancellation
or failure. Video, attachments, and other Agent backends are outside
this adapter's current interface.

The official AionCore v0.2.2 binary handled a real Bridge Worker
delegation backed by a scripted local OpenAI-compatible model.
Bridge persisted the exact expected reply. To reproduce, use a
disposable AionCore data directory because the verifier creates a
fixture provider, a Bridge MCP connector, and test conversations:

```sh
pnpm build
node scripts/verify-aioncore-worker.mjs http://127.0.0.1:31887
```

The verifier also runs an Aionrs conversation in which the local
scripted model requests `send_message`. It approves only that exact
fixture invocation through AionCore's one-time confirmation endpoint.
The test verifies the recipient, the `aionui` sender identity, and
that the result returned to the model contains the same ID as the
message in the Bridge inbox. Hosted model execution remains
unverified.

[AionUi MCP configuration](https://github.com/iOfficeAI/AionUi/wiki/MCP-Configuration-Guide) ·
[AionCore v0.2.2 release](https://github.com/iOfficeAI/AionCore/releases/tag/v0.2.2)

### T3 Code

Run T3 Code on the Worker host, register the project in T3 Code, and
configure its default provider and permissions. You can append a T3
provider instance ID and model slug, in that order, to the adapter
arguments to select them explicitly. Set the Bridge target's
`cwd` to that project:

```json
{
  "t3code": {
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-anything/dist/adapters/t3code-worker.js", "/absolute/path/to/t3"],
    "cwd": "/absolute/path/to/registered/project",
    "timeoutMs": 250000,
    "stopGraceMs": 1000,
    "inheritEnv": ["HOME", "PATH"]
  }
}
```

The adapter uses T3 Code v0.1.13's host-side `thread start` command and
passes the task over stdin. It saves assistant text only when T3 Code
returns a thread ID, run ID, and completed status. A run that waits for
input returns a Bridge task failure. The CLI can exit before the
server-side thread stops. Verify the thread in T3 Code before
resubmitting a task after cancellation.

For calls back into Bridge, configure Bridge MCP in the underlying
Agent and assign a distinct principal for that Agent. T3 Code also
offers its own OAuth MCP endpoint for external callers. The Worker
uses the local CLI and its existing connection to the T3 host.

The official T3 Code v0.1.13 binary delegated a real Codex turn against a
local scripted Responses endpoint. The verifier confirmed the request
contained the Bridge task and the persisted reply was the exact expected
marker. Use an installed Codex CLI and a model slug it advertises:

```sh
pnpm build
node scripts/verify-t3code-worker.mjs /absolute/path/to/t3 gpt-6.2-sol
```

The verifier starts an isolated T3 host and project. The T3-hosted
Codex turn also calls Bridge's native `send_message` over stdio. The
model receives the same durable ID that appears in the peer inbox
under the `t3code` identity. The fixture registers the tool with
`omit_tools_from = ["code_mode", "deferred"]` to expose it directly to
the scripted model. Hosted model execution remains unverified.

[T3 Code v0.1.13 outside agents and local CLI](https://github.com/pingdotgg/t3code/blob/v0.1.13/docs/user/outside-agents.md) ·
[T3 Code v0.1.13 CLI result implementation](https://github.com/pingdotgg/t3code/blob/v0.1.13/apps/server/src/cli/thread.ts)

### DS Bot

DS Bot by Fei-Craft runs as an independent desktop app or a DeepSeek
Harness plugin. Enable its external API on loopback and issue a token
scoped to the intended Bot with read and message access. The Worker uses
the authenticated MCP endpoint, starts a background task, polls the
returned run ID, and saves complete text. It requests cancellation for
unfinished runs when the Worker stops and rejects runs waiting for human
input.

```json
{
  "ds-bot": {
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-anything/dist/adapters/dsbot-worker.js", "http://127.0.0.1:8080/mcp", "bot-id"],
    "cwd": "/absolute/path/to/project",
    "timeoutMs": 135000,
    "stopGraceMs": 12000,
    "inheritEnv": ["DSBOT_MCP_TOKEN"]
  }
}
```

Use the actual external API port and supply the token through
`DSBOT_MCP_TOKEN`. For the reverse direction, the Magpie Library maps
`ds-bot` to the separate DS Bot home and writes DSH MCP configuration
to its profile patches. Use the dedicated `ds-bot` Bridge identity.

DS Bot 0.4.2 ran in an isolated DeepSeek Harness 0.2.2-rc.5 web
profile with `ds-bot` enabled in `dsh.profile.bundles`. Bridge
submitted a background task to the authenticated native MCP API
using a token scoped to the test Bot. The Bot sent the task to a
scripted local DeepSeek Messages endpoint. Bridge reopened SQLite
and recovered the exact reply. With a dedicated Bot and test model
configured, export its scoped token as `DSBOT_MCP_TOKEN` and run:

```sh
pnpm build
node scripts/verify-dsbot-worker.mjs http://127.0.0.1:8080/mcp bot-id
```

In the same isolated deployment, a native DS Bot background task
loaded the Bridge stdio connector from the DSH profile's
`cordis.patch.yml` via `@deepseek-ai/dsh-mcp-client`. The scripted
model invoked `send_message` during the task and received the exact ID
that Bridge stored in the peer inbox under the `ds-bot` identity.
To verify both directions, give the test connector an isolated Bridge
database with `ds-bot` and `peer` grants to project `smoke`. Pass
that database as the verifier's final argument:

```sh
node scripts/verify-dsbot-worker.mjs http://127.0.0.1:8080/mcp bot-id /absolute/path/to/test-inbox.sqlite
```

The verifier checks the random message body and sender in the inbox
and requires the delegated answer to equal that message's ID. Hosted
model execution remains unverified.

[DS Bot v0.4.2 MCP interface](https://github.com/Fei-Craft/DS-Bot/blob/v0.4.2/ds-bot/src/host/api/mcp.js) ·
[Magpie DS Bot setup](https://usemagpie.ai/docs/ds-bot)

### AtomCode

Configure the target's `preset` as `atomcode`, its `command` as the
absolute AtomCode executable, and its `cwd` as the intended project.
Include `HOME`, `PATH`, and `ATOMCODE_HOME` in `inheritEnv` as needed.
The preset runs a single ephemeral text turn with tools disabled and
binds the task text as the value of `--prompt=`.

For use inside AtomCode's interactive sessions, register a connector
under the dedicated Bridge principal:

```sh
atomcode mcp add --global bridge /absolute/path/to/node /absolute/path/to/bridge-anything/dist/cli.js mcp /absolute/path/to/bridge.json atomcode
```

The official AtomCode 5.2.9 macOS ARM CLI wrote the stdio command and
arguments to an isolated `mcp.json`. In a separate Worker test, it sent
a prompt starting with `--` unchanged to a local scripted OpenAI-compatible
model, offered zero tools, and persisted the expected reply.

In an isolated native AtomCode session, the local scripted model found
`mcp__bridge__send_message` through `mcp_search`. A headless run using
default permissions denied the send. With only that tool allowed in the
isolated AtomCode settings, the model received the durable ID matching
the peer inbox entry under the `atomcode` identity. To reproduce:

```sh
pnpm build
node scripts/verify-atomcode-mcp.mjs /absolute/path/to/atomcode
```

Hosted model execution remains unverified.

[AtomCode documentation](https://atomcode.atomgit.com/docs/en/index.html) ·
[Magpie AtomCode provider configuration](https://usemagpie.ai/docs/atomcode)

### Open Code Review

Set the Worker target's `preset` to `ocr`, `command` to the absolute
Open Code Review executable, and `cwd` to the Git workspace whose
changes should be reviewed. Configure OCR's model provider for the
Worker user. The preset runs a workspace diff review, passes the
delegated instructions as `--background`, and returns the JSON review
report. Inspect the report status and coverage when using a partial
result.

The official macOS ARM64 Open Code Review 1.14.4 binary completed a
Bridge delegation for a one-file synthetic Git diff. The loopback
scripted model received the exact delegated background, including its
leading dashes. After reopening SQLite, Bridge read a completed JSON
report showing one reviewed file. To reproduce:

```sh
pnpm build
node scripts/verify-ocr-worker.mjs /absolute/path/to/ocr
```

The script creates a disposable Git repository and configures a local
fixture provider. Direct OCR-to-Bridge MCP dispatch and hosted model
execution remain unverified.

[Open Code Review CLI reference](https://github.com/alibaba/open-code-review/blob/main/pages/src/content/docs/en/cli-reference.md) ·
[Open Code Review provider configuration](https://github.com/alibaba/open-code-review/blob/main/pages/src/content/docs/en/configuration.md)

### Snow CLI

Configure a Worker target with the absolute Snow executable as
`command`, `args: ["--acp"]`, `promptMode: "acp"`, and the project
directory as `cwd`. Configure the provider in the Snow profile used by
the Worker. Pass through `SNOW_CONFIG_DIR` for a custom profile directory.

The published `snow-ai@0.9.19` executable received a Bridge delegation
over ACP, passed it to a loopback scripted model, and returned the
expected text through the persisted task result.

```sh
pnpm build
node scripts/verify-snow-worker.mjs /absolute/path/to/snow --mcp
```

The `--mcp` fixture configures Bridge as a stdio server in Snow's
`settings.json` and permits only its inbox, reply, and send tools under
`alwaysApprovedTools` in the disposable project's `.snow/permissions.json`.
Snow read a message from the peer, used the returned ID to reply in the
same conversation, and sent a separate message. Both outgoing messages
were attributed to the `snow` principal and their persisted IDs matched
the receipts returned to the model. Use the Snow-discovered tool names
when granting these permissions. Hosted model execution remains unverified.

[Snow CLI upstream](https://github.com/MayDay-wpf/snow-cli) ·
[Magpie Snow profile configuration](https://usemagpie.ai/docs/snow-cli)

### Cindy

Cindy's custom MCP connector accepts Streamable HTTP with request headers.
Create a separate Bridge principal named `cindy`, grant it the intended
project, and map it to `BRIDGE_CINDY_TOKEN` in
`http.tokenEnvByPrincipal`. Start the
[Bridge HTTP server](../README.md#connect-over-http) on the machine
running Cindy. In Cindy, add a custom MCP connector with these fields:

| Cindy field | Value |
| --- | --- |
| ID | `bridge-anything` |
| Name | `Bridge Anything` |
| Transport | HTTP (Streamable HTTP) |
| URL | `http://127.0.0.1:8870/mcp` |
| Header | `Authorization` with value `Bearer <Cindy token>` |

The upstream connector validator and its tests cover these fields.
Bridge's HTTP tests verify identity-bound inbox delivery and replies over
the same protocol. Native Cindy execution, the behavior of each bundled
runtime, and Worker delegation to Cindy remain unverified.

[Cindy connector validation](https://github.com/makecindy/cindy/blob/57f3bce95d7e7e509b06dee7c24dc9c0d79eede0/apps/desktop/src/main/maker-host/custom-mcp-store.ts) ·
[Cindy connector tests](https://github.com/makecindy/cindy/blob/57f3bce95d7e7e509b06dee7c24dc9c0d79eede0/apps/desktop/src/main/maker-host/__tests__/custom-mcp-store.test.ts)

### Lody

On the machine running the Lody daemon, configure a Bridge HTTP principal
named `lody`, grant it the intended project, and add a mapping from
`lody` to `BRIDGE_LODY_TOKEN` under `http.tokenEnvByPrincipal`. Start
the [Bridge HTTP server](../README.md#connect-over-http). Make the same
token available in the environment of the Lody daemon on that machine.

Register the connector in your Lody workspace and select it for a session
whose runtime supports Streamable HTTP MCP:

```sh
lody mcp add bridge-anything --workspace your-workspace \
  --url http://127.0.0.1:8870/mcp \
  --bearer-token '${BRIDGE_LODY_TOKEN}'
```

The single quotes preserve the environment reference when the workspace
entry is written. Run the session on the Bridge host so the loopback URL
resolves there. The published Lody CLI 0.117.1 declares this connector
format. Native Lody message delivery and delegation remain unverified.
Lody's documented session creation workflow requires a running daemon,
and transcript observation requires workspace access.

[Lody MCP CLI implementation](https://github.com/LodyAI/Lody/blob/main/apps/cli/src/commands/mcp.ts) ·
[Lody ACP transport matrix](https://lody.ai/docs/acp-feature-support/) ·
[Lody session CLI](https://lody.ai/docs/cli/#session-commands)

### OpenBot desktop

Magpie's OpenBot entry refers to the Electron workspace maintained by
Nightly Labs. Add an `openbot` Bridge principal with a grant for the
intended project and map it to `BRIDGE_OPENBOT_TOKEN` in
`http.tokenEnvByPrincipal`. Start the
[Bridge HTTP server](../README.md#connect-over-http) on the machine
hosting the OpenBot runtime.

In OpenBot, add an MCP server using the HTTP transport, with URL
`http://127.0.0.1:8870/mcp`. Set the header name to `Authorization`
and the value to `Bearer <OpenBot token>`. Select the connector for the
intended OpenBot agent. Use a separate token for each Bridge identity
if you configure multiple OpenBot agents.

Linux CI ran the upstream OpenBot backend at `00e49e3` with a
temporary OpenBot database. Its MCP gateway sent a message through
Bridge's HTTP server with the configured Bearer header. The receipt
returned to OpenBot matched the ID of the only message in the
recipient inbox after Bridge reopened SQLite.

For incoming delegation, enable **Local scripts** for the target OpenBot
agent and keep OpenBot running on the Worker host. Use the agent ID from
`openbot-cli list` and the absolute path to the CLI module shipped with
OpenBot:

```json
{
  "command": "/absolute/path/to/node",
  "args": ["/absolute/path/to/openbot-cli.mjs", "run", "agent-id", "-", "--wait", "--timeout", "45s"],
  "promptMode": "stdin",
  "cwd": "/absolute/path/to/workspace",
  "timeoutMs": 55000,
  "inheritEnv": ["OPENBOT_AUTOMATION_DIR"]
}
```

Set `OPENBOT_AUTOMATION_DIR` to the app's automation directory in the
Worker environment. The CLI reads the local API connection files from
that directory. If OpenBot reports a pending approval, resolve it in
the app. A timeout stops the CLI's wait and the OpenBot delivery may
continue. Check the existing delivery before submitting another task.

[OpenBot Local scripts and CLI](https://github.com/nightly-labs/openbot/blob/00e49e3d7597d646a6ba44f5639a904e64a55a02/docs/automation.md) ·
[Native gateway acceptance](https://github.com/LofiSu/bridge-anything/actions/runs/46273566458)

[OpenBot MCP connector contract](https://github.com/nightly-labs/openbot/blob/00e49e3d7597d646a6ba44f5639a904e64a55a02/packages/contracts/src/ipc-mcp-servers.ts) ·
[Magpie OpenBot integration](https://usemagpie.ai/docs/openbot)

### miniQ

In miniQ's MCP settings, add a stdio server named `bridge`. Set its
command to the absolute Node.js executable and its arguments to the
absolute Bridge CLI path, `mcp`, the absolute Bridge configuration
path, and `miniq`. Give that Bridge principal a grant to the project.
The desktop form splits its argument field on whitespace, so use
paths without spaces for this form.

For delegation, set the Worker target's `preset` to `miniq`,
`command` to the absolute miniQ CLI executable, and `cwd` to the
intended project directory. The preset uses `miniq exec -` with the
task on stdin and returns the final answer from stdout. It keeps miniQ's
default unattended approval behavior.

Linux CI built the upstream miniQ 0.1.251 daemon at `46d7080`. Its
native agent discovered `send_message`, requested approval, and called
Bridge over stdio after approval. Bridge reopened the SQLite database
and found exactly one message attributed to `miniq` in the peer inbox.
The acceptance used miniQ's scripted model. A separate test ran the
official CLI through the Bridge Worker preset against an isolated
daemon and a loopback Chat Completions model. Bridge reopened SQLite
and recovered the successful task and its exact answer. Native desktop
delivery and hosted model execution remain unverified.

[Native Linux acceptance](https://github.com/LofiSu/bridge-anything/actions/runs/46272313340)

[miniQ desktop MCP form](https://github.com/LeadingThink/miniQ/blob/46d70809df120e20da2cc3e2a40fec931ab26155/apps/desktop/src/components/Mcp.tsx) ·
[miniQ CLI argument contract](https://github.com/LeadingThink/miniQ/blob/46d70809df120e20da2cc3e2a40fec931ab26155/crates/miniq-cli/src/args.rs)

### Tuanjie Cowork and Codely

Tuanjie Cowork uses Codely sessions. For Bridge delegation through the
standalone CLI, set the target's `preset` to `codely`, `command` to
the absolute Codely executable, and `cwd` to the intended workspace.
Configure the model in Codely for the Worker account. The preset passes
a single prompt, requests text output, and uses Codely's default
approval mode.

For stdio MCP in Codely, grant the Bridge principal `codely` access to
the project, then add the connector from the intended workspace:

```sh
codely mcp add bridge /absolute/path/to/node /absolute/path/to/bridge-cli.js mcp /absolute/path/to/bridge.json codely
```

Cowork desktop exposes custom MCP servers under **Manage MCP servers**.
The official Codely CLI 1.0.0-rc.74 on Linux reports the Bridge stdio
server as reachable with `codely mcp list --test`. The same release
requires a Codely OAuth sign-in before headless OpenAI authentication,
even with a loopback provider. Authenticated Worker execution, native
message calls, and Cowork desktop delivery remain unverified.

[Codely CLI reference](https://codely-docs.tuanjie.cn/en/features-introduction/command-line-arguments/) ·
[Cowork MCP setup](https://codely-docs.tuanjie.cn/en/learn/cowork-generator-mcp/) ·
[Magpie Cowork entry](https://usemagpie.ai/docs/tuanjie-cowork)

### Nowledge Mem

Magpie configures a model provider for Nowledge Mem. Nowledge Mem also
exposes its own Streamable HTTP MCP server at
`http://127.0.0.1:14242/mcp` by default. An agent that supports both
connectors can register Nowledge Mem for recall and Bridge Anything for
project messages, delegation, and versioned shared memory.

Use the agent host's Nowledge connector settings to select the intended
Mem Space. Use the Bridge project's grants independently. A Mem Space
name does not grant access to a Bridge project or identify a Bridge
principal. To share a selected recalled record with Bridge agents,
write it explicitly using `memory_put` in the intended project. Supply
the current Bridge entry version when updating and include the external
reference in the entry when other agents need to trace the source.

This entry records the upstream memory tool contract. A native
Nowledge-to-Bridge workflow and Worker delegation to Nowledge have yet
to be verified. The documented Nowledge MCP endpoint provides memory
tools.

[Nowledge MCP client setup](https://github.com/nowledge-co/community#direct-mcp) ·
[Nowledge API reference](https://mem.nowledge.co/docs/api) ·
[Magpie Nowledge adapter](https://github.com/yetone/magpie/blob/main/internal/agent/nowledgemem.go)

### Cursor Private Inference

Magpie's `cursor-local` entry detects the Cursor Private Inference
build from its product metadata. Cursor documents remote MCP
availability in Admin Private Inference. Allow the Bridge endpoint
under the team's MCP policy if the workspace uses an allowlist.

For a configured Bridge HTTP endpoint, grant a dedicated principal
such as `cursor-local` access to the project and map it to
`BRIDGE_CURSOR_LOCAL_TOKEN` under `http.tokenEnvByPrincipal`. Configure
a Streamable HTTP MCP server in Cursor with its own token:

```json
{
  "mcpServers": {
    "bridge-anything": {
      "url": "https://bridge.example.com/mcp",
      "headers": {
        "Authorization": "Bearer ${env:BRIDGE_CURSOR_LOCAL_TOKEN}"
      }
    }
  }
}
```

Set the variable in Cursor's launch environment and replace the URL
with the [Bridge HTTPS endpoint](../README.md#connect-over-http).
Connection and model-driven tool calls in the exact Magpie-detected
Private Inference build remain unverified, along with Worker execution
through that editor build.

[Magpie Cursor Local detection](https://github.com/yetone/magpie/blob/21a0644c10fa306c0aea60a62f7dca5cd1b05192/internal/agent/cursorlocal.go) ·
[Cursor Private Inference release notes](https://cursor.com/docs/release-notes/ide) ·
[Cursor HTTP MCP configuration](https://cursor.com/docs/mcp)

### GitHub Copilot for JetBrains

Create a Bridge principal named `copilot-jetbrains` and grant it access
to the intended project. Open Copilot Chat in Agent mode and select
**Add MCP Tools**. Merge this entry into the Copilot `mcp.json` file:

```json
{
  "servers": {
    "bridge": {
      "command": "/absolute/path/to/node",
      "args": [
        "/absolute/path/to/bridge-cli.js",
        "mcp",
        "/absolute/path/to/bridge.json",
        "copilot-jetbrains"
      ]
    }
  }
}
```

For organization-managed Copilot, the MCP servers policy must allow
the connector. The setup uses GitHub's documented JetBrains stdio
format. A native JetBrains Copilot message round trip and Worker
delegation to the plugin remain unverified.

[GitHub Copilot MCP configuration for JetBrains](https://docs.github.com/en/copilot/how-tos/copilot-in-your-ide/customize-copilot/extend-copilot-with-tools-and-context/extend-copilot-chat-with-mcp?tool=jetbrains)

### OpenPencil desktop

Create a Bridge principal named `openpencil`, grant it access to the
intended project, and assign it a dedicated HTTP bearer token. Add an
enabled external connection in OpenPencil's MCP settings using the
[Bridge Streamable HTTP URL](../README.md#connect-over-http). Choose
Bearer authentication and enter the token in the credential field.
Open a new coding-agent session with an ACP runtime that supports HTTP
MCP.

OpenPencil passes enabled external HTTP servers alongside the built-in
canvas server when creating an ACP session. The signed macOS ARM64
build `0.18.0-nightly.20261129` launched and accepted a loopback URL in
an isolated profile. The app saved the connection record as disabled,
then failed to save the bearer credential, including when ACP was off.
Native Bridge message calls and Worker delegation remain unverified.

[OpenPencil MCP connection implementation](https://github.com/open-pencil/open-pencil/blob/f6c40660332c1af5dc156a991337bf780a1bc540/src/app/integrations/mcp/runtime.ts)

### JetBrains Air and Air in JetBrains IDEs

Configure a custom ACP agent that starts the absolute OpenCode
executable with `["acp"]`. Merge the following entry into
`agent_servers` in the Air desktop app's `acp.json` (in its platform
configuration directory), or in `~/.jetbrains/acp.json` for the IDE plugin:

```json
{
  "agent_servers": {
    "OpenCode with Bridge": {
      "command": "/absolute/path/to/opencode",
      "args": ["acp"],
      "env": {
        "OPENCODE_CONFIG": "/absolute/path/to/air-opencode.json"
      }
    }
  }
}
```

Set the OpenCode profile's `mcp.bridge` entry to
`{"type":"local","command":["/absolute/path/to/node","/absolute/path/to/bridge-cli.js","mcp","/absolute/path/to/bridge.json","jetbrains-air"]}`.
Grant that principal access to the intended Bridge project. For a
separate IDE identity, use a second OpenCode profile with
`jetbrains-air-ide` and grant it separately. Select the custom agent
when starting a new Air session.

Bridge's OpenCode acceptance proves the underlying OpenCode MCP and ACP
paths. Air desktop and IDE-plugin launches, model-driven messages in
those sessions, and Worker delegation into Air remain unverified.

[Magpie JetBrains Air configuration](https://usemagpie.ai/docs/jetbrains-air) ·
[OpenCode MCP configuration](https://opencode.ai/docs/mcp-servers/)

### Empryo

Set the Worker target preset to `empryo`, set its command to the
absolute Empryo executable, and set its working directory to the
intended project. Configure the model for the Worker account. This
preset sends the prompt over stdin to `empryo --headless --quiet`
and returns the answer from stdout.

Give the `empryo` principal a Bridge project grant. To configure
Empryo for stdio MCP, merge a server into its `mcpServers` array:

```json
{
  "mcpServers": [{
    "name": "bridge",
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-cli.js", "mcp", "/absolute/path/to/bridge.json", "empryo"]
  }]
}
```

The official Linux Empryo CLI `3.15.0-beta` completed a Worker turn
with a loopback model and persisted the answer in SQLite. With
`agentFeatures.toolLoading` set to `all` in the test profile, the model
read the peer inbox, used the returned message ID to reply in the
original conversation, and sent a separate message. The receipts
matched the persisted message IDs. Hosted model execution remains
unverified.

[Empryo headless CLI](https://empryo.com/docs/surfaces/headless) ·
[Empryo MCP configuration](https://empryo.com/docs/tools/mcp)

### OpenMausBot

Enable Bot API for the target bot and store the bot-scoped key in
`OPENMAUSBOT_API_KEY`. Point `OPENMAUSBOT_API_URL` at the HTTPS origin
that exposes the bot's webhook API, or at an IPv4 loopback HTTP origin.
Configure the Worker target as follows:

```json
{
  "command": "/absolute/path/to/node",
  "args": ["/absolute/path/to/bridge-anything/dist/adapters/openmausbot-worker.js"],
  "promptMode": "stdin",
  "cwd": "/absolute/path/to/worker-project",
  "timeoutMs": 95000,
  "inheritEnv": ["OPENMAUSBOT_API_URL", "OPENMAUSBOT_API_KEY", "OPENMAUSBOT_BOT_ID"]
}
```

Each task makes one submission and polls the returned thread if the bot
is still working. If the Bot API reports an approval request, the
Worker reports that the operator must respond in the app.

For bot-initiated messaging, configure a Bridge MCP server in a regular
OpenMausBot conversation and give its Bridge principal access to the
project. Bot API threads run in a restricted mode with MCP tools
unavailable. A Linux acceptance test started the official OpenMausBot
v0.1.187 server with its simulated Claude engine, created a bot-scoped
API key, delegated through Bridge, and verified the reply after
reopening SQLite. The same server registered and started Bridge as a
stdio connector and discovered `send_message`, `inbox_list`, and
`reply` through the native MCP host. A regular conversation then used
the simulated engine to dispatch `send_message` to Bridge over stdio.
The recipient inbox contained exactly one message from the OpenMausBot
principal. Hosted model execution remains unverified.

[OpenMausBot Bot API](https://github.com/milind-soni/OpenMausBot/blob/HEAD/docs/bot-api.md) ·
[OpenMausBot custom MCP servers](https://github.com/milind-soni/OpenMausBot/blob/HEAD/docs/custom-mcp-servers.md)

### LiveAgent and K-brain

LiveAgent uses K-brain as its agent engine. Grant the Bridge principal
`liveagent` access to the project. In the intended K-brain profile, use
the native MCP commands to register the stdio connector:

```sh
kn mcp add bridge -- /absolute/path/to/node /absolute/path/to/bridge-cli.js mcp /absolute/path/to/bridge.json liveagent
kn mcp test bridge
```

Set `LIVEAGENT_HOME` to the intended profile when using a non-default data
directory. K-brain v0.107.50 discovered 11 Bridge tools. Its headless
`run` completed a task against a loopback model. For headless delegation,
configure the Worker with the K-brain executable, `promptMode: "argument"`,
and `args: ["run", "--quiet", "--no-session", "--"]`.

For model-driven MCP calls, the native test used an ACP session with a
stdio server supplied in `acpMcpServers`. K-brain connects that server
asynchronously after session creation. The acceptance waits before
prompting, then checks that the model receives the same message ID that
Bridge persisted in the peer inbox. LiveAgent desktop and hosted model
execution remain unverified.

[K-brain CLI and MCP documentation](https://github.com/Stack-Cairn/K-brain/blob/v0.107.50/README.md) ·
[Native acceptance](https://github.com/LofiSu/bridge-anything/actions/runs/46276226168)


### DevEco Code

Grant the Bridge principal `deveco` access to the project. Add a local MCP
server named `bridge` in `deveco.jsonc` with the command array
`["/absolute/path/to/node", "/absolute/path/to/bridge-cli.js", "mcp", "/absolute/path/to/bridge.json", "deveco"]`.

Huawei DevEco Code `0.3.0-stable` on macOS reported Bridge connected in
`deveco mcp list`. An unauthenticated ACP probe created a session and
returned `refusal` without sending a request to the configured loopback
model. Native tool dispatch and Worker delegation remain unverified.
Huawei's startup guide describes signing in with a Huawei account.
The ACP probe remains available via workflow dispatch.

[Huawei MCP configuration](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-deveco-code-common-configure/) ·
[Huawei installation and sign-in](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-deveco-code-install/) ·
[Native registration and ACP probe](https://github.com/LofiSu/bridge-anything/actions/runs/46276932743)


### Paimon

Set the Worker target's `preset` to `paimon`, `command` to the absolute
Paimon executable, and `cwd` to the intended project. Use
`PAIMON_CONFIG_HOME` in `inheritEnv` when selecting an alternate profile.
The preset uses Paimon's read mode and disables web search and code mode.

Linux CI installed the official Paimon 0.3.1 release and completed a
delegated turn against a loopback Chat Completions model. Bridge reopened
SQLite and recovered the completed task and its answer.

The [Python connector](integrations/paimon_bridge.py) exposes
`bridge_send_message` through Paimon's custom tool API. Run it with
Paimon 0.3.1 installed in the same Python environment and configure its
model using the normal Paimon profile:

```sh
printf '%s\n' 'Send a message to peer' | python /absolute/path/to/paimon_bridge.py \
  /absolute/path/to/node /absolute/path/to/bridge-cli.js /absolute/path/to/bridge.json paimon project-id
```

The launcher fixes the Bridge identity and project for the turn. Linux
CI confirmed the model received the ID of the single persisted peer
message. Hosted model execution remains unverified.

[Paimon CLI and Python API](https://github.com/aisk/paimon) ·
[Native Worker and connector acceptance](https://github.com/LofiSu/bridge-anything/actions/runs/46278254107)


### PenguinHarness

Point the Worker at the official Penguin CLI and set the intended
`PENGUIN_HOME` in its inherited environment. Configure the model in
the intended Penguin project. Use a dedicated Bridge identity and
explicit project grants.

```json
{
  "command": "/absolute/path/to/node",
  "args": ["/absolute/path/to/bridge-anything/dist/adapters/penguin-worker.js", "/absolute/path/to/penguin"],
  "promptMode": "argument",
  "cwd": "/absolute/path/to/workspace",
  "inheritEnv": ["PATH", "PENGUIN_HOME"],
  "timeoutMs": 60000
}
```

Linux CI ran the official 0.2.18 server and CLI with an isolated project
and a loopback Responses model. Bridge received the reply and recovered
it after reopening SQLite. The adapter saves a successful result only
after a completed CLI receipt. After a soft timeout, the original task
may still be running in Penguin.

The official Penguin 0.2.20 CLI and server discovered Bridge's
`send_message`, `inbox_list`, and `reply` over stdio. A native session
using the Chat Completions fixture sent one message, and the model
received the matching persisted ID. The 0.2.18 probe showed an empty
MCP argument object despite recording the provided fields in model
history. Hosted model execution and desktop UI delivery remain unverified.

[Native 0.2.20 dispatch acceptance](https://github.com/LofiSu/bridge-anything/actions/runs/46282751926) ·
[0.2.18 argument forwarding trace](https://github.com/LofiSu/bridge-anything/actions/runs/46282626400)

[Penguin CLI documentation](https://penguin.ooo/docs/quickstart-cli/) ·
[Native Worker acceptance](https://github.com/LofiSu/bridge-anything/actions/runs/46278834911)


### Ante

Use the `ante` Worker preset, point `command` at the official Ante binary,
and set `cwd` to the intended project. The preset runs headlessly in
strict permission mode with session saving disabled. Inherit
`ANTE_HOME` if using a dedicated profile.

Grant the Bridge principal `ante` access to the project. In Ante's
`mcp.json`, add this connector:

```json
{
  "mcpServers": {
    "bridge": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/bridge-cli.js", "mcp", "/absolute/path/to/bridge.json", "ante"],
      "enabled_tools": ["send_message"]
    }
  }
}
```

Linux CI ran the official Ante v0.4.0 binary with a loopback Chat
Completions model. Ante completed the Bridge delegation, called the
stdio connector, and returned the stored message ID to the model.
After reopening SQLite, Bridge recovered the task reply and exactly
one message for the peer. Hosted model and TUI execution remain
unverified.

[Ante native acceptance](https://github.com/LofiSu/bridge-anything/actions/runs/46283653108) ·
[Ante MCP configuration](https://docs.antigma.ai/extend/mcp/)


### Kun

Enable `capabilities.mcp` in Kun and add a stdio server named `bridge`.
Set its command to the absolute Node executable and use arguments
`["/absolute/path/to/bridge-cli.js", "mcp", "/absolute/path/to/bridge.json", "kun"]`.
Grant the Bridge principal `kun` access to the intended project.

The Kun v0.4.7 source build discovered the Bridge send and inbox tools.
Kun returned `approval_denied` when the unattended CLI tried to call
the inbox tool. Use Kun's interactive approval flow for required
decisions. Approved native MCP delivery remains unverified.

For Worker delegation, use `kun run --prompt-file -` with
`promptMode: "stdin"`, the intended Kun data directory and workspace,
and an active model connection in that data directory. A macOS source
build completed the delegated task with a loopback Chat Completions
provider. Bridge reopened SQLite and recovered the completed reply.
Desktop UI and hosted model execution remain unverified.

[Kun CLI and MCP documentation](https://github.com/KunAgent/Kun/blob/v0.4.7/kun/README.md)

### Avibe

Avibe's native MCP Hub can discover Bridge tools and exchange a message and reply
between two granted identities over stdio. The acceptance test uses the real
Avibe CLI handlers and owner runtime. Its upstream test fixture supplies the
in-process service connection. A running Avibe service, model-driven tool calls,
and Worker delegation still need separate acceptance.

After starting the Avibe service, register the server with
`vibe mcp-add bridge -- /absolute/path/to/node /absolute/path/to/bridge-cli.js mcp /absolute/path/to/bridge.json avibe`.
Inspect the tools with `vibe mcp bridge --list --format json`. Grant the
`avibe` identity access to the intended Bridge project first.

[Avibe MCP CLI source](https://github.com/avibe-bot/avibe/blob/bbd439c6ba10a605fc95ebc0296061e6743bb63f/vibe/mcp_cli.py)

### MothX

MothX v1.3.108 runs as a Bridge Worker with `command` set to the MothX
executable, `args: ["acp", "--mode", "agent"]`, and `promptMode: "acp"`.
Add the Bridge stdio command to `acpMcpServers` and grant its identity access to
the intended project. If using a custom settings directory, include
`MOTHX_DIR` in `inheritEnv`.

The native acceptance test delegates two turns to the official binary. A
loopback model requests MCP send and reply from different Bridge identities.
The test verifies the tool receipts and conversation ID in the durable
mailboxes. Live provider execution remains unverified.

[MothX ACP documentation](https://github.com/oschina/mothx/blob/v1.3.108/docs/en/acp.md)

### Mister Morph

Set the Bridge Worker command to the `morph` executable with
`args: ["run", "--config", "/absolute/path/to/morph.yaml", "--"]` and
`promptMode: "argument"`. Add a Bridge stdio server to Morph's `mcp.servers`
using the Bridge CLI arguments `mcp /absolute/path/to/bridge.json morph`.
Grant the `morph` identity access to the intended project.

The v0.3.151 acceptance test delegates two turns to the official binary
with a loopback model. Morph calls the send and reply tools through its
native MCP host. The test checks both tool receipts and the durable
conversation ID. The Worker preserves Morph's structured JSON output.
Live provider execution remains unverified.

[Mister Morph MCP documentation](https://github.com/quailyquaily/mistermorph/blob/v0.3.151/web/vitepress/docs/guide/mcp.md)

### Claude Science

In Claude Science, open **Settings → Connectors → Add connector → Local
command**. Name it `bridge`, use the absolute Node executable as the
command, and enter these arguments in order:

```json
["/absolute/path/to/bridge-cli.js", "mcp", "/absolute/path/to/bridge.json", "claude-science"]
```

The connector must be able to read the Bridge installation and configuration
and write to the directory containing the Bridge SQLite database under
Claude Science's normal connector permissions. Grant `claude-science` access
to a scratch project. For acceptance, approve the connector normally and
ask it to read the inbox and exchange a plain-text message with a second
Bridge identity.

Anthropic documents custom MCP support. The local-command setup is based on
a published integration using the Claude Science connector UI. Bridge tool
discovery and message delivery in Claude Science, and Bridge Worker
delegation to Claude Science, remain unverified.

[Anthropic's Claude Science integration overview](https://claude.com/resources/guides/claude-science-product-guide/frequently-asked-questions-for-cios-and-it-leaders) ·
[Local-command connector example](https://hulacon.github.io/mmmdata/doc/claude-and-mcp.html)

### NewMax desktop

In NewMax, open **Extensions → MCP**, add a server named `bridge`, and
choose stdio. Use the absolute path to Node as the command and enter four
arguments in order:

```json
["/absolute/path/to/bridge-cli.js", "mcp", "/absolute/path/to/bridge.json", "newmax"]
```

Grant the `newmax` identity access to the Bridge project before enabling the
server. NewMax checks initialization and tool discovery when it enables a
server. In a conversation, mention the `bridge` server to load its tools.
For a smoke test, call `inbox_list` in a granted project, send a message to
a second Bridge identity, and reply from that identity.

This is the documented desktop registration path. Native NewMax discovery,
message delivery, and Worker delegation remain unverified.

[NewMax MCP administration](https://newmax.cc/docs/features/settings#mcp-管理) ·
[NewMax MCP transport fields](https://www.newmax.cc/docs/features/skills-mcp)

### Zoo Code

Register Bridge under `mcpServers` in Zoo Code's `.roo/mcp.json` or its
global `mcp_settings.json`. Set `type` to `stdio`, `command` to the absolute
Node executable, and `args` to
`["/absolute/path/to/bridge-cli.js", "mcp", "/absolute/path/to/bridge.json", "zoo-code"]`.
Grant the `zoo-code` identity access to the intended project.

Linux CI exercised the native Zoo Code MCP Hub at commit `dd30249` with
automatic tool discovery, real stdio subprocesses, and two identities
exchanging a message and reply in the same durable conversation. The fixture
stubs the VS Code shell. A model-driven editor session and headless Worker
delegation remain unverified.

[Zoo Code MCP configuration](https://docs.zoocode.dev/features/mcp/using-mcp-in-roo) ·
[Native MCP Hub source](https://github.com/Zoo-Code-Org/Zoo-Code/blob/dd30249147159dad2d410845527a14a8e55d1463/src/services/mcp/McpHub.ts)

### Pencil (pen.dev)

In the pen.dev desktop app, open **Settings → MCP → Add MCP servers to pen.dev**
and add the following entry to the existing `mcpServers` object. Grant the
`pencil` Bridge identity access to the intended project.

```json
{
  "bridge": {
    "command": "/absolute/path/to/node",
    "args": ["/absolute/path/to/bridge-cli.js", "mcp", "/absolute/path/to/bridge.json", "pencil"]
  }
}
```

For headless design tasks, the official `@pen.dev/cli` accepts a prompt and
writes a `.pen` artifact. Configure a Worker target with the absolute path to
`pen`, `args: ["--out", "/absolute/path/to/output.pen", "--prompt"]`, and
`promptMode: "argument"`. Use a dedicated output path for each concurrently
running Worker target. Authenticate with `pen login` or add `PEN_CLI_KEY` to
the target's `inheritEnv` and supply it in the Worker environment.

The native CLI v0.3.19 test verifies that an unauthenticated Worker run fails
without writing a design. Authenticated task completion and desktop MCP
message delivery remain unverified.

[pen.dev desktop MCP configuration](https://docs.pencil.dev/getting-started/ai-integration) ·
[pen.dev CLI reference](https://docs.pencil.dev/for-developers/pen-cli)

### Aside

The Magpie entry refers to the Aside browser and work assistant from
`aside.com`. In the selected Aside account, open
**Settings → Plugins & MCPs → MCPs** and register Bridge as a local stdio
server. Use the absolute Node executable as the command and
`["/absolute/path/to/bridge-cli.js", "mcp", "/absolute/path/to/bridge.json", "aside"]`
as its arguments. Grant the `aside` identity access to the intended project.
Refresh the server's tools and start a new Aside session before trying
`inbox_list` and a message to a second Bridge identity.

Aside's CLI also accepts natural-language prompts and has its own sign-in
and permission controls. Its `aside mcp` command exposes Aside's tools
to external clients. The desktop registration above makes Bridge's tools
available inside Aside.

The official macOS CLI v1.26.1126.1735 accepted
`exec --host local --permission guard -- <prompt>` and reached its local
daemon check. The Aside desktop app was unavailable on the test host.
Model execution and MCP message delivery remain unverified. The CLI
documents that a wait timeout leaves the underlying Aside session running,
so Worker cancellation would need to stop and verify that native session.

[Aside developer documentation](https://aside.com/developers) ·
[Aside MCP attachment evidence](https://github.com/lidge-jun/aside-codemode/blob/main/evidence/aside-mcp-attach-260918.md) ·
[Magpie's Aside account mapping](https://usemagpie.ai/docs/aside)
