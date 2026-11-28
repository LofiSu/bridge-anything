# Platform support

| Target | One-shot invocation | Verification on 2026-11-28 | Native messaging |
|---|---|---|---|
| Claude Code | `claude-code` preset | CLI 2.1.332 present. Smoke attempt timed out after 10 seconds. | MCP handshake and exchange pending |
| Codex CLI | `codex` preset | CLI 0.169.0-alpha.11.1 present. Smoke attempt exited 1 and reported an operation was not permitted. | MCP handshake and exchange pending |
| Hermes Agent | `hermes` preset | CLI 0.18.2 present. Smoke attempt exited 1 without the expected response. | MCP handshake and exchange pending |
| Pi | `pi` preset | Invocation based on upstream docs. CLI unavailable in the test environment. | MCP handshake and exchange pending |
| Grok Build | `grok-build` preset | Invocation based on upstream headless docs. CLI unavailable in the test environment. | MCP handshake and exchange pending |
| Grok Bot | Official Bot interface is a candidate | Platform integration pending. | Pending |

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
