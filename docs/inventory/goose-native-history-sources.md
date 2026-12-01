# Goose 第一方原生历史来源调查（只读静态）

本文件是实现前固定来源调查，文中“建议/pending”记录调查当时状态，不能当作
已交付覆盖。后续实施与实际验证以 EXPORT_COVERAGE 和 Goose 实施计划为准。
当前计划覆盖显式选择的三种格式，默认 sqlite；不会调用原生迁移型 API。

## 结论与范围

Goose 的正确 export-only 来源是第一方 Session JSON（完整 conversation 数组），其次是显式授权的 sessions/sessions.db 快照；不是 messaging、worker、运行中 agent、ACP 回放或 provider API。原生 CLI `goose session export --session-id ID --format json` 确实存在，但不可视为严格只读：SessionManager 首次取 pool 会 mkdir/chmod、create-if-missing、启用 WAL、执行迁移和可能导入 legacy JSONL。本调查没有运行 Goose、模型、工具调用、迁移或用户历史读取，没有读取设置、凭据或 auth，也没有修改项目。

调查目标上下文为 `/private/tmp/bridge-anything-export-scope`，输出仅置于 `/private/tmp`。未来读取本机数据必须由 operator 显式选择/授权精确 root 或精确导出文件；不可自行扫描 home、settings/config/auth，也不可为了寻找 root 而读取配置。最保守的首个支持边界是 operator 已自行导出的单个 `.json` 文件；native CLI 执行只能作为用户自行选择的有副作用导出流程。

## 固定来源与仓库迁移

访问 `https://api.github.com/repos/block/goose` 和 `/commits/main` 均返回 Moved Permanently，repository ID 846698999；GitHub repository search 解析同一 ID 为公开第一方 `aaif-goose/goose`。connector 拒绝 `/repositories/846698999` 路径，因此使用解析后的 owner/name，无 clone。

固定 commit: `d7c357e31ae53d389abecc2b1204c61bcfab8dbf`，2026-11-30T20:28:31Z，Git tree `4265f60016b7c224b6854f8409b78feb9a607d61`，GitHub verification verified=true。永久入口：https://github.com/aaif-goose/goose/commit/d7c357e31ae53d389abecc2b1204c61bcfab8dbf 。全部下载文件的不可变 blob SHA 和 commit URL 存于 `/private/tmp/goose-source/provenance.json`；源文件在同目录按原路径保存。以下行号均对该固定 commit。

关键不可变代码：

- [Session manager / schema / serializer](https://github.com/aaif-goose/goose/blob/d7c357e31ae53d389abecc2b1204c61bcfab8dbf/crates/goose/src/session/session_manager.rs) blob `f3ae63634144b8198c3e6c3535acbd2ebef22d1b`。
- [CLI export](https://github.com/aaif-goose/goose/blob/d7c357e31ae53d389abecc2b1204c61bcfab8dbf/crates/goose-cli/src/commands/session.rs#L293) blob `40ec2e3c72e605c9fa5e045219d90db085af0658`。
- [Paths](https://github.com/aaif-goose/goose/blob/d7c357e31ae53d389abecc2b1204c61bcfab8dbf/crates/goose/src/config/paths.rs) blob `f7b0646c3b5de70b529db4e469f8d385358dd8cc`。
- [Message model](https://github.com/aaif-goose/goose/blob/d7c357e31ae53d389abecc2b1204c61bcfab8dbf/crates/oi-kit-provider-types/src/conversation/message.rs) blob `2fc51d22a28a32064a19d00912ccb26616dfb2c3`。
- [Conversation tuple struct](https://github.com/aaif-goose/goose/blob/d7c357e31ae53d389abecc2b1204c61bcfab8dbf/crates/oi-kit-provider-types/src/conversation.rs#L15) blob `e3d06d341a9ddfa5635378c86d971abe16645bef`。
- [Legacy loader and fixture](https://github.com/aaif-goose/goose/blob/d7c357e31ae53d389abecc2b1204c61bcfab8dbf/crates/goose/src/session/legacy.rs) blob `0d90d4fa68ee050998336941b58067c7c4827d63`。

## Root 与文件布局

Paths::data_dir 使用 etcetera choose_app_strategy（Block/Block/goose）；绝对路径的 `GOOSE_PATH_ROOT` 会覆盖为 `<root>/data`，相对路径/空值不接受（paths.rs 6–62）。SessionStorage::new 将 `sessions` 拼到 data_dir，数据库名常量为 `sessions.db`（session_manager.rs 38–40, 1110）。Paths 本身只计算路径，未 mkdir。

第一方文档 `documentation/docs/guides/logs.md` 13, 32–49 写 Unix-like `~/.local/share/goose/sessions/sessions.db`，Windows `%APPDATA%\\Block\\goose\\data\\sessions\\sessions.db`；Desktop 和 CLI 共用历史库，Desktop operational logs 路径不是聊天来源。源码留有 macOS `~/Library/Application Support/Block/goose/` 示例注释，实际平台策略未运行验证；因此不要将该注释当 macOS 唯一 root。operator 应显式选 root，禁止自动扩读。

v1.10.0 以前：同一 sessions 目录内 `<session-name>.jsonl`。第一行 Session metadata，后续每行 Message；legacy list 只匹配扩展名 jsonl，load 用文件 stem 强制 Session ID。空/超过 50 MiB 文件拒绝；metadata 缺 id/created_at/updated_at/extension_data/message_count/working_dir 会补齐；description 空白归一；flat token fields 嵌套兼容。后续坏 JSON/坏消息会被第一方 loader 忽略，行读取失败则终止；严格解析器宜报告坏行而非悄悄声明完整。文件创建时间不可用时尝试 `%Y%m%d_%H%M%S` 本地时区；再退到 mtime。legacy JSONL 不等于当前 native JSON export。

## 原生导出形状与 API

CLI handler 293–333 先 get_session(id,true)，然后 JSON=`serde_json::to_string_pretty(Session)`，YAML=serde_yaml，Markdown=conversation.user_visible_messages()，HTML=export_session_to_html(Session)。无 output 时 stdout，有 output 时 fs::write。CLI docs 有 `goose session export --session-id 20251108_4 --format json`；未执行此命令。

SessionManager::export_session → SessionStorage::export_session（2848–2851）同样 get_session(id,true) 然后 JSON 序列化。Session 83–125 使用 snake_case Rust 字段名（未整体 rename）：id, working_dir, name（反序列化 alias description）, user_set_name, session_type, created_at, updated_at, extension_data, usage, accumulated_usage, accumulated_cost, schedule_id, recipe, user_recipe_values, conversation, message_count, last_message_at, provider_name, model_config, goose_mode, archived_at, project_id, parent_session_id, last_message_snippet, system_prompt_override, system_prompt_extras, container。包含可能敏感的 prompts/settings/recipe values，历史读取权限不代表可将其传到外部。

Conversation 是 tuple struct `Conversation(Vec<Message>)`，序列化为数组而非 `{messages:[]}`。Message（999–1006）为 camelCase：`id` 可空、`role`、`created` i64、`content` 有序数组、`metadata`。Session 时间为 UTC DateTime JSON 字符串；Message.created 为整数 epoch（正常写入秒；schema migration 有毫秒兼容阈值 10,000,000,000，不应直接假定所有旧库已规范）。JSON export 应按 conversation 数组顺序保留，不能按 timestamp 再排或按 id 去重。

HTML exporter 将完整 Session JSON base64 内嵌到 HTML 模板，非独立新历史模型。Markdown 是 user-visible projection，有格式化/复杂值与字符串截断策略，不能作为无损 parser fixture。JSON 最适合保留原始 parts 与 metadata。

## SQLite schema / ordering / IDs

当前 schema_version=18（manager 38），schema 创建代码 1145 起：

```sql
sessions(id TEXT PRIMARY KEY, name TEXT, description TEXT, user_set_name BOOLEAN,
 session_type TEXT, working_dir TEXT, created_at TIMESTAMP, updated_at TIMESTAMP,
 extension_data TEXT, total_tokens INTEGER, input_tokens INTEGER, output_tokens INTEGER,
 cache_read_tokens INTEGER, cache_write_tokens INTEGER,
 accumulated_total_tokens INTEGER, accumulated_input_tokens INTEGER, accumulated_output_tokens INTEGER,
 accumulated_cache_read_tokens INTEGER, accumulated_cache_write_tokens INTEGER,
 accumulated_cost REAL, schedule_id TEXT, recipe_json TEXT, user_recipe_values_json TEXT,
 provider_name TEXT, model_config_json TEXT, goose_mode TEXT, archived_at TIMESTAMP,
 project_id TEXT, parent_session_id TEXT, system_prompt_override TEXT,
 system_prompt_extras_json TEXT, container_id TEXT)
messages(id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT,
 session_id TEXT REFERENCES sessions(id), role TEXT, content_json TEXT,
 created_timestamp INTEGER, timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 tokens INTEGER, metadata_json TEXT)
```

另有 usage_ledger（独立计费包括 is_compaction）、session_tags，以及 migration 历史中的 threads/thread_messages。不能将其它表任意当聊天入口；本次只验证 Session exporter 的 messages 路径，未完整分析 threads 使用。

get_conversation（2185–2220）的精确读取是：

```sql
SELECT role, content_json, created_timestamp, metadata_json, message_id
FROM messages WHERE session_id = ? ORDER BY created_timestamp, id;
```

`id` 是 SQLite 插入序、`message_id` 是可空逻辑 ID，两者不能混用。role 只有 user/assistant 会被第一方加载，其他值跳过；content_json 解为原始 parts 数组；metadata_json 缺失/坏 JSON 时默认 metadata；Message.id 从 message_id 补入。严格原样导出应保留并报告未知 role/坏 metadata，不静默损失。

Session ID 默认是 UTC today `%Y%m%d` 加当天递增 count，支持显式 ID（1860 起）；必须当 opaque string，不从 ID 推断准确时间/顺序。消息 ID 缺失写入时生成 `msg_<session_id>_<uuid-v4>`。add_message 将 created 限制为不小于当前 session MAX(created_timestamp)，解决先构造后追加导致逆序问题。replace_conversation 删除并重插，SQLite row id 不可作为跨快照稳定消息 ID。列表排序是 activity timestamp DESC 再 Session ID DESC，并存在 hidden/archived/type 筛选；不能把默认 UI 列表等同全部数据库内容。

## Parts、工具与媒体

MessageContentBlock（message.rs 318）tag=`type`, rename_all camelCase：text, image, document, toolRequest, toolResponse, toolConfirmationRequest, actionRequired, thinking, redactedThinking, systemNotification, error。必须保留数组顺序、未知 parts 的原始 JSON 和 metadata。

工具不是顶层 role=tool：toolRequest / toolResponse 位于 Message.content 中，request/response 的 `id` 是工具配对 key，与 Message.id 不同。request 有 toolCall、可选 metadata、`_meta`；toolCall 通过 tool_result_serde 表示 `{status:"success",value:{name,arguments,...}}` 或 `{status:"error",error:...}`。response 为 toolResult 同类 envelope，成功值为 MCP CallToolResult（content、isError 等），可包含 text/image/resource/resource_link/其它 MCP blocks。不得执行、批准、重放或解引用这些工具记录。

image 使用 rmcp::model::ImageContent；document 自有结构为 data:string, mimeType:string, name?:string（292 起）。实际媒体数据可能内嵌 base64，工具结果也可能有资源文本、blob、URI。仅保存引用与原始 payload，不自动读取任何关联本地路径或发网络请求；本次未验证外部媒体文件布局，也未获得含真实媒体的原生导出 fixture。Message deserializer 会迁移旧 reasoning 到 thinking 并清理 Unicode Tags（text 和工具结果），所以直接 JSON 字节保留与第一方反序列化后再导出并非逐字等价。

## Compaction / visibility

metadata 使用 camelCase：userVisible、agentVisible（默认均 true）；另有 inference、outputTokenLimitReached、steer、turnContext、compactionSummary、hideResponse、usage、operationLogs、operations。agentVisible=false 不等于用户消息已删除；userVisible=false 也不等于记录无历史意义。export JSON 包含整个 conversation，不只 user-visible projection。

固定 revision 的 compaction/layout.rs（blob `4c1bce53e90cfaaf8deceb3820a384dc68597251`）55 起 clone 所有旧消息，标记 agent invisible，然后追加 summary+continuation、可能 reissued prompt 与 turn context；当前设计保留旧历史并改变可见性。不要机械删除 agent-invisible 记录、把 summary 当原始用户正文、或把 reissued prompt 当新用户输入。save/replace conversation 会重写 messages（manager 2268 起）。不同版本、其它操作仍可能丢弃/缩减内容；本调查不证明所有历史完整可恢复。

## 严格只读副作用边界

manager 1088–1140：create_pool 会 create_dir_all(parent)，Unix chmod 0700，create_if_missing(true)，foreign_keys(true)，journal_mode(WAL)，connect_lazy；pool 首次 await 查 schema_version 后 run_migrations（BEGIN IMMEDIATE、ALTER/UPDATE、commit）或 create_schema 并 import_legacy。即使 get/list/export 都可能走该路径。仅 SessionStorage::new 是惰性的，但不能因此声称 export 安全只读。

推荐 importer 只接受 operator 提供的已导出 JSON；后续 SQLite 支持应对获授权的离线一致性快照以真正只读连接读取，预检 schema_version 和必要列，不调用 Goose SessionManager、不创建目录、不迁移。不完整 live DB 仅拷贝 .db 可能漏 WAL；不能用 immutable=1 忽略仍有未 checkpoint WAL 的活动库来宣称完整。快照取得与 WAL 一致性本次未运行测试；应保持 pending，不能宣称已实现 SQLite 支持。

## 可复用的第一方真实测试 fixture 与 provenance

这里“真实 fixture”指仓库实际存在的第一方单元测试常量，不是用户真实聊天、不是本研究生成的猜测 schema，也不是现场运行 native exporter 捕获；没有声称找到生产用户 native-export capture。

1. 当前 native Session JSON fixture：manager.rs `test_import_session_drops_approval_state` 5328–5412 的 `SHARED_JSON`，已逐字提取（只添加末尾换行）到 `/private/tmp/goose-source/native-session-first-party-fixture.json`。源 blob `f3ae63634144b8198c3e6c3535acbd2ebef22d1b`。5 messages、types text/toolRequest/actionRequired，含 tool approval metadata。SHA256 `2946ebfa7d325a94ed28b1ea531597d3437d2667952ba272a15a1cd5a80a1b8f`。适合作最小 native parser input：读取顶层 id/name/working_dir，conversation 数组，保留 role/created/metadata/parts，以及两个 request IDs approved/answered。fixture 的 shell 字符串是 inert 数据，未执行。native import 会删除 approval state，因此不得调用 import_session 来“只读解析”。
2. Legacy JSONL fixture：legacy.rs `test_load_legacy_session_without_metadata` 的 `legacy_content`，逐字提取至 `/private/tmp/goose-source/legacy-first-party-fixture.jsonl`；源 blob `0d90d4fa68ee050998336941b58067c7c4827d63`。第一行 metadata 后 msg1/user/Hello、msg2/assistant/Hi there；SHA256 `844d932d04bacc2b7c4a892f8024654a02892f77c4cebd403816949401cfa91f`。这覆盖 legacy metadata 缺省兼容，不证明当前 native serializer 所有字段。
3. manager.rs 5145 起 `test_export_import_roundtrip` 是原生 exporter 第一方测试，创建 Session、两条消息再 export/import，验证 count/content 等；本次仅静态阅读，没有运行 Rust 单测。旧平铺 fields fixture 在 5513 起，有 description/token fields，可用于后续兼容测试但未额外抽取。

本次只运行 Python 标准库提取/JSON 解析与计数，输出 native_fixture_messages=5、native_types=[actionRequired,text,toolRequest]、legacy_messages=2，并得到上述 hash。未写业务 parser、未集成 bridge-anything、未运行任何项目检查或 native exporter。第一方 fixture 尚未覆盖 toolResponse、媒体、compaction、SQLite 跨 schema 版本与 WAL 快照；这些是明确 pending，不应以当前 fixture 推断验证通过。

## 建议注册口径

若登记 capability：`goose` = native-history/export-only，优先 operator-supplied first-party Session JSON；legacy JSONL 需显式 format/version；SQLite 暂标 source-confirmed / parser-and-snapshot-validation-pending。执行能力、消息发送、配置访问、modelcalls 与 worker 均不在范围。可读权限只限显式选中的 artifact/root，不扩展到它引用的路径、credentials 或配置。
