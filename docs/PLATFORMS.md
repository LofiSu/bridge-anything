# Platform support

| Target | One-shot invocation | Verification on 2026-11-28 | Native messaging |
|---|---|---|---|
| Claude Code | `claude-code` preset | CLI 2.1.332 verified through the Worker, including persisted task result. | Native stdio MCP inbox lookup and correlated reply verified against a synthetic Bridge message |
| Codex CLI | `codex` preset | CLI 0.169.0-alpha.11.1 verified through the Worker, including persisted task result. | Native stdio MCP inbox lookup and correlated reply verified in the same Claude Code to Codex conversation |
| Hermes Agent | `hermes` preset | Hermes 0.18.2 completed a Worker task using a local streaming model fixture. | Native CLI executed a model-requested MCP send, delivered it to the peer inbox, and returned the tool result to the model |
| Pi | `pi` preset | Pi CLI 1.7.0 completed a Worker task using a local streaming model fixture. | Native CLI handshake and 11 tools discovered. Pi CLI executed a model-requested MCP send and returned the tool result to the model. The Pi MCP client library also verified a durable correlated reply |
| Grok Build | `grok-build` preset | Grok Build 1.0.92 completed Worker tasks through both the preset and ACP with a local streaming model fixture. | Native CLI executed a model-requested MCP send and returned the tool result to the model |
| Grok API (xAI) | `src/adapters/xai-api-worker.ts` | Offline Chat Completions fixture verifies the literal prompt, Bearer authentication, persisted result, and HTTP error handling. Live xAI call pending an API key. | None (API is request/response; use Grok Build or Grok Bot for MCP) |
| Grok Bot | Authenticated routine webhook | Public interfaces documented. Live account verification pending. | Custom MCP connector by command or URL |

Smoke attempts used a temporary working directory and requested a short fixed
response. The offline preset test validates argument construction. The SDK
integration fixtures independently verify the Bridge messaging and delegation
protocol.

## Configure a preset

In the Bridge config, use the target's actual absolute executable path.
For example:

```json
{
  "commands": {
    "codex": {
      "preset": "codex",
      "command": "/absolute/path/to/codex",
      "cwd": "./workspace",
      "inheritEnv": ["HOME", "PATH"],
      "timeoutMs": 120000
    }
  }
}
```

For Grok Build use the `grok-build` preset. If using API key authentication, allowlist `XAI_API_KEY` in the worker environment for that target.

The target identity must have a project grant. The operator supplies the
target's authentication and chooses its workspace. Presets are one-shot
invocations. Channel delivery to existing sessions requires an MCP client
connection and polling or a platform-specific delivery integration.

- [Claude Code headless mode](https://code.claude.com/docs/en/headless)
- [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive)
- [Hermes Agent](https://github.com/NousResearch/hermes-agent)
- [Pi CLI reference](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md)
- [Grok Build headless mode](https://docs.x.ai/build/cli/headless-scripting)

## Native Claude Code and Codex interoperability check

With Node.js and both authenticated clients installed, run:

```sh
node scripts/verify-native-mcp.mjs
```

The script launches the clients from a temporary directory with a temporary
Bridge configuration and SQLite database. It seeds a synthetic message and
checks the persisted sender, conversation, and reply body for each client.
If Claude Code cannot reply, Codex receives an independent fixture so its
result can still be diagnosed. The script exits successfully when the native
two-way exchange completes. It prints outcome categories without printing
the clients' raw output. The test explicitly allows only the temporary server's
`inbox_list` and `reply` tools in Codex. It uses the client's read-only
workspace sandbox and ephemeral mode. Use `BRIDGE_CLAUDE_BIN` or `BRIDGE_CODEX_BIN` to
specify the installed executable.


### Hermes MCP

Use the Hermes native stdio connector with a Bridge configuration that grants
the `hermes` identity access to your project:

```sh
hermes mcp add bridge --command /absolute/path/to/node --args /absolute/path/to/bridge-anything/src/cli.ts mcp /absolute/path/to/bridge.json hermes
hermes mcp test bridge
```

Verified on Hermes Agent 0.18.2 using an isolated Hermes home and Bridge
database. The native connector discovered 11 tools. A direct call through
Hermes's tool registry dispatched Bridge's `send_message`, and the message
appeared in the peer inbox with Hermes recorded as the sender. The Worker
preset loads the provider configuration while skipping project rules. Set
`HERMES_HOME` to a dedicated configured profile and allowlist it for the
Worker when isolating Hermes from your everyday configuration.

```sh
node scripts/verify-native-agent.mjs hermes /absolute/path/to/hermes
node scripts/verify-native-agent.mjs hermes-mcp /absolute/path/to/hermes
```


### Pi MCP

Grant a Bridge identity named `pi` access to the intended project and
register the stdio server:

```sh
pi mcp add bridge --exposure direct -- /absolute/path/to/node /absolute/path/to/bridge-anything/src/cli.ts mcp /absolute/path/to/bridge.json pi
pi mcp list --json
```

Pi 1.7.0 discovered all 11 tools in an isolated configuration. Using the Pi
MCP client library distributed alongside that CLI, the verification read a
seeded inbox message, called `reply`, and checked the persisted conversation
ID and Pi sender. Separately, Pi completed a model-driven Worker task over
a local OpenAI-compatible streaming fixture, and Bridge persisted the expected
result. Reproduce with:

```sh
node scripts/verify-native-agent.mjs pi /absolute/path/to/pi
```

The CLI also forwarded a model-requested `send_message` to Bridge over
stdio. The fixture checked that the peer inbox contained exactly one message
from Pi and that Pi returned the MCP tool result to the model.

```sh
node scripts/verify-native-agent.mjs pi-mcp /absolute/path/to/pi
```

[Native Pi Linux acceptance](https://github.com/LofiSu/bridge-anything/actions/runs/46294509128) ·
[Pi MCP CLI reference](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md#mcp-commands)


### Grok Build MCP

Grant a Bridge identity named `grok` access to the intended project. From a
trusted test project directory, register and diagnose the project MCP server:

```sh
grok mcp add --scope project bridge -- /absolute/path/to/node /absolute/path/to/bridge-anything/src/cli.ts mcp /absolute/path/to/bridge.json grok
grok mcp doctor bridge --json
```

Grok Build 1.0.92 reported the Bridge server healthy after the stdio
handshake and discovered 11 tools. The non-interactive preset reached the
authentication check. The native CLI also completed model-driven Worker
tasks through both its headless preset and ACP. The fixture uses the official
custom model settings and a local Chat Completions endpoint. The MCP test
uses Grok's tool discovery and dispatch, with an explicit allow rule for
`MCPTool(bridge__send_message)` in the isolated invocation. It verifies the
peer inbox and the tool result returned to the model. Live xAI inference and
Grok Bot remain unverified.

```sh
node scripts/verify-native-agent.mjs grok /absolute/path/to/grok
node scripts/verify-native-agent.mjs grok-acp /absolute/path/to/grok
node scripts/verify-native-agent.mjs grok-mcp /absolute/path/to/grok
```

[Custom model configuration](https://docs.x.ai/build/settings)

[Grok Build CLI reference](https://docs.x.ai/build/cli/reference)


### Grok API (xAI)

The xAI API Worker sends each delegated task as a single non-streaming
Chat Completions request and stores the assistant text. It offers the model
no tools. Configure it as a stdin command target:

```json
{
  "commands": {
    "grok": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/node_modules/bridge-anything/dist/adapters/xai-api-worker.js"],
      "cwd": "./workspace",
      "inheritEnv": ["XAI_API_KEY", "XAI_MODEL"],
      "timeoutMs": 120000
    }
  }
}
```

`XAI_MODEL` selects the model. `XAI_BASE_URL` optionally overrides
`https://api.x.ai/v1`. It must use HTTPS, or loopback HTTP for local fixtures.
Use a key scoped to the intended team and limit its spend. Run the live check with:

```sh
XAI_API_KEY=... node --experimental-transform-types scripts/verify-xai-api.mjs <model>
```

- [xAI API overview](https://docs.x.ai/overview)

### Grok Bot

For a command-based connector, install Bridge Anything on the Bot's computer
and register its CLI command with arguments `mcp /absolute/path/to/bridge.json grok-bot`.
Grant the `grok-bot` principal access to the test project. Check that the Bot
and its peer are using the same Bridge service and database. For a shared
Bridge deployment, register its HTTPS `/mcp` endpoint as a custom URL
connector and use authentication supported by the connector and the
deployment.

For external initiation, configure a routine webhook for the test Bot. Its
authenticated POST accepts an optional JSON body and starts a run. The
routine can read its Bridge inbox, process one message, and call `reply` on
that message ID. Use the correlated reply in the peer inbox as completion
evidence. An HTTP 200 from Grok Bot confirms the trigger was accepted.
For a dedicated test project and database, set
`BRIDGE_GROK_ROUTINE_URL` and `BRIDGE_GROK_ROUTINE_KEY` in the environment.
Configure the routine to locate the supplied `messageId` in the supplied
`project`, then reply to that exact message with the requested marker. Run
the check on the host with access to the same Bridge database.

```sh
node scripts/verify-grok-bot.mjs /absolute/path/to/bridge.sqlite demo test-peer grok-bot
```

The check sends a synthetic message and waits up to two minutes for the
correlated reply. Automatic dispatch from the Bridge Worker and live
connector verification remain pending.

- [Grok Bot custom connectors](https://docs.x.ai/grok-bot/computer-and-apps)
- [Grok Bot routine triggers](https://docs.x.ai/grok-bot/skills-routines-and-automations)

### Claude Code and Codex Worker execution

With both clients installed and authenticated, run:

```sh
node scripts/verify-native-worker.mjs /absolute/path/to/claude /absolute/path/to/codex
```

The script enqueues two synthetic prompts in a temporary project and launches
the standard Worker CLI with each built-in preset. It verifies that each job
finishes successfully and that the exact response is persisted. It uses the
clients' existing sign-ins and does not print raw responses.

### Telegram Bot API round trip

Use a dedicated test Bot with no webhook or other poller, a designated test
chat, and an authorized user in that chat. Set `BRIDGE_TELEGRAM_TEST_TOKEN`
in the environment and run:

```sh
node scripts/verify-telegram.mjs <chat-id> <user-id>
```

Send the printed marker from the designated user within two minutes. The
check uses a temporary SQLite database and validates the original and reply
message IDs from the Bot API. It consumes updates on the test Bot.

## Live verification requirements

| Scenario | Required setup | Passing evidence |
|---|---|---|
| Telegram round trip | Authorized test bot, designated test chat, allowed test user, and bot token in the configured environment variable | A fresh Telegram message reaches the Agent inbox once, then the test reply appears under the originating Telegram message |
| Grok API task | `XAI_API_KEY` for a test team and a model ID | `scripts/verify-xai-api.mjs` reports the marker persisted in the Bridge task row |
| Grok Build task | Authenticated Grok Build installation or `XAI_API_KEY` available to its Worker target | A queued synthetic task completes and its exact marker is persisted in the Bridge task row |
| Grok Bot round trip | Test Bot, configured Bridge connector, and a routine webhook | The webhook starts the routine and a reply from the Bot appears under the original Bridge conversation |
| Remote OAuth client | Public HTTPS proxy, a test authorization server that supports introspection, and an OAuth-capable MCP client | The client discovers the resource, obtains an audience-bound token, and calls a tool under its mapped Bridge identity |

The local WorkBuddy-backed routes used for Pi and Hermes returned quota
errors during live testing on 2026-11-28. The native transport and direct
MCP tool checks above remain reproducible without model credentials.

## Released CLI interoperability with deepseek-super-agent

The published Bridge Anything v0.13.0 tarball passed the downstream MCP
contract check using Node.js 22.23.4. The test uses deepseek-super-agent's
MCP client and configuration parser to start the installed Bridge CLI as
two separate stdio subprocesses. It verifies tool discovery, identity
routing, message and reply correlation, acknowledgement, project memory
across identities, task cancellation, and a persisted Worker result.
The Worker uses a local echo process, so this check needs no model account.

Run from the Bridge Anything checkout after installing the release tarball
and the dependencies of your deepseek-super-agent checkout:

```sh
node --experimental-transform-types scripts/verify-deepseek-mcp.mjs \
  /absolute/path/to/deepseek-super-agent \
  /absolute/path/to/node_modules/bridge-anything/dist/cli.js
```

[Bridge Anything v0.13.0](https://github.com/LofiSu/bridge-anything/releases/tag/v0.13.0)

### Read the result of an existing Grok App session

When you have the Grok App session ID from the original Bridge turn, use
the same local Session API credential file and query the existing session:

```sh
node dist/adapters/grok-app-worker.js --read-session <session-id>
```

This command polls the local Session API and prints its final assistant
preview. To enable automatic recovery, add the following field to the same
Grok App Worker target that uses Node and the adapter script:

```json
"recoveryArgs": ["/absolute/path/to/dist/adapters/grok-app-worker.js", "--read-session"]
```

Bridge records the session ID when Grok App returns it. After a Worker
restart, the same target configuration queries that session and saves its
result. If the handle is missing, the target configuration changed, or
the result cannot be confirmed, the task becomes interrupted. A focused
crash test covers this flow against a local Session API fixture. Recovery
against a running Grok App desktop session remains unverified.

[Grok App Session API](https://github.com/RongleCat/grok-app/blob/main/docs/llm-wiki/session-api.md)
