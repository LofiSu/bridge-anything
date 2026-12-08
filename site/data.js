/* Shared data for the Bridge Anything landing page (extracted from the source-reading pass). */
const GROUPS = {
  msg: { name: '消息通道', c: 'var(--msg)' },
  task: { name: '任务执行', c: 'var(--task)' },
  store: { name: '持久化', c: 'var(--store)' },
  arch: { name: '导出归档', c: 'var(--arch)' },
  sec: { name: '认证边界', c: 'var(--sec)' },
}
const LAYERS = [
  ['调用方', 30], ['入口', 140], ['协议层', 250], ['核心服务', 360], ['持久化', 470], ['执行 / 产物', 580],
]
const H = 58
const N = (id, layer, x, w, t1, t2, g, info) => ({ id, y: LAYERS[layer][1], layer, x, w, t1, t2, g, ...info })

const NODES = [
  N('agents', 0, 100, 200, 'MCP 客户端 Agent', 'Claude Code · Codex · Pi …', ['msg', 'task', 'arch', 'sec'], {
    desc: '任何支持 MCP 的 Agent。每个 Agent 是一个独立的 principal，要么通过 stdio 子进程绑定身份，要么通过 HTTP Bearer 令牌映射到身份。',
    bullets: ['一个 Agent 对应一个 Bridge 身份，以保留调用者归属', '已真实验证：Claude Code 2.1.332、Codex 0.169、Hermes 0.18.2、Pi 1.7.0、Grok Build 1.0.92', '对端可以同时是目标：例如 Claude 发消息给 Codex，再把任务委派给 Codex'],
    files: ['docs/PLATFORMS.md', 'scripts/verify-native-mcp.mjs'],
  }),
  N('magpie', 0, 320, 140, 'Magpie', 'library mcp add', ['msg'], {
    desc: 'Magpie 桌面 Agent 管理器。`magpie-plan` 子命令为每个 `agent=principal` 映射生成一条 `magpie library mcp add bridge-<agent> …` 注册命令。',
    bullets: ['拒绝 all/none，避免多个 Agent 共用同一个身份', 'Agent 名不合规时用 SHA-256 前 24 位生成稳定名称', 'docs/inventory/magpie-agents.json 跟踪 96 个内置 Agent 的覆盖情况'],
    files: ['src/adapters/magpie.ts', 'docs/MAGPIE_COVERAGE.md'],
  }),
  N('ops', 0, 480, 140, '操作者 / 脚本', 'shell · CI', ['msg', 'arch'], {
    desc: '持有配置文件的操作者。直接用 CLI 调用工具、启动 Worker 和 HTTP 服务，也可以查看审计日志。',
    bullets: ['操作者是完全可信方：能选择身份，就等于拥有该身份', '能直接访问 SQLite 文件的人，权限也超出 MCP 授权的范围'],
    files: ['README.md'],
  }),
  N('tg', 0, 640, 150, 'Telegram 用户', 'chatId + userIds', ['msg'], {
    desc: '在指定 Telegram 群或私聊中、且位于 userIds 白名单里的真人用户。',
    bullets: ['Bot 发出的消息和非白名单用户的消息会被忽略', '只接受非空文本消息'],
    files: ['src/channels/telegram.ts'],
  }),
  N('ext', 0, 810, 160, '外部系统', 'CI · 告警 · SaaS', ['msg', 'sec'], {
    desc: '任何能发 HTTP POST 并计算 HMAC 的系统，通过签名 Webhook 把事件作为消息投给某个 Agent。',
    bullets: ['每条 Webhook 路由绑定一个专属的 sender 身份', '密钥不能与 Bearer 令牌或其它 Webhook 密钥重复'],
    files: ['src/channels/webhook.ts'],
  }),

  N('stdio', 1, 100, 180, 'stdio MCP', 'mcp <cfg> <principal>', ['msg', 'task', 'arch'], {
    desc: '最主要的接入方式。MCP 客户端以子进程方式启动 Bridge，principal 由启动参数固定。',
    bullets: ['StdioServerTransport；客户端关闭连接时，进程也关闭 Bridge 的数据库连接', '多个客户端进程并发写同一个 SQLite（WAL 模式）', '身份必须存在于 grants 中，否则拒绝启动'],
    files: ['src/cli.ts', 'src/mcp/server.ts'],
  }),
  N('http', 1, 300, 180, 'HTTP /mcp', 'Bearer · OAuth', ['msg', 'task', 'arch', 'sec'], {
    desc: 'Streamable HTTP 传输，只监听 127.0.0.1，远程访问需要操作者自行在前面加 TLS 反向代理。每个请求单独新建一个 McpServer。',
    bullets: ['Host/Origin 必须与监听地址一致，用来防 DNS rebinding', '令牌先做 SHA-256，再逐一 timingSafeEqual 比较', '可选 OAuth 2.0 令牌内省（RFC 7662），由 sub 映射到 principal', 'requestTimeout 15s / headersTimeout 10s'],
    files: ['src/mcp/http.ts', 'src/mcp/oauth.ts'],
  }),
  N('cli', 1, 500, 150, 'CLI call / tools', 'InMemoryTransport', ['msg', 'arch'], {
    desc: '在进程内用一对 linked transport 连接 MCP Client 和 Server，因此 CLI 与 MCP 共用同一份 Schema 和授权逻辑。',
    bullets: ['call 的输入可以来自 argv 或 stdin（传 -）', 'isError 时以非零码退出，方便脚本化', 'export_run 超时为 24h，其余工具 60s'],
    files: ['src/cli.ts'],
  }),
  N('hook', 1, 670, 160, 'Webhook 端点', '/webhooks/:name', ['msg', 'sec'], {
    desc: '由同一个 HTTP 服务承载。校验 HMAC-SHA256 签名和时间戳后直接调用 Bridge.send，不经过 MCP 层。',
    bullets: ['签名串为 `${ts}.${id}.` + body', '时间窗 ±300s，body ≤128 KiB，正文 ≤64 KiB', '投递 ID 即幂等键：`webhook:${id}`', '成功返回 202 {id}；内容冲突返回 409'],
    files: ['src/channels/webhook.ts'],
  }),
  N('tgc', 1, 850, 160, 'Telegram Channel', 'tick() 轮询', ['msg'], {
    desc: '常驻轮询进程。导入 Telegram 消息，并把 Agent 的回复以 reply 的形式发回原消息下。',
    bullets: ['importUpdates：getUpdates(offset)，再 Bridge.send', 'deliverReplies：读收件箱，找到原 Telegram message_id，sendMessage 后 acknowledge', '每秒一次 tick，失败时打印日志并重试'],
    files: ['src/channels/telegram.ts'],
  }),

  N('mcp', 2, 100, 550, 'createMcpServer(bridge, principal)', 'zod 输入校验 · 13 个核心工具 · 归档工具按配置注册', ['msg', 'task', 'arch'], {
    desc: '协议适配层：把 MCP tools/call 映射到 Bridge 的方法，principal 在闭包中固定。返回值同时包含 text 和 structuredContent。',
    bullets: ['标识符 1–256 字符；正文、prompt 最多 65,536 字符', '只读工具带 readOnlyHint / openWorldHint=false', '配置了 archive 才调用 registerArchiveTools / registerCatalogTools', 'v2 工具单次响应上限 256 KiB（每页 80 KiB）'],
    files: ['src/mcp/server.ts', 'src/archive/mcp.ts', 'src/archive/catalog-mcp.ts'],
  }),
  N('sources', 2, 690, 460, '历史来源', '原生 JSONL / SQLite · Grok Chat & Bot (grok.com)', ['arch'], {
    desc: '各家 Agent 在本地或在线保存的会话历史，由操作者在 archive.sources 中显式配置，每个来源有独立的 ID 和项目归属。',
    bullets: ['本地：pi、codex、claude、qoder、workbuddy、hermes、opencode、goose、gemini-cli、cline、omp、kimi-code、crush、vibe、cursor……', '在线：grok-chat / grok-bot，Cookie 从环境变量读取，不会写入配置或归档', '来源目录与归档目录不能互相包含（canonical 路径检查）', 'SQLite 来源先做私有快照再查询（含 WAL）'],
    files: ['src/archive/native.ts', 'src/archive/hermes.ts', 'src/archive/opencode.ts', 'src/archive/grok-http.ts', 'src/archive/sqlite-snapshot.ts'],
  }),

  N('core', 3, 100, 260, 'Bridge 核心', 'authorize · destination · deliver', ['msg', 'task', 'store', 'sec'], {
    desc: '唯一的业务核心类，负责授权、路由解析、消息投递、收件箱分页、记忆 CAS，以及委派任务的入口校验。',
    bullets: ['授权就是一次查表：grants.get(principal).has(project)', '路由顺序：显式目标 → 重试键沿用 → 身份覆盖 → 配置路由 → 项目默认', '每次解析出目标后，都会再 authorize(target, project)', '构造时执行 BEGIN IMMEDIATE 迁移，user_version 从 0 升到 4'],
    files: ['src/core/bridge.ts'],
  }),
  N('tasks', 3, 440, 170, 'Tasks 队列', 'enqueue · claim · finish', ['task', 'store'], {
    desc: '任务状态机的持久化实现，和 Bridge 共用同一个数据库连接。',
    bullets: ['UNIQUE(requester, request_key) 保证幂等', 'claim 用一条 UPDATE … WHERE sequence=(SELECT …) RETURNING 原子认领', 'finish 只允许从 running 迁出；只有 cancel_requested=1 时才能迁到 cancelled', 'task_handles 保存外部会话句柄和目标签名'],
    files: ['src/tasks/tasks.ts'],
  }),
  N('v1', 3, 690, 190, 'ExportService', 'v1 · 游标分页导出', ['arch'], {
    desc: '第一代导出服务：分页读取来源，合并进单个 archive.json，并生成可读视图。同时负责来源配置解析，v2 也复用这部分。',
    bullets: ['export_run 每页最多 10 个文件或会话', '游标为 base64url({binding, offset})，来源变化后失效', '远程 Grok 导出走 remote-export，支持附件分块续传', '提供 archive_list / read / search 离线查询'],
    files: ['src/archive/export.ts', 'src/archive/remote-export.ts', 'src/archive/grok-bot.ts'],
  }),
  N('v2', 3, 950, 200, 'ExportV2Service', 'v2 · 作业驱动 · 可续传', ['arch'], {
    desc: '第二代导出服务：为每种来源编写 producer，把记录流式写入 Catalog，通过检查点和 resume token 实现跨调用续传。',
    bullets: ['run()：inventory → begin/resume → stage → 清单处理完后 publish', 'convert()：把已有 v1 归档转换为 v2，不修改原文件', 'project()：生成可移植快照', 'attachment()：分页读取已校验的附件字节'],
    files: ['src/archive/export-v2.ts', 'src/archive/catalog-claude-producer.ts', 'src/archive/catalog-codex-producer.ts'],
  }),

  N('db', 4, 100, 260, 'bridge.sqlite', 'WAL · user_version = 4', ['store', 'msg', 'task'], {
    desc: '通信与执行的唯一事实来源，包含 messages、memory、tasks、task_handles、route_overrides、audit 六张表。',
    bullets: ['PRAGMA journal_mode=WAL，busy_timeout=5000', '切换 WAL 时遇到 SQLITE_BUSY，会在 5s 内重试（Atomics.wait 25ms）', 'mailbox 索引：(recipient, project, acknowledged, sequence)', 'task_claim 索引：(status, target, sequence)'],
    files: ['src/core/bridge.ts', 'src/tasks/tasks.ts'],
  }),
  N('audit', 4, 440, 170, '审计触发器', 'audit 表', ['store', 'sec'], {
    desc: '审计记录由 SQLite AFTER INSERT/UPDATE 触发器生成，和业务写入在同一事务内提交。',
    bullets: ['记录 actor、project、operation、object_id、outcome 和时间', '覆盖 message.send/reply/acknowledge、memory.put、task.*、route.set', '只记录 ID 和结果，不记录正文和凭据', '`bridge-anything audit <cfg> [after]` 分页读取'],
    files: ['src/core/audit.ts'],
  }),
  N('store', 4, 690, 190, 'ArchiveStore', 'archive.json · .md · .jsonl', ['arch', 'store'], {
    desc: 'v1 的文件归档：每个 project/source 一个权威 archive.json，再派生出 index.md、AGENTS.md，以及按 SHA-256 命名的会话视图。',
    bullets: ['zod 校验整份归档结构；每个会话最多 100,000 条消息', '凭据字段名命中时替换为 [REDACTED]', '记录 sourceMessageIds，区分「最新来源」与「保留的历史」', '每个来源的归档上限 64 MiB'],
    files: ['src/archive/store.ts', 'src/archive/credential-fields.ts'],
  }),
  N('catalog', 4, 950, 200, 'ArchiveCatalog', 'catalog.sqlite · 6 张表', ['arch', 'store'], {
    desc: '元数据目录：作业、会话、消息元数据、facts 和 head 修订号。正文只以 sealed blob ID 的形式引用。',
    bullets: ['只有显式 publish 才切换 head；切换和作业状态变更在同一个事务里', '游标经签名，绑定 scope、操作、查询和修订号', '元数据事务 ≤64 行，事务不跨越 producer 的 await', '默认作业预算 1,000,000 条记录'],
    files: ['src/archive/catalog.ts', 'src/archive/catalog-types.ts', 'docs/ARCHIVE_CATALOG.md'],
  }),

  N('worker', 5, 100, 140, 'Worker 进程', 'worker <cfg> [--once]', ['task'], {
    desc: '任务执行器。同一个数据库同时只能有一个 Worker（独占锁），启动时先做恢复，再循环认领任务。',
    bullets: ['锁文件 `<db>.worker-lock.sqlite`，BEGIN EXCLUSIVE，busy_timeout=0', 'recoverTasks：用句柄回查，或者标记为 interrupted', '空闲时每 500ms 轮询一次；收到 SIGINT/SIGTERM 后跑完当前任务再退出'],
    files: ['src/tasks/runner.ts', 'src/tasks/worker-lock.ts'],
  }),
  N('adapters', 5, 290, 160, '执行适配器', 'preset · ACP · API worker', ['task', 'sec'], {
    desc: '把一次任务变成一次受控的子进程调用。prompt 只作为输入数据传递，不会拼接成 shell 命令。',
    bullets: ['spawn(command, args, {shell:false, env: inheritEnv 白名单})', 'promptMode：stdin / argument / acp', 'ACP：initialize → authenticate? → session/new → session/prompt；权限请求一律拒绝', '超时后可先 SIGTERM，宽限 stopGraceMs 后 SIGKILL'],
    files: ['src/tasks/runner.ts', 'src/adapters/acp.ts', 'src/adapters/cli-presets.ts'],
  }),
  N('targets', 5, 500, 150, '目标 Agent', '本地 CLI · 远程 API', ['task'], {
    desc: '实际干活的一方：Claude Code、Codex、Hermes、Pi、Grok Build 等 CLI，或者 xAI API、各类桌面 Agent 的 Worker 脚本。',
    bullets: ['认证和工作目录由操作者准备', '权限遵循目标 CLI 自身和宿主的隔离策略', '可以通过 IPC 回报 sessionId，供崩溃后回查'],
    files: ['src/adapters/xai-api-worker.ts', 'src/adapters/grok-app-worker.ts'],
  }),
  N('projection', 5, 690, 190, 'CatalogProjection', '可移植快照', ['arch'], {
    desc: '把当前已发布的修订导出成一组可移植文件：manifest（含 SHA-256 和字节数）、conversations/messages JSONL、转义后的 Markdown、facts，以及原始记录和附件副本。',
    bullets: ['先写私有暂存目录，再原子 rename 发布', '重复请求时校验已有快照并复用', '输出上限 8 GiB，raw/附件文件最多 100 万个'],
    files: ['src/archive/catalog-projection.ts'],
  }),
  N('chunks', 5, 950, 200, 'ChunkStore + 附件', 'chunks.sqlite · attachments', ['arch', 'store'], {
    desc: '大字段的封存存储。文本按 UTF-16LE 存储，保留 JS 码元；raw 按 JSON token 流校验并过滤凭据后再落盘。',
    bullets: ['路径为 SHA256(project)/SHA256(source)/v2/chunks.sqlite', '每块 ≤64 KiB，并带逐块 SHA-256；单个 blob 默认上限 8 GiB', '只有完整 EOF、通过最终权限检查并提交 seal 后才可读', '目录 0700、文件 0600，拒绝符号链接和硬链接'],
    files: ['src/archive/chunk-store.ts', 'src/archive/catalog-attachments.ts', 'docs/ARCHIVE_CHUNKS.md'],
  }),
]
const E = (a, b, label, g) => ({ a, b, label, g })
const EDGES = [
  E('agents', 'stdio', 'spawn', 'msg'), E('agents', 'http', 'Bearer', 'sec'), E('magpie', 'stdio', '注册', 'msg'),
  E('ops', 'cli', '', 'msg'), E('tg', 'tgc', 'Bot API', 'msg'), E('ext', 'hook', 'POST+HMAC', 'sec'),
  E('stdio', 'mcp', '', 'msg'), E('http', 'mcp', 'principal', 'sec'), E('cli', 'mcp', '', 'msg'),
  E('hook', 'core', 'send()', 'msg'), E('tgc', 'core', 'send / inbox', 'msg'),
  E('mcp', 'core', '', 'msg'), E('mcp', 'v1', '', 'arch'), E('mcp', 'v2', '', 'arch'),
  E('core', 'tasks', 'delegate', 'task'), E('core', 'db', 'SQL', 'store'), E('tasks', 'db', '', 'store'), E('db', 'audit', 'trigger', 'store'),
  E('worker', 'tasks', 'claim / finish', 'task'), E('worker', 'adapters', '', 'task'), E('adapters', 'targets', 'spawn', 'task'),
  E('sources', 'v1', '读取', 'arch'), E('sources', 'v2', 'producer', 'arch'), E('v2', 'v1', '来源解析', 'arch'),
  E('v1', 'store', '', 'arch'), E('v2', 'catalog', 'stage', 'arch'), E('catalog', 'chunks', 'ChunkRef', 'arch'), E('catalog', 'projection', 'publish 后', 'arch'),
]
const nodeById = Object.fromEntries(NODES.map(n => [n.id, n]))
const edgeKey = (a, b) => `e-${a}-${b}`

function edgeGeom(e) {
  const s = nodeById[e.a], t = nodeById[e.b]
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
  if (s.layer === t.layer) { // horizontal
    const leftToRight = s.x < t.x
    const sx = leftToRight ? s.x + s.w : s.x, tx = leftToRight ? t.x : t.x + t.w
    const y = s.y + H / 2
    return { d: `M${sx},${y} L${tx},${y}`, mx: (sx + tx) / 2, my: y - 8 }
  }
  const down = t.layer > s.layer
  const sc = s.x + s.w / 2, tc = t.x + t.w / 2
  let sx = clamp(tc, s.x + 24, s.x + s.w - 24), tx = clamp(sc, t.x + 24, t.x + t.w - 24)
  if (e.a === 'mcp' && (e.b === 'v1' || e.b === 'v2')) { // leave the protocol node from its bottom-right, run below 历史来源
    const x0 = s.x + s.w - 20, y0 = s.y + H, ty = t.y
    return { d: `M${x0},${y0} C${x0},${y0 + 30} ${tx},${ty - 34} ${tx},${ty}`, mx: (x0 + tx) / 2, my: (y0 + ty) / 2 }
  }
  if (e.a === 'worker' && e.b === 'tasks') { // route through the gap between bridge.sqlite and audit
    const gx = 400, x0 = s.x + s.w - 30, y0 = s.y, x1 = t.x + 30, y1 = t.y + H
    return { d: `M${x0},${y0} C${x0},${y0 - 30} ${gx},${y0 - 20} ${gx},${y0 - 50} L${gx},${y1 + 40} C${gx},${y1 + 18} ${x1},${y1 + 24} ${x1},${y1}`, mx: gx, my: y1 + 26 }
  }
  const sy = down ? s.y + H : s.y, ty = down ? t.y : t.y + H
  const dy = (ty - sy) * 0.5
  return { d: `M${sx},${sy} C${sx},${sy + dy} ${tx},${ty - dy} ${tx},${ty}`, mx: (sx + tx) / 2, my: (sy + ty) / 2 }
}

const S = (title, text, nodes, edges = [], code = '') => ({ title, text, nodes, edges, code })
const SCENARIOS = [
  { id: 'msg', name: '消息往返：Claude → Codex → 回复', g: 'msg', steps: [
    S('Claude Code 调用 send_message', '客户端通过自己的 stdio 子进程发起 tools/call。身份 claude 来自启动参数，不在请求体里。', ['agents', 'stdio'], [['agents', 'stdio']],
      '{"project":"demo","recipient":"codex","body":"Ready for review","key":"review-1"}'),
    S('MCP 层做 Schema 校验', 'zod 校验：标识符 1–256 字符，body 1–65,536 字符。校验失败直接返回 isError，不会进入核心。', ['stdio', 'mcp'], [['stdio', 'mcp']]),
    S('授权并解析收件人', 'authorize(claude, demo) 通过后，destination() 先取显式的 recipient，再 authorize(codex, demo)，确认目标也属于该项目。', ['mcp', 'core'], [['mcp', 'core']],
      'this.authorize(sender, project)\nconst recipient = this.destination(sender, project, requested ?? prior)'),
    S('原子写入消息', '服务端生成 message ID 和 conversation ID。如果唯一约束冲突，就比对 request_body：内容相同返回原消息，不同则报冲突。', ['core', 'db'], [['core', 'db']],
      "INSERT INTO messages(...) VALUES (...)\nON CONFLICT(sender, operation, request_key) DO NOTHING\nRETURNING id"),
    S('触发器写审计', 'AFTER INSERT 触发器在同一事务里写入 audit：actor=claude、operation=message.send、outcome=stored。', ['db', 'audit'], [['db', 'audit']]),
    S('Codex 拉取收件箱', 'Codex 用自己的身份调用 inbox_list，查询走 mailbox 索引。游标对外是最后一条消息的 ID，内部转换成 sequence。', ['agents', 'stdio', 'mcp', 'core', 'db'], [['agents', 'stdio'], ['stdio', 'mcp'], ['mcp', 'core'], ['core', 'db']],
      "WHERE recipient = ? AND project = ? AND acknowledged = 0 AND sequence > ?\nORDER BY sequence LIMIT ?"),
    S('回复到原会话', 'reply(id) 先用 receive() 确认这条消息的 recipient 就是 codex，再投递新消息：conversation 继承父消息，recipient 设为原 sender。', ['agents', 'stdio', 'mcp', 'core', 'db'], [['agents', 'stdio'], ['stdio', 'mcp'], ['mcp', 'core'], ['core', 'db']]),
    S('确认收到', 'acknowledge 把 acknowledged 置为 1，消息离开未读收件箱，并触发 message.acknowledge 审计。这是至少一次语义：确认之前可以重复读取。', ['core', 'db', 'audit'], [['core', 'db'], ['db', 'audit']]),
  ] },
  { id: 'task', name: '任务委派：delegate_task → Worker → 结果', g: 'task', steps: [
    S('发起委派', '请求方调用 delegate_task。target 可以省略，省略时走默认路由。', ['agents', 'stdio', 'mcp'], [['agents', 'stdio'], ['stdio', 'mcp']],
      '{"project":"demo","target":"codex","prompt":"Run the test suite","key":"t-42"}'),
    S('校验目标是否可执行', 'Bridge.delegate 先授权、解析目标，再检查目标是否在 taskTargets 中（即配置了 commands 或显式声明）。不满足时报 target does not support delegation。', ['mcp', 'core', 'tasks'], [['mcp', 'core'], ['core', 'tasks']]),
    S('入队（幂等）', '以 queued 状态插入；如果 (requester, request_key) 已存在，就比对 project/target/prompt，相同则返回原任务。', ['tasks', 'db', 'audit'], [['tasks', 'db'], ['db', 'audit']],
      "INSERT INTO tasks(...) VALUES (..., 'queued')\nON CONFLICT(requester, request_key) DO NOTHING RETURNING ..."),
    S('Worker 原子认领', '一条 UPDATE 同时完成「挑选最早的 queued」和「改成 running」，不需要显式锁。', ['worker', 'tasks', 'db'], [['worker', 'tasks'], ['tasks', 'db']],
      "UPDATE tasks SET status = 'running'\nWHERE sequence = (SELECT sequence FROM tasks\n  WHERE status='queued' AND target IN (?) ORDER BY sequence LIMIT 1)\nRETURNING ..."),
    S('受控执行', '用绝对路径、shell:false 和白名单环境变量启动子进程，prompt 通过 stdin、argv 或 ACP session/prompt 传入。运行中检查超时、256 KiB 输出上限，并每 100ms 检查一次 cancel_requested。', ['worker', 'adapters', 'targets'], [['worker', 'adapters'], ['adapters', 'targets']],
      "spawn(target.command, args, { cwd, env: allowlisted, shell: false })"),
    S('写回结果', '子进程退出码为 0（或 ACP 返回 end_turn）时记为 succeeded，否则记为 failed。finish 只允许从 running 迁出。', ['targets', 'adapters', 'worker', 'tasks', 'db'], [['adapters', 'targets', 1], ['worker', 'adapters', 1], ['worker', 'tasks'], ['tasks', 'db']],
      "UPDATE tasks SET status = ?, result = ?\nWHERE id = ? AND status = 'running'\n  AND (? != 'cancelled' OR cancel_requested = 1)"),
    S('请求方读取结果', 'task_get 的查询条件是 id 加 requester，所以别人的任务一律返回 forbidden，任务 ID 本身不等于访问权限。', ['agents', 'stdio', 'mcp', 'core', 'tasks'], [['agents', 'stdio'], ['stdio', 'mcp'], ['mcp', 'core'], ['core', 'tasks']]),
  ] },
  { id: 'hook', name: '签名 Webhook → Agent 收件箱', g: 'sec', steps: [
    S('外部系统 POST', '请求头携带投递 ID、时间戳和签名。', ['ext', 'hook'], [['ext', 'hook']],
      'POST /webhooks/ci\nx-bridge-delivery: build-981\nx-bridge-timestamp: 1765100000\nx-bridge-signature: <hex hmac>\n\n{"body":"CI failed on main"}'),
    S('逐层校验', '依次检查：Host/Origin、请求体是否超过 128 KiB（流式累计）、投递 ID 格式、时间窗 ±300s、HMAC（timingSafeEqual），最后做严格的 UTF-8 JSON 解码。', ['hook'], [],
      "createHmac('sha256', secret).update(`${ts}.${id}.`).update(bytes)"),
    S('转换为普通消息', '以路由绑定的 sender 身份调用 Bridge.send，投递 ID 直接用作幂等键。', ['hook', 'core', 'db'], [['hook', 'core'], ['core', 'db']],
      "bridge.send(route.sender, route.project, route.target, body, `webhook:${id}`)"),
    S('重复投递安全', '上游重试同一个投递 ID 时会返回同一条消息（202）；同 ID 但正文不同时返回 409，消息不会重复，委派也不会重复触发。', ['core', 'db', 'audit'], [['core', 'db'], ['db', 'audit']]),
  ] },
  { id: 'tg', name: 'Telegram 群聊 ↔ Agent', g: 'msg', steps: [
    S('拉取更新', 'getUpdates(offset) 后逐条过滤：chatId 必须匹配、发送者不能是 Bot、必须在 userIds 白名单里、文本不能为空。', ['tg', 'tgc'], [['tg', 'tgc']]),
    S('导入为消息', '幂等键里编码了 Telegram 的 message_id，后面回复时要靠它找回原消息。', ['tgc', 'core', 'db'], [['tgc', 'core'], ['core', 'db']],
      "key = `telegram:${chatId}:${message_id}:${update_id}`"),
    S('Agent 处理并回复', '目标 Agent 通过自己的 MCP 连接读取收件箱，并调用 reply。', ['agents', 'stdio', 'mcp', 'core'], [['agents', 'stdio'], ['stdio', 'mcp'], ['mcp', 'core']]),
    S('找回原线程', 'deliverReplies 翻阅 Telegram 身份的收件箱；conversationOriginKey 根据会话找到最初的 send 请求键，再解析出 message_id。', ['tgc', 'core'], [['tgc', 'core']]),
    S('发回 Telegram 并确认', '调用 sendMessage（带 reply_parameters，文本截断到 4096 字符）后再 acknowledge。发送失败就不确认，下次 tick 会重试。', ['tg', 'tgc', 'core'], [['tg', 'tgc', 1], ['tgc', 'core']]),
  ] },
  { id: 'export', name: 'v2 导出：export_v2_run → 发布', g: 'arch', steps: [
    S('发起导出', '每次调用最多处理 10 个文件。第一次调用不带 job/token，续传时必须两者都带。', ['agents', 'stdio', 'mcp', 'v2'], [['agents', 'stdio'], ['stdio', 'mcp'], ['mcp', 'v2']],
      '{"project":"demo","source":"claude-work","limit":10}'),
    S('解析来源', '复用 v1 的来源配置：先检查项目授权，再确认来源路径已 canonical 化且与归档根互不包含。路径和凭据不会出现在任何返回值里。', ['v2', 'v1'], [['v2', 'v1']]),
    S('清点与指纹', 'producer 对来源做 inventory 并计算 fingerprint，然后执行 begin：如果该来源已有发布过的 head，作业进入 preparing，先分批复制基线元数据。', ['sources', 'v2', 'catalog'], [['sources', 'v2'], ['v2', 'catalog']]),
    S('流式 stage', 'producer 以 AsyncIterable 产出记录帧。大字段先经 putText / putRaw 封存成 ChunkRef，message 帧只携带引用。', ['v2', 'catalog', 'chunks'], [['v2', 'catalog'], ['catalog', 'chunks']],
      "{type:'conversation', id, title, raw}\n{type:'message', conversation, id, role, timestamp, content, raw, attachments}\n{type:'conversation-end', id, semantics:'snapshot-retain'}\n{type:'checkpoint', position:'10', sourceFingerprint, inventoryComplete:false}"),
    S('检查点 + resume token', '检查点只确认完整的会话边界。返回值包含 resume token 和 nextPosition；调用方用 job + token 继续，作业 ID 本身不构成授权。', ['v2', 'catalog'], [['v2', 'catalog']]),
    S('显式发布', '清单全部处理完后执行 publish(complete|partial)：有失败或缺失能力时只能发布为 partial。head.revision 和作业状态在同一事务内切换。', ['v2', 'catalog'], [['v2', 'catalog']],
      "UPDATE head SET revision = ? WHERE id = 1   -- 与 jobs.state='published' 同一事务"),
    S('离线查询与投影', 'archive_v2_list / text / search 只读取已发布的修订。archive_v2_project 生成带 SHA-256 manifest 的可移植快照。', ['catalog', 'projection', 'chunks'], [['catalog', 'projection'], ['catalog', 'chunks']]),
  ] },
  { id: 'auth', name: 'HTTP 认证：Bearer / OAuth', g: 'sec', steps: [
    S('远程客户端请求', 'HTTP 服务只监听 127.0.0.1，远程访问时由操作者在前面加 TLS 反向代理。', ['agents', 'http'], [['agents', 'http']], 'POST /mcp\nAuthorization: Bearer <32-256 chars>'),
    S('Host / Origin 校验', 'Host 必须等于 127.0.0.1:port，Origin 要么不存在、要么是自身或 OAuth 资源的 origin，否则返回 403，以此防御 DNS rebinding。', ['http'], []),
    S('恒定时间比对', '令牌 SHA-256 后与所有已配置凭据逐一 timingSafeEqual，过程中不提前退出。未命中且配置了 OAuth 时，向授权服务器做令牌内省：要求 active、iss/aud 匹配、scope 含 bridge:access、未过期。', ['http'], [],
      "for (const entry of entries)\n  if (timingSafeEqual(candidate, entry.digest)) principal = entry.principal"),
    S('绑定身份并处理', '为这个请求创建 McpServer(principal)，使用无状态 JSON 响应传输，连接关闭时释放。认证失败返回 401，并在 WWW-Authenticate 中带 resource_metadata。', ['http', 'mcp', 'core'], [['http', 'mcp'], ['mcp', 'core']]),
  ] },
]
const TASK_SM = {
  mount: 'taskSM', side: 'taskSide', vb: '0 0 760 360', initial: 'queued', simulate: true,
  start: { x: 14, y: 171, to: 'queued' },
  intro: `<h4>任务状态机</h4><p>状态：<code>queued</code>、<code>running</code>，以及终态 <code>succeeded</code>、<code>failed</code>、<code>cancelled</code>、<code>interrupted</code>。</p><p>取消分两段：对 queued 任务立即生效；对 running 任务只是把 <code>cancel_requested</code> 置为 1，等 Worker 结束进程后才迁到 cancelled。</p>`,
  states: [
    { id: 'queued', x: 40, y: 150, c: 'var(--msg)', desc: '已持久化，等待 Worker 认领。重复提交（同 requester + key）会直接返回这一条。' },
    { id: 'running', x: 300, y: 150, c: 'var(--task)', desc: 'Worker 已认领并启动子进程。期间可能带着 cancel_requested=1 标记。如果 Worker 在此状态崩溃，重启时会触发恢复逻辑。' },
    { id: 'succeeded', x: 590, y: 24, c: 'var(--ok)', term: true, desc: '子进程退出码为 0，或 ACP 以 end_turn 结束，或通过句柄回查确认成功。result ≤256 KiB。' },
    { id: 'failed', x: 590, y: 104, c: 'var(--bad)', term: true, desc: '非零退出、spawn 错误、超时、输出超限、ACP 异常等。result 保存错误信息。' },
    { id: 'interrupted', x: 590, y: 196, c: 'var(--warn)', term: true, desc: 'Worker 重启时发现遗留的 running，并且无法确认外部结果。系统不会自动重跑，需要请求方显式重新发起。' },
    { id: 'cancelled', x: 300, y: 296, c: 'var(--ink-3)', term: true, desc: '请求方取消成功。重复 cancel 一个已经 cancelled 的任务会直接返回原状态。' },
  ],
  trans: [
    { from: 'queued', to: 'running', label: 'claim', desc: 'Worker 用一条 UPDATE 原子地认领该目标下最早的 queued 任务。', code: "UPDATE tasks SET status='running'\nWHERE sequence = (SELECT sequence FROM tasks\n  WHERE status='queued' AND target IN (...)\n  ORDER BY sequence LIMIT 1) RETURNING ..." },
    { from: 'queued', to: 'cancelled', label: 'task_cancel', bend: 40, lx: -30, desc: '对排队中的任务，取消立即生效。', code: "UPDATE tasks SET\n  status = CASE WHEN status='queued' THEN 'cancelled' ELSE status END,\n  cancel_requested = 1\nWHERE id = ? AND status IN ('queued','running')" },
    { from: 'running', to: 'running', label: 'task_cancel（打标）', desc: '对运行中的任务只设置 cancel_requested=1，状态保持 running。Worker 每 100ms 轮询这个标记。', code: 'const cancellation = setInterval(checkCancellation, 100)' },
    { from: 'running', to: 'succeeded', label: 'exit 0 / end_turn', bend: -10, desc: '正常完成；或者重启恢复时，recoveryArgs + 句柄回查成功（要求目标签名一致）。', code: "tasks.finish(task.id, 'succeeded', result)" },
    { from: 'running', to: 'failed', label: '错误 / 超时 / 超限', desc: '包括 agent timed out、agent output limit exceeded、exited with code N、ACP stopped without completing the turn 等。', code: "status = error instanceof TaskCancelled ? 'cancelled' : 'failed'" },
    { from: 'running', to: 'interrupted', label: 'Worker 重启', desc: '启动时先尝试按句柄回查；回查失败、签名不符或没有配置 recoveryArgs 的 running 任务，统一标记为 interrupted。', code: "// Call at scheduler startup only, after acquiring exclusive ownership.\nUPDATE tasks SET status='interrupted' WHERE status='running'" },
    { from: 'running', to: 'cancelled', label: '取消 + kill', bend: 0, lx: 52, desc: 'Worker 发现取消标记后结束子进程：配置了 stopGraceMs 时先 SIGTERM、宽限期后再 SIGKILL，否则直接 SIGKILL，然后 finish(cancelled)。数据库层约束：只有 cancel_requested=1 才允许迁入 cancelled。', code: "AND (? != 'cancelled' OR cancel_requested = 1)" },
  ],
}
const JOB_SM = {
  mount: 'jobSM', side: 'jobSide', vb: '0 0 860 450', initial: 'staging', simulate: true,
  intro: `<h4>Catalog 作业状态机</h4><p>作业归发起者独占：只有原 principal 能 stage、resume、cancel 或补发 token。其他有授权的身份只能读取<b>已发布</b>的历史。</p><p><code>published</code> 和 <code>conflict</code> 是终态；<code>cancelled</code> 和 <code>failed</code> 会保留检查点，所有者可以重试。</p>`,
  states: [
    { id: 'preparing', x: 20, y: 40, c: 'var(--store)', desc: '该来源已经有发布过的 head，需要先把不可变的基线元数据分批复制到新修订中（只引用已有 blob，不复制内容）。读者在此期间仍看到旧的 head。' },
    { id: 'staging', x: 300, y: 190, c: 'var(--arch)', desc: '接收 producer 的记录帧，并在会话边界写检查点。begin 时如果来源还没有 head，作业直接进入这里。' },
    { id: 'recovering', x: 20, y: 190, c: 'var(--msg)', desc: 'resume 的中间态：校验 token、指纹和 adapter 版本，删除未确认的行和 facts，回到上一个检查点。完成后回到 staging 并签发新 token。' },
    { id: 'paused', x: 300, y: 340, c: 'var(--warn)', desc: 'AbortSignal 中断（例如 MCP 请求取消）后进入此状态。可以 resume；检查点已覆盖完整清单时也可以直接 publish（图中省略这条边）。' },
    { id: 'cancelling', x: 500, y: 340, c: 'var(--ink-3)', desc: '所有者在 producer 仍持有租约时发出 cancel。旧 token 立即作废，挂起的 producer 等待被打断。' },
    { id: 'cancelled', x: 720, y: 340, c: 'var(--ink-3)', term: true, desc: '取消完成，之后不会再写 catalog。检查点保留，所有者可以 resume 重试。' },
    { id: 'failed', x: 470, y: 40, c: 'var(--bad)', term: true, desc: 'producer 抛出非取消、非冲突的错误。保留检查点，可以 resume。' },
    { id: 'published', x: 690, y: 190, c: 'var(--ok)', term: true, desc: 'head.revision 已切换到本作业的修订，completeness 为 complete 或 partial。终态。' },
    { id: 'conflict', x: 690, y: 40, c: 'var(--sec)', term: true, desc: '期间另一个作业发布了新 head（base 不匹配），或来源指纹变化。终态，不会静默 rebase。' },
  ],
  trans: [
    { from: 'preparing', to: 'recovering', label: 'resume (copy)', desc: '所有者带 token 执行 resume，分批复制基线（prepare），然后进入恢复流程。' },
    { from: 'recovering', to: 'staging', label: '恢复完成', desc: '恢复到已确认的 producer position，counts 重置为检查点时的值，签发新的 resume token。', code: "j.state='staging'; j.recovery=null; j.counts={...j.checkpoint_counts}; resume=token(j)" },
    { from: 'staging', to: 'staging', label: 'stage / checkpoint', lx: -46, desc: '消费 conversation / message / conversation-end / failure / missing / checkpoint 帧。单个元数据事务 ≤64 行，事务不跨越 producer 的 await。' },
    { from: 'staging', to: 'paused', label: 'abort', desc: 'producer 运行中收到 AbortSignal，CatalogError(cancelled) 使作业进入 paused。' },
    { from: 'paused', to: 'recovering', label: 'resume', desc: '带 token 恢复。' },
    { from: 'staging', to: 'published', label: 'publish', desc: '要求：清单完整、所有会话已关闭、引用有效；complete 模式下不能有 failure 或 missing。head 切换和状态变更在同一事务内完成。', code: "UPDATE head SET revision=? WHERE id=1\nj.state='published'; j.complete=completeness" },
    { from: 'staging', to: 'cancelling', label: 'cancel (有租约)', desc: '递增 control 计数，清空 resume_hash，并通知等待中的 producer。' },
    { from: 'cancelling', to: 'cancelled', label: 'producer 结算', desc: 'producer 释放锁时把 cancelling 结算为 cancelled；如果只剩 SQL 租约，所有者也可以在这里直接结算。' },
    { from: 'staging', to: 'failed', label: 'producer 错误', desc: '除 forbidden、unsafe_store、storage_failed 以外的错误都会让作业进入 failed。' },
    { from: 'failed', to: 'recovering', label: 'resume', bend: 120, desc: '所有者重试，要求旧租约已释放，且来源指纹、adapter 版本和 base 都没变。' },
    { from: 'cancelled', to: 'recovering', label: 'owner retry', bend: -260, desc: '取消后的作业同样可以由所有者重试。' },
    { from: 'staging', to: 'conflict', label: 'source_conflict', desc: 'head.revision ≠ job.base，说明期间有其他作业发布了新 head，或者来源指纹变化。', code: "if (this.head(db).revision !== j.base) { j.state = 'conflict' }" },
  ],
}
const EXEC_STAGES = [
  { t: '配置解析', s: 'commands.<id>', d: `<p>zod 规则：<code>command</code> 必须是绝对路径；<code>preset</code> 不能与 <code>args/promptMode</code> 同时出现；<code>recoveryArgs</code> 不能和 ACP 一起用；<code>acpAuthMethod</code>、<code>acpMcpServers</code> 只在 ACP 模式下允许。<code>timeoutMs</code> 取值 1–600,000，默认 120,000。</p><pre><code>{ "codex": { "preset": "codex", "command": "/usr/local/bin/codex",
  "cwd": "./workspace", "inheritEnv": ["HOME","PATH"], "timeoutMs": 120000 } }</code></pre>` },
  { t: '环境隔离', s: 'inheritEnv 白名单', d: '<p>子进程的 env 默认是<b>空对象</b>（<code>Object.create(null)</code>），只拷贝白名单里列出的变量，所以 API Key 之类的凭据不会意外泄露给不相干的目标。cwd 相对配置文件所在目录解析。</p>' },
  { t: 'Prompt 传递', s: 'stdin | argument | acp', d: '<ul><li><b>stdin</b>（默认）：写入后关闭 stdin，最稳妥</li><li><b>argument</b>：追加到 args 末尾（可以带 promptFlag 前缀），仍然是 argv 数组，不经过 shell</li><li><b>acp</b>：通过 ndjson 依次调用 <code>initialize</code> → 可选 <code>authenticate</code>（headless）→ <code>session/new</code>（可注入 MCP servers）→ <code>session/prompt</code>，只收集 <code>agent_message_chunk</code> 文本。Agent 发来的 <code>requestPermission</code> 一律返回 cancelled</li></ul>' },
  { t: '运行监控', s: 'timeout · 256KiB · cancel', d: '<p>stdout 和 stderr 一起计入 256 KiB 上限（stderr 只计数，不保存）。超时或超限都会调用 <code>stop()</code>：配置了 <code>stopGraceMs</code> 时先 SIGTERM，宽限期后再 SIGKILL，否则直接 SIGKILL。每 100ms 检查一次取消标记。</p>' },
  { t: '句柄与恢复', s: 'IPC sessionId', d: '<p>配置了 <code>recoveryArgs</code> 的目标会多开一个 IPC 通道。子进程通过 <code>process.send({sessionId})</code> 上报外部会话 ID（格式 <code>[A-Za-z0-9_-]{1,128}</code>），Worker 把它和目标签名一起存入 <code>task_handles</code>。重启后执行 <code>command ...recoveryArgs &lt;handle&gt;</code> 回查结果。</p>' },
  { t: '结果落库', s: 'finish()', d: '<p>结果不超过 256 KiB，状态迁移带条件。ACP 模式下以 <code>end_turn</code> 作为成功信号，收到后主动 SIGTERM 子进程；进程如果在 turn 完成前退出，就记为 failed。</p>' },
]
const STORE_STAGES = [
  { t: '原生来源', s: 'JSONL · SQLite · HTTP', d: '<p>本地文件经 canonical 路径检查后流式读取；SQLite 来源（Hermes、OpenCode、Crush、Cursor）先通过 <code>sqlite-snapshot</code> 生成包含 WAL 的私有快照，再查询，<b>不会触碰原始库</b>。Grok 在线来源只读取已有历史，不创建新会话，也不触发 Bot 运行。</p>' },
  { t: 'parseJsonStream', s: 'bytes → tokens', d: '<p>严格 UTF-8 字节流解析成结构 token：值字符串拆成 start/chunk/end 三段，数字保留原始词素（不做 JS 浮点转换）。会拒绝 BOM、多根、非法转义、未闭合文档等。默认单块 64 KiB、字符串块 16,384 code units、深度 128。</p>' },
  { t: 'cleanJsonTokens', s: '凭据字段脱敏', d: '<p>对整个输入（包括被丢弃的子树）做语法校验，凭据字段名的值替换为 <code>[REDACTED]</code> token；重复键的每一次出现都会处理。<b>正文里的字面字符串不会被当作嵌入文档解析</b>，所以用户粘贴进对话的密钥不会被自动识别，文档对此有明确说明。</p>' },
  { t: 'ChunkStore.put*', s: 'stage → seal', d: '<p>putText 存储 UTF-16LE（保留孤立代理项），putRaw 存储序列化后的 JSON。每个暂存事务最多 16 块，每块最大 64 KiB 并带 SHA-256。raw 另外计算 <code>tokenSha256</code>（<code>archive-json-token-utf16hex-v1</code> 编帧），这样转义方式不同但 token 相同的内容会得到同一个身份。只有完整 EOF 后才 seal，seal 前先同步目录。</p>' },
  { t: 'Catalog stage', s: 'ChunkRef → rows', d: '<p>message 行只保存 blob 引用和元数据（每条 &lt;64 KiB）。会话结束帧声明语义：<code>delta</code> 保留旧顺序并追加新消息；<code>snapshot-retain</code> 按来源顺序排列，旧消息保留并标记为不在最新来源中。消息<b>不会因为从来源里消失而被删除</b>。</p>' },
  { t: 'publish + 查询', s: 'head 切换', d: '<p>发布后，list/records/text/raw/search 都基于签名的 keyset 游标，绑定 scope、操作、查询和修订号，过期或被篡改的游标会被拒绝。文本按 code unit 偏移分页，raw 按字节偏移分页（可能把 UTF-8 字符切开，调用方需要流式解码）。</p>' },
]
const TABLES = [
  { id: 'messages', x: 20, y: 20, c: 'var(--msg)', cols: [['sequence', 'pk'], ['id', 'uniq'], ['conversation'], ['project'], ['sender'], ['recipient'], ['body'], ['operation'], ['request_key'], ['request_body'], ['acknowledged']],
    desc: '所有消息，包括 send 和 reply。sequence 是自增主键，用来做稳定的游标排序。',
    notes: ['UNIQUE(sender, operation, request_key)：幂等键', 'request_body = JSON([project, recipient, body, parentId])，用于判断重试内容是否一致', 'INDEX mailbox(recipient, project, acknowledged, sequence)', 'body ≤64 KiB，key ≤256 字节'] },
  { id: 'memory', x: 250, y: 20, c: 'var(--store)', cols: [['project', 'pk'], ['key', 'pk'], ['value'], ['author'], ['version']],
    desc: '共享项目记忆，按 (project, key) 唯一。',
    notes: ['author 由服务端写入 principal，客户端无法伪造', 'version 单调递增，用于 CAS：0 表示创建，N 表示更新', 'memory_list 以 key 作为游标，按字典序分页'] },
  { id: 'route_overrides', x: 250, y: 200, c: 'var(--sec)', cols: [['project', 'pk'], ['principal', 'pk'], ['target'], ['version']],
    desc: 'harness_switch 写入的身份级默认目标，优先级高于配置文件里的 routes。',
    notes: ['target 为 NULL 表示回落到配置路由', '同样按 version 做 CAS', 'v4 迁移新增，附带两个 route.set 审计触发器'] },
  { id: 'tasks', x: 480, y: 20, c: 'var(--task)', cols: [['sequence', 'pk'], ['id', 'uniq'], ['requester'], ['project'], ['target'], ['prompt'], ['request_key'], ['status'], ['result'], ['cancel_requested']],
    desc: '委派任务。status 带 CHECK 约束，只能取 6 个枚举值之一。',
    notes: ['UNIQUE(requester, request_key)', 'INDEX task_claim(status, target, sequence)', 'cancel_requested 列通过 ALTER TABLE 补加（兼容旧库）', 'result ≤256 KiB'] },
  { id: 'task_handles', x: 480, y: 270, c: 'var(--task)', cols: [['task_id', 'pk'], ['handle'], ['target_signature']],
    desc: '外部会话句柄，用于崩溃后回查任务结果。',
    notes: ['task_id REFERENCES tasks(id)', 'target_signature = sha256(command, cwd, args, recoveryArgs, promptMode, promptFlag, env)', '配置一旦变化，签名就对不上，旧句柄不会被用于回查'] },
  { id: 'audit', x: 20, y: 300, c: 'var(--ink-3)', cols: [['sequence', 'pk'], ['occurred_at'], ['actor'], ['project'], ['operation'], ['object_id'], ['outcome']],
    desc: '只追加的审计日志，完全由触发器写入。',
    notes: ['occurred_at 用 strftime 生成毫秒精度的 ISO 时间', 'operation 取值：message.send / message.reply / message.acknowledge / memory.put / task.* / route.set', '不记录正文、prompt 或凭据', '通过 audit <cfg> [after] 分页读取'] },
]
const T = (n, g, r, d, i) => ({ n, g, r, d, i })
const TOOLS = [
  T('targets_list', 'core', 1, '列出项目内可见的目标身份及其 canDelegate 能力', 'project'),
  T('harness_current', 'core', 1, '读取本身份在项目中的当前默认目标（覆盖 / 配置）', 'project'),
  T('harness_switch', 'core', 0, '切换默认目标，null 表示恢复配置；带 expectedVersion', 'project, target|null, expectedVersion'),
  T('send_message', 'core', 0, '向收件箱投递消息；用同一个 key 重试', 'project, recipient?, body, key'),
  T('inbox_list', 'core', 1, '分页读取未确认的消息', 'project, limit?≤100, cursor?'),
  T('reply', 'core', 0, '在原会话中回复收到的消息', 'id, body, key'),
  T('acknowledge', 'core', 0, '确认消息，使其离开未读收件箱', 'id'),
  T('memory_get', 'core', 1, '按 key 读取共享记忆', 'project, key'),
  T('memory_list', 'core', 1, '按 key 顺序分页列出记忆', 'project, limit?, cursor?'),
  T('memory_put', 'core', 0, '写入记忆：0 表示创建，当前版本号表示更新', 'project, key, value, expectedVersion'),
  T('delegate_task', 'core', 0, '向可执行目标提交任务', 'project, target?, prompt, key'),
  T('task_get', 'core', 1, '读取自己提交的任务的状态和结果', 'id'),
  T('task_cancel', 'core', 0, '取消排队中的任务，或请求取消运行中的任务', 'id'),
  T('export_sources', 'v1', 1, '列出已配置的导出来源（不暴露路径和凭据）', 'project'),
  T('export_run', 'v1', 0, '导出一页（≤10 个文件或会话）；每页都要检查 errors', 'project, source, limit?, cursor?, textOnly?'),
  T('archive_list', 'v1', 1, '离线列出已导出的会话', 'project, source, limit?, cursor?'),
  T('archive_read', 'v1', 1, '分页读取会话文本（上限 256 KiB）', 'project, source, id, limit?, cursor?'),
  T('archive_search', 'v1', 1, '离线、区分大小写的子串搜索', 'project, source, query, ...'),
  T('export_v2_sources', 'v2', 1, '列出 v2 producer 支持的来源及其验证限制', 'project, limit?, cursor?'),
  T('export_v2_run', 'v2', 0, '导出一页到 v2 Catalog，返回 job 和 resume token', 'project, source, limit?≤10, job?, token?'),
  T('export_v2_convert', 'v2', 0, '把已有 v1 归档转换为 v2（不修改原文件）', 'project, source, limit?, job?, token?'),
  T('archive_v2_project', 'v2', 0, '生成当前已发布修订的可移植快照', 'project, source, job'),
  T('archive_v2_list', 'v2', 1, '离线列出已发布的会话', 'project, source, cursor?, limit?, maxBytes?'),
  T('archive_v2_records', 'v2', 1, '分页读取消息元数据（含内容和 raw 引用）', 'project, source, conversation, ...'),
  T('archive_v2_text', 'v2', 1, '按 code unit 偏移读取消息文本片段', 'project, source, conversation, message, cursor?'),
  T('archive_v2_raw', 'v2', 1, '以 base64 读取 raw JSON 字节片段', 'project, source, conversation, message?, cursor?'),
  T('archive_v2_attachment', 'v2', 1, '读取已校验附件的一页 base64 数据', 'project, source, conversation, message, index, cursor?'),
  T('archive_v2_search', 'v2', 1, '精确的 UTF-16 搜索，零命中的页也可能推进游标', 'project, source, text, scanBudgetBytes?, ...'),
  T('archive_v2_status', 'v2', 1, '读取自己的作业状态', 'project, source, job'),
  T('archive_v2_facts', 'v2', 1, '分页读取作业的 failure / missing facts', 'project, source, job, kind, ...'),
  T('archive_v2_cancel', 'v2', 0, '取消自己的 v2 作业', 'project, source, job'),
  T('archive_v2_resume_token', 'v2', 0, '补发丢失的 resume token', 'project, source, job'),
]
const TG = { core: ['核心通信', 'var(--msg)'], v1: ['归档 v1', 'var(--warn)'], v2: ['归档 v2', 'var(--arch)'] }
const PROCS = [
  { id: 'mcp-a', x: 30, y: 30, t: 'mcp cfg claude', s: 'Claude Code 拉起', c: 'var(--msg)', cmd: 'node src/cli.ts mcp ./bridge.json claude', d: '每个 MCP 客户端各拉起一个进程，身份固定为 claude。进程只在客户端连接期间存在，断开时关闭数据库连接。' },
  { id: 'mcp-b', x: 230, y: 30, t: 'mcp cfg codex', s: 'Codex 拉起', c: 'var(--msg)', cmd: 'node src/cli.ts mcp ./bridge.json codex', d: '另一个身份的独立进程。两个进程通过同一个 SQLite 交换消息，不需要任何网络通信。' },
  { id: 'serve', x: 430, y: 30, t: 'serve cfg', s: 'HTTP :8870 /mcp', c: 'var(--sec)', cmd: 'BRIDGE_CLAUDE_TOKEN=… node src/cli.ts serve ./bridge.json', d: '常驻 HTTP 服务：提供 /mcp（Bearer 或 OAuth）、/webhooks/:name，以及 OAuth 元数据端点。远程使用时在前面加 TLS 反向代理。' },
  { id: 'tg', x: 630, y: 30, t: 'telegram cfg', s: '每秒 tick', c: 'var(--msg)', cmd: 'TG_TOKEN=… node src/cli.ts telegram ./bridge.json [--once]', d: 'Telegram 轮询进程。Bot token 必须符合 \\d+:[A-Za-z0-9_-]+ 格式；目标必须属于该项目，且不能是 Telegram 身份自己。' },
  { id: 'worker', x: 130, y: 250, t: 'worker cfg', s: '独占锁 · 循环认领', c: 'var(--task)', cmd: 'node src/cli.ts worker ./bridge.json [--once]', d: '任务执行器，每个数据库最多一个（锁文件为 bridge.sqlite.worker-lock.sqlite）。--once 只处理一个任务就退出，适合由 cron 或 CI 触发。' },
  { id: 'cli', x: 330, y: 250, t: 'call / tools', s: '一次性', c: 'var(--ink-3)', cmd: 'node src/cli.ts call ./bridge.json owner export_run \'{"project":"demo","source":"pi-work"}\'', d: '短命进程：调用一次工具，输出 JSON 后退出。适合脚本、CI，以及长时间运行的导出任务。' },
  { id: 'audit', x: 530, y: 250, t: 'audit cfg [after]', s: '审计读取', c: 'var(--ink-3)', cmd: 'node src/cli.ts audit ./bridge.json 0', d: '只读命令，从指定 sequence 之后开始，最多输出 100 条审计记录。' },
]
