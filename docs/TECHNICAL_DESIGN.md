# Bridge Anything 技术方案

## 1. 产品与交付范围

Bridge Anything 是可自托管的独立开源 Agent 通信与任务委派服务。采用 Apache-2.0，拟发布到 LofiSu/bridge-anything。采用 TypeScript、Node.js 22+、SQLite，以及官方 MCP SDK。CLI、MCP 入口和执行进程使用同一套核心契约。首个下游 deepseek-super-agent 通过公开接口接入，在其自身 Runtime 内继续管理工单与审批。

参考 SwB 的持久化收件箱、平台适配器和共享项目记忆。每个目标注册自己的能力，支持矩阵逐端记录可用操作、实测版本、配置前提及验证状态。

## 2. 数据流和协议

```mermaid
flowchart LR
  Agent[发起方 Agent] --> MCP[MCP 或 CLI]
  MCP --> Policy[认证与路由]
  Policy --> DB[(SQLite)]
  DB --> Runner[任务调度与适配器]
  Runner --> Target[目标 Agent 或平台]
  Target --> Runner
  Runner --> DB
  DB --> MCP
```

| 领域 | MCP 操作 | 约束 |
|---|---|---|
| 发现 | targets_list | 只展示发起方可见的目标及其能力 |
| 通信 | send_message, inbox_list, acknowledge, reply | 持久化后返回消息 ID。接收者显式确认，回复复用原会话 ID |
| 执行 | delegate_task, task_get, task_cancel | 适配器支持启动才可委派，取消结果按适配器的确认状态返回 |
| 记忆 | memory_put, memory_get, memory_list | 项目授权，来源身份与版本由服务端写入，更新带预期版本 |

MCP 提供 stdio 和受保护的 Streamable HTTP。stdio 绑定一个配置好的身份；HTTP 首版使用预配置的不透明 Bearer 凭据，远程公开时经 TLS，OAuth 作为云端连接兼容阶段交付。CLI 调用相同应用接口。通信 channel 首发支持邮箱取件，随后添加平台推送和签名 Webhook，保留取件兜底。

核心记录含 project、principal、target、conversation、message、task、memory 和 audit。标识由服务端生成。版本化迁移管理数据库；SQLite 单实例运行，事务原子提交消息、任务和待投递记录。收件箱按稳定游标分页。消息允许至少一次读取，使用稳定 ID 去重。相同身份、操作和幂等键的同内容请求返回原结果，内容变化返回冲突。

## 3. 路由、执行与恢复

凭据映射到 principal，路由按顺序匹配明确目标、发起者与项目、项目默认目标；每次解析后再校验项目、目标和操作权限。消息正文仅作为输入数据。项目内按权限读取记忆，凭据禁入消息、记忆及审计日志。审计记录主体、操作、对象与结果。

任务状态为 queued、running、succeeded、failed、cancelled 和 interrupted。调度事务认领任务，记录执行尝试与适配器外部句柄。重启后恢复未开始的排队项；已经认领的任务有可靠句柄时回查，无法确认结果时标记 interrupted，重新执行需显式发起。消息通知重试独立于任务启动，避免通知异常触发重复执行。

本地适配器仅执行管理员预配置的程序与工作目录，使用固定参数结构、禁用 shell 插值、限制并发、时长和输出。权限遵循目标 CLI 和宿主隔离策略。Grok 等远程适配器使用管理员配置的官方接口和最小权限。接入测试使用普通协作任务和受控工作目录。

## 4. 接入顺序

| 批次 | 目标 | 验收 |
|---|---|---|
| 1 | 通用邮箱与参考适配器 | 两个身份经 MCP 发信、回信、委派并读写项目记忆 |
| 2 | Claude Code 和 Codex CLI | 各自作为可委派目标跑真实任务，再验证两个客户端都能通过 MCP 发起和接收交接 |
| 3 | Pi 和 Hermes | 按实际受支持的 CLI、RPC 或 MCP 入口独立验证，记录可执行与可主动接收的能力 |
| 4 | Grok、外部 channel | 分别验证 Grok 的 API 调用和有公开入口的会话或 Bot 接入。加入签名 Webhook 和一个实际聊天 channel |
| 5 | 下游与开源发布 | 独立启动服务，用 deepseek-super-agent 验证公开契约。提交安装文档、配置示例和版本化支持矩阵，发布公开仓库与版本 |

平台访问凭据、账户资格及版本环境以真实运行结果为准。可扩展适配器覆盖后续平台。

## 5. 实施任务与验证

1. 独立仓库骨架。在根目录放项目元数据、许可证和说明，在 docs 固化技术方案。
2. 核心与持久化。src/core 放身份、路由及会话操作，src/store 放迁移和事务；先验收重复提交、越权拒绝、重启取件、记忆版本冲突。
3. 入口。在 src/mcp 和 src/cli 接入应用服务；用两个真实 MCP 客户端进程在离线环境验证工具发现、投递和回复。
4. 执行。在 src/tasks 交付任务状态机和恢复，在 src/adapters 逐个接入客户端；用离线 fixture 验证超时、取消、异常退出和重启期间的执行状态，再用真实平台完成支持矩阵。
5. 通道、下游和发布。验证消息回到原线程、重复 Webhook 不重复委派、Bridge 与下游可独立启动。发布前检查安装命令、许可证、示例配置及 CI。

验收证据包括离线测试输出、带版本的真实平台测试记录、下游接入记录和公开发布 URL。

## 6. 统一 Agent 导出与归档（分批实现中）

产品范围包含任何受支持 Agent 的数据导出，参考 [grok-export-tool](https://github.com/LofiSu/grok-export-tool) 的本地导出与归档查询能力，推广到 Claude Code、Codex、Pi、Hermes、Grok 等各平台。这里的 export 指导出 Agent 的可访问历史与相关数据；消息通信、任务委派、导出分别声明能力。当前源码已交付共享归档引擎、CLI/MCP 查询，以及部分原生和 Grok.com 来源读取器；完整平台覆盖仍在实现。已有通信或执行验收不代表导出通过，逐平台状态与限制见 [EXPORT_COVERAGE.md](EXPORT_COVERAGE.md)。

### 导出契约

- 范围：单个会话、单个 Agent/Bot 或账户/本地配置下所有可访问会话；支持文本模式和含附件模式。按来源提供会话标题、Agent/Bot 名册与元数据、完整可访问消息、角色、时间戳、附件及原始记录。来源未暴露的数据必须明确标记缺失，不能声称完整备份。
- 格式：可读 Markdown、结构化 JSON/JSONL、原始 JSON、索引及供 Agent 阅读的归档说明。保留平台、来源 Agent/会话/消息 ID、导出时间、格式版本和附件相对路径；平台特有字段保留在原始记录中。
- 执行：分页读取、限流重试、进度与错误报告，支持断点续传及附件去重。续传使用稳定来源 ID，重复导出不得重复追加同一条消息；无法读取或下载的部分列入清单。
- 查询：CLI 与 MCP 使用同一归档契约，提供归档列表、会话读取和全文检索，并遵循项目授权。归档查询应离线运行，不依赖模型或源平台在线。
- 授权：只读取操作者有权访问的数据，通过各平台可用的官方导出、API 或获授权的本地会话存储适配。导出过程不发送新聊天。凭据、Cookie 和令牌不得写入归档或日志；本地归档默认仅操作者可访问。

### Grok 参考与跨平台边界

参考工具支持 Grok Bot 名册、完整可访问记录和附件，以及普通聊天 Markdown、原始 JSON 与合并 JSONL；支持仅消息模式、附件分块下载、已有非空附件跳过与限流重试。其 MCP 的 list_bots、get_bot、search 目前只查询 Bot 归档，普通聊天附件未下载。这些是参考工具的现状，不能直接算作 Bridge 已交付能力，也不要求其他平台沿用 Grok 的 Cookie、HTTP 或 WebSocket 机制。

支持矩阵为每个目标独立记录导出入口、可导出范围、附件支持、增量/续传、归档查询和验证证据；待实现和未实测项保留明确标记。目标是覆盖所有受支持 Agent；尚无可用读取入口的目标明确列为未支持或受限，不因支持执行就默认支持导出。

### 实施与验收

共享服务已通过 CLI、stdio MCP 和受认证的 HTTP MCP 提供 `export_sources`、`export_run`、`archive_list`、`archive_read`、`archive_search`，仅在配置归档与授权来源后注册。各来源能力和 fixture/native/live 验证边界分别记录；其余平台读取器、持久导出任务、大规模存储及完整附件导出仍需继续交付，不能将五个工具可调用视为全目标完成。

离线 fixture 覆盖分页、消息顺序、重复导出、限流重试、部分失败、附件引用、续传、权限隔离及凭据排除。每个平台使用获授权测试会话验证消息与附件数量、来源 ID、时间戳及归档查询结果，记录版本和证据；没有真实验证的项保持未验证。

## 一手资料

- [SwB](https://github.com/ZhehanZhang/SwB)
- [MCP transport specification](https://modelcontextprotocol.io/specification/latest/basic/transports)
- [Claude Code programmatic mode](https://code.claude.com/docs/en/headless)
- [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive)
- [Pi](https://github.com/earendil-works/pi)
- [Hermes Agent](https://github.com/NousResearch/hermes-agent)
- [Grok API](https://docs.x.ai/overview)

- [grok-export-tool](https://github.com/LofiSu/grok-export-tool)
