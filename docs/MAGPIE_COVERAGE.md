# Magpie agent coverage

The [inventory](inventory/magpie-agents.json) tracks all 95 statically
registered built-in constructors from Magpie commit
[`be235c2`](https://github.com/yetone/magpie/blob/be235c22bd34265e1229dd011095ee06dea65949/internal/agent/agents.go).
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
  prompt. Authenticated Worker execution remains pending.
- DeepSeek Harness 0.2.2-rc.5 ships a CLI that documents stdin in the
  headless profile. The `deepseek-harness` preset uses that entry point.
  Live task execution and MCP registration remain pending.
- WorkBuddy and WorkBuddy AI are separate Magpie entries. Their model
  integration is documented. Bridge task and message paths need their own
  interface verification.
- Keyorder is an explicitly requested entry. Its exact product and official
  interface have yet to be identified from the name.

[Magpie Library documentation](https://usemagpie.ai/docs/library) ·
[OpenCode MCP documentation](https://opencode.ai/docs/mcp-servers/) ·
[DeepSeek Harness CLI reference](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/reference/README.md) ·
[Magpie WorkBuddy guide](https://usemagpie.ai/docs/workbuddy)
