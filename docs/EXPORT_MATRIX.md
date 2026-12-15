# Native Export Matrix

Generated from the registry inventory and the per-registration coverage table. Run `pnpm export:matrix` after changing either source.

| Metric | Count |
|---|---:|
| Registered agents | 96 |
| Native readers implemented | 22 |
| Native readers pending investigation | 74 |
| Native-local verified | 4 |
| Native installation verification pending | 92 |

| Registered agent | Reader | Reader evidence | Native verification | Bridge verification |
|---|---|---|---|---|
| `claude` | implemented | native-local-capture | native-local | native-mcp-and-worker |
| `claudeDesktop` | none | none | pending | magpie-config-sdk-round-trip |
| `claudeScience` | none | none | pending | documented-local-mcp-native-pending |
| `codex` | implemented | native-local-capture | native-local | native-mcp-and-worker |
| `gemini` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker |
| `agy` | none | none | pending | native-mcp-registration-and-acp-init |
| `dim` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `antigravity` | none | none | pending | magpie-config-sdk-round-trip |
| `opencode` | implemented | native-local-capture | native-local | native-mcp-dispatch-and-fixture-worker-via-cli-and-acp |
| `openChamber` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `mimocode` | none | none | pending | native-mcp-dispatch-and-fixture-worker-via-cli-and-acp |
| `deveco` | none | none | pending | native-mcp-registration-acp-refusal |
| `pi` | implemented | native-local-capture | native-local | native-mcp-dispatch-and-fixture-worker |
| `stepcode` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `mothx` | none | none | pending | native-acp-worker-and-mcp-round-trip |
| `penguin` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `aside` | none | none | pending | native-cli-daemon-boundary-and-documented-mcp-config |
| `omo` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `primeAgent` | none | none | pending | native-mcp-registration-and-fixture-worker |
| `mu` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `goose` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker |
| `cursor` | implemented | pinned-fixture-or-schema | pending | native-mcp-discovery |
| `cursorLocal` | none | none | pending | upstream-mcp-configuration |
| `zed` | none | none | pending | magpie-config-sdk-round-trip |
| `vscode` | none | none | pending | native-editor-mcp-registration-and-routing-fixture |
| `vscodeInsidersAgent` | none | none | pending | native-editor-mcp-registration-and-routing-fixture |
| `vscodium` | none | none | pending | native-editor-mcp-registration-and-routing-fixture |
| `zooCode` | none | none | pending | native-mcp-hub-round-trip |
| `copilotJetBrains` | none | none | pending | upstream-mcp-configuration |
| `air` | none | none | pending | upstream-acp-configuration |
| `airIDE` | none | none | pending | upstream-acp-configuration |
| `copilot` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker |
| `crush` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker |
| `dsh` | none | none | pending | native-mcp-dispatch-and-fixture-worker-via-cli-and-acp |
| `dsbot` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `reasonix` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `commandCode` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `fx` | none | none | pending | native-mcp-dispatch-and-fixture-worker-via-cli-and-acp |
| `omp` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker |
| `devin` | none | none | pending | native-mcp-registration-and-cli-login-boundary |
| `hermes` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker-via-cli-and-acp |
| `morph` | none | none | pending | native-mcp-round-trip-and-fixture-worker |
| `kimi` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker |
| `qwen` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker |
| `muse` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `empryo` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `nanobot` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `miniq` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `paimon` | none | none | pending | native-python-tool-dispatch-and-fixture-worker |
| `ante` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `astrbot` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `qwenpaw` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `openClaw` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `jcode` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `vibe` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker |
| `bub` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `miniMax` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `droid` | none | none | pending | native-mcp-discovery-and-acp-init |
| `cline` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker |
| `qoder` | implemented | pinned-fixture-or-schema | pending | native-mcp-handshake-and-acp-init |
| `qoderCN` | implemented | pinned-fixture-or-schema | pending | native-mcp-handshake-and-acp-init |
| `grok` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker |
| `kigi` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `grokApp` | implemented | pinned-fixture-or-schema | pending | magpie-config-and-shared-runtime-fixture |
| `zcode` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `workbuddy` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch |
| `workbuddyAI` | implemented | pinned-fixture-or-schema | pending | upstream-mcp-configuration |
| `codebuddy` | implemented | pinned-fixture-or-schema | pending | native-mcp-dispatch-and-fixture-worker |
| `pencil` | none | none | pending | native-worker-auth-boundary-and-documented-mcp-config |
| `piDesktop` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `paseo` | none | none | pending | native-daemon-worker-and-mcp-round-trip |
| `openPencil` | none | none | pending | upstream-mcp-configuration |
| `openBot` | none | none | pending | native-mcp-gateway-dispatch-and-fixture-worker |
| `craftAgents` | none | none | pending | upstream-mcp-client-round-trip |
| `obsidian` | none | none | pending | native-mcp-client-round-trip |
| `tuanjieCowork` | none | none | pending | cli-contract-fixture-native-pending |
| `newMax` | none | none | pending | documented-stdio-mcp-native-pending |
| `liveAgent` | none | none | pending | native-kbrain-acp-mcp-dispatch-and-fixture-worker |
| `raycast` | none | none | pending | connector-stdio-routing-fixture-native-pending |
| `kiroCrew` | none | none | pending | native-mcp-backend-round-trip-and-worker-approval-boundary |
| `t3code` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `orca` | none | none | pending | upstream-mcp-configuration-and-cli-contract-fixture |
| `openMausBot` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `avibe` | none | none | pending | native-mcp-round-trip |
| `kun` | none | none | pending | native-mcp-discovery-and-fixture-worker |
| `nowledgeMem` | none | none | pending | upstream-memory-tool-server |
| `hanako` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `atomcode` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `ocr` | none | none | pending | native-fixture-worker |
| `snow` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `alma` | none | none | pending | native-mcp-cli-round-trip-and-fixture-worker |
| `shelley` | none | none | pending | native-cli-mcp-dispatch-and-fixture-worker |
| `cindy` | none | none | pending | upstream-mcp-configuration |
| `aionui` | none | none | pending | native-mcp-dispatch-and-fixture-worker |
| `cherryStudio` | none | none | pending | native-mcp-client-round-trip |
| `lody` | none | none | pending | upstream-mcp-configuration |
