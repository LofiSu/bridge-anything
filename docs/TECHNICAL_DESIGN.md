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

## 一手资料

- [SwB](https://github.com/ZhehanZhang/SwB)
- [MCP transport specification](https://modelcontextprotocol.io/specification/latest/basic/transports)
- [Claude Code programmatic mode](https://code.claude.com/docs/en/headless)
- [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive)
- [Pi](https://github.com/earendil-works/pi)
- [Hermes Agent](https://github.com/NousResearch/hermes-agent)
- [Grok API](https://docs.x.ai/overview)
