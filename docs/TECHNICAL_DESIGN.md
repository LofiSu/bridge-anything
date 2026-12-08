# Bridge Anything 技术方案

> Bridge Anything 让你电脑上的各种 AI Agent（Claude Code、Codex、Pi、Hermes……）能互相发消息、互相派活、共用一块记事板，还能把它们各自的聊天历史统一导出，离线查找。

这份文档讲三件事：它要解决什么问题，内部怎么搭起来，每个环节为什么这样设计。读完应该能回答：一条消息从 Claude 发出后，怎么到了 Codex 手里？派出去的任务半路崩溃会怎样？聊天历史是怎么导出来的？

**目录**

1. [为什么要做这个](#1-为什么要做这个)
2. [先认识几个词](#2-先认识几个词)
3. [整体长什么样](#3-整体长什么样)
4. [一条消息是怎么送到的](#4-一条消息是怎么送到的)
5. [一个任务是怎么被执行的](#5-一个任务是怎么被执行的)
6. [消息该发给谁：路由规则](#6-消息该发给谁路由规则)
7. [重复提交、同时修改怎么办](#7-重复提交同时修改怎么办)
8. [外部系统怎么接进来](#8-外部系统怎么接进来)
9. [安全：谁能做什么](#9-安全谁能做什么)
10. [数据存在哪](#10-数据存在哪)
11. [历史导出与归档](#11-历史导出与归档)
12. [要启动哪些进程](#12-要启动哪些进程)
13. [分几步交付、怎么验收](#13-分几步交付怎么验收)
14. [现在做到哪了](#14-现在做到哪了)

---

## 1. 为什么要做这个

一台开发机上常常同时跑着好几个 AI Agent：Claude Code 写功能，Codex 做代码审查，Hermes 跑长任务。可它们彼此之间没法直接沟通：

- Claude 写完一个功能，想让 Codex 审一下，现在只能手动把内容复制过去。
- 一个长任务跑完了，想通知另一个 Agent 接着干，只能自己写个一次性脚本。
- 想翻出三个月前某个 Agent 里的一段讨论。每家把聊天记录存在不同的地方，格式也各不相同，只能一个个目录去翻。

Bridge Anything 夹在这些 Agent 中间，提供四种能力：

| 能力 | 打个比方 | Agent 用到的工具 |
|---|---|---|
| **通信** | 邮局：信先存进对方的信箱，对方有空再来取；取走之后回个“已收到” | `send_message`、`inbox_list`、`reply`、`acknowledge` |
| **委派** | 派单：把一件活交给能干的 Agent，后台有专人盯着执行，干完把结果填回单子上 | `delegate_task`、`task_get`、`task_cancel` |
| **记忆** | 共享白板：同一个项目里的 Agent 都能看、都能改，改之前要确认没人刚改过 | `memory_get`、`memory_put`、`memory_list` |
| **导出** | 档案馆：把各家散落的聊天记录收进来，统一格式，以后不联网也能查 | `export_*`、`archive_*` |

设计上遵守几条原则：

- **自己的机器就能跑。** 开源（Apache-2.0），单机运行，不依赖任何云服务。用 TypeScript 写，运行在 Node.js 22 上，数据存在一个 SQLite 文件里。
- **一套逻辑，多个入口。** 命令行、MCP（stdio 和 HTTP 两种方式）走的是同一套代码，不会出现“命令行能做、MCP 做不了”的情况。
- **能力逐个登记、逐个验证。** 每个 Agent 支持什么单独记录，并写明测试过的版本。能发消息不代表能导出，能导出也不代表能被派活。
- **没实测过就写“未验证”。** 平台账号、版本环境都以真实运行的结果为准。

---

## 2. 先认识几个词

后文常用的几个词：

| 词 | 意思 |
|---|---|
| **身份**（principal） | 一个 Agent 在 Bridge 里的名字，比如 `claude`、`codex`。由管理员在配置文件里写好，**Agent 自己改不了**。 |
| **项目**（project） | 一个协作范围，比如 `demo`。只有被分到同一个项目的身份，才能互相看见、互相发消息。 |
| **授权表**（grants） | 配置文件里“哪个身份属于哪些项目”的一张表。所有权限判断都只看它。 |
| **目标**（target） | 消息或任务要送去的那个身份。 |
| **MCP** | AI Agent 调用外部工具的一种通用协议。对 Agent 来说，Bridge 就是一组 MCP 工具。 |
| **Worker** | 在后台专门执行任务的进程：它把排队的任务领走，调用目标 Agent，再把结果写回去。 |
| **重试键**（key） | 每次写操作都要带的一个编号。同一个编号重复提交，只算一次。 |
| **归档** | 导出之后保存在本地的聊天历史，不联网也能查。 |

一个最小的配置文件长这样：

```json
{
  "database": "./bridge.sqlite",
  "grants": { "claude": ["demo"], "codex": ["demo"] }
}
```

意思是：数据存在 `bridge.sqlite`，有 `claude` 和 `codex` 两个身份，它们都属于 `demo` 项目，所以可以互相通信。

---

## 3. 整体长什么样

```mermaid
flowchart TB
  subgraph callers["① 谁在用"]
    direction TB
    A1["Claude Code / Codex<br/>Pi / Hermes …"]
    A2["管理员 / 脚本"]
    A3["Telegram 群里的人"]
    A4["外部系统<br/>CI、告警等"]
  end
  subgraph entry["② 从哪进来：在这里确定“你是谁”"]
    direction TB
    E1["stdio MCP<br/>每个 Agent 一个子进程"]
    E2["HTTP /mcp<br/>令牌或 OAuth"]
    E3["命令行<br/>call / tools"]
    E4["Webhook<br/>HMAC 签名"]
    E5["Telegram<br/>每秒轮询"]
  end
  subgraph core["③ 核心：同一套逻辑"]
    direction LR
    M["MCP 工具层<br/>检查参数格式"] --> B["Bridge 核心<br/>权限 · 路由 · 投递 · 记忆"] --> T["任务队列"]
  end
  DB[("④ bridge.sqlite<br/>消息 · 任务 · 记忆 · 审计")]
  subgraph exec["⑤ 谁来干活"]
    direction LR
    W["Worker 进程"] --> AD["执行适配器<br/>命令行预设 / ACP / API"] --> TA["被派活的 Agent"]
  end
  subgraph archive["⑥ 历史导出与归档：独立的一套"]
    direction LR
    S["各家的聊天历史<br/>本地文件 / grok.com"] --> X["导出服务<br/>v1 / v2"] --> R[("归档目录<br/>archive/")]
  end
  callers --> entry
  entry -->|"身份确定后进入"| core
  core <-->|"每个操作一次事务"| DB
  exec <-->|"领任务、写结果"| DB
  core -->|"导出、查询归档"| archive
```

从上往下一层层看：

1. **谁在用。** 最主要的用户是各种 MCP 客户端 Agent。另外还有管理员（写配置、跑命令）、Telegram 群里的人和外部系统（比如 CI 跑挂了想通知某个 Agent）。
2. **从哪进来。** 五种接入方式都在这一层确定“你是谁”，之后不再改变。stdio 方式下，身份写在启动命令里；HTTP 方式下，由令牌查出身份；Webhook 和 Telegram 各自在配置里绑定了一个固定身份。stdio、HTTP 和命令行会经过 MCP 工具层；Webhook 和 Telegram 不经过它，直接调用核心。
3. **核心。** MCP 工具层负责检查参数格式，然后交给 Bridge 核心。核心负责具体的判断：你有没有权限、消息该发给谁、记忆能不能改；它也负责把任务放进队列。
4. **数据存在哪。** 消息、任务、记忆、审计日志都在同一个 SQLite 文件里。核心的每一步操作都是一次数据库事务，函数返回时，数据已经写进磁盘了。
5. **谁来干活。** Worker 是一个独立的后台进程，从队列里领任务，按配置启动目标 Agent，再把结果写回去。
6. **历史导出与归档。** 这是一套相对独立的子系统：读取各家的聊天历史，存进单独的归档目录，供以后离线查询。

读图时注意三点：

- **身份在入口就定死了。** 往下走的任何一个工具，参数里都没有“我是谁”这个字段，想冒充别人也没有地方填。
- **核心很快，慢活都放在边上。** 核心的每个操作都只是一次很短的数据库读写。耗时的事情（执行 Agent、轮询 Telegram、读取历史）都在独立进程里做，所以慢任务不会卡住收发消息。
- **两套数据互不干扰。** 导出服务从不写 `bridge.sqlite`，通信核心也从不碰归档目录。两边唯一共用的是授权表。

---

## 4. 一条消息是怎么送到的

假设 Claude 要请 Codex 审一段代码。两个 Agent 各自通过 stdio 拉起了一个 Bridge 进程。这两个进程不直接通信，只通过同一个 SQLite 文件交换数据。

```mermaid
sequenceDiagram
  autonumber
  participant C as Claude Code
  participant BC as Bridge 进程<br/>身份 claude
  participant DB as bridge.sqlite
  participant BX as Bridge 进程<br/>身份 codex
  participant X as Codex

  C->>BC: send_message 收件人 codex，正文，key = review-1
  BC->>BC: 查授权表：claude 和 codex 都在 demo 项目吗？
  BC->>DB: 写入消息（同一个 key 只会写一次）
  DB-->>BC: 消息 ID
  BC-->>C: 已存入 codex 的信箱
  Note over C,X: 这时 Codex 可能还在忙别的，信会一直留在信箱里

  X->>BX: inbox_list：有新信吗？
  BX->>DB: 查 codex 在 demo 项目里的未读消息
  DB-->>BX: 1 条
  BX-->>X: 消息内容
  X->>BX: reply 回复这条消息
  BX->>DB: 写入回复，会话 ID 沿用原来的，收件人是 claude
  X->>BX: acknowledge 确认已读
  BX->>DB: 把这条消息标记为已读
```

几个要点：

- **先存下来，再说“送到了”。** `send_message` 返回时，消息已经写进数据库。哪怕下一秒所有进程都退出了，消息也不会丢。
- **至少收到一次。** 收件人在确认已读之前，每次 `inbox_list` 都能看到这条消息。所以收件人要用消息 ID 判断这条消息是否处理过。
- **回复会挂在原来的会话上。** `reply` 会沿用原消息的会话 ID，收件人自动设为原发件人。而且只有原消息的收件人才能回复它。
- **翻页不会漏，也不会重复。** 每条消息有一个自增序号，翻页时按序号往后读。翻页期间有新消息进来，也不会打乱顺序。
- **每一步都有审计记录。** 写消息、确认已读这些操作，会由数据库触发器在同一个事务里记一笔审计日志（谁、对哪条消息、做了什么），不记录正文。

---

## 5. 一个任务是怎么被执行的

### 5.1 完整流程

```mermaid
sequenceDiagram
  autonumber
  participant C as 发起方 Agent
  participant B as Bridge
  participant DB as bridge.sqlite
  participant W as Worker
  participant T as 目标 Agent<br/>例如 codex 命令行

  C->>B: delegate_task 目标 codex，任务描述，key
  B->>B: 检查权限，再看 codex 能不能接活
  B->>DB: 新建任务，状态 queued 排队中
  B-->>C: 任务 ID

  loop 每 0.5 秒看一次
    W->>DB: 有排队的任务吗？有就领走，状态改成 running
  end
  W->>T: 按配置启动 codex，固定参数，不经过 shell
  Note over W,T: 任务描述通过标准输入、命令行参数或 ACP 协议传进去
  T-->>W: 输出结果
  W->>DB: 写回结果，状态改成 succeeded 或 failed

  C->>B: task_get 任务 ID
  B->>DB: 读取任务
  B-->>C: 当前状态 + 结果
```

“领任务”只用一条数据库语句完成：找出最早排队的任务，同时把它改成 running。这一步是原子的，不需要额外加锁。

### 5.2 任务会经历哪些状态

```mermaid
stateDiagram-v2
  [*] --> queued: delegate_task
  queued --> running: Worker 领走
  queued --> cancelled: 排队时取消，立即生效
  running --> succeeded: 正常完成
  running --> failed: 出错、超时或输出太大
  running --> cancelled: 取消，并结束子进程
  running --> interrupted: Worker 崩溃重启后，无法确认结果
  succeeded --> [*]
  failed --> [*]
  cancelled --> [*]
  interrupted --> [*]
```

- **取消分两种情况。** 还在排队的任务，取消立即生效。已经在跑的任务，取消只是“打个标记”。Worker 每 0.1 秒检查一次这个标记。发现后，如果配置了宽限期，就先发 SIGTERM 请子进程退出，宽限期过后再强制结束（SIGKILL）；没有配置宽限期就直接强制结束。子进程结束后才把状态改成 `cancelled`，所以状态和实际情况一致。
- **崩溃了不会自动重跑。** Worker 重启时，如果发现有任务停在 `running`，一般直接标记为 `interrupted`，交给人来决定要不要重新发起。因为 Agent 任务往往会改代码、发 PR、调外部接口，崩溃时不知道做到了哪一步，自动重跑可能把同一件事做两遍。
- **唯一的例外。** 有些目标 Agent 支持“凭会话 ID 查结果”。Worker 执行时会把这个会话 ID 和一份“执行配置指纹”（命令、目录、参数、环境变量算出的哈希）存起来。重启后，只有指纹完全一致，才用这个 ID 回查结果；查到了就记为成功。

### 5.3 执行时的安全规矩

Worker 启动目标 Agent 时遵守以下规则：

- 程序必须写**绝对路径**，参数是固定的数组，**不经过 shell**。任务描述只作为输入数据，不会被拼进命令行字符串里执行。
- 子进程的环境变量**默认是空的**，只传配置里白名单（`inheritEnv`）列出的那几个。API Key 不会意外漏给不相干的程序。
- 有**超时**（默认 2 分钟，最长 10 分钟）和**输出上限**（256 KB），超了就结束进程，记为失败。
- 同一个数据库**只能有一个 Worker** 在跑（靠一个独占的锁文件保证）。

### 5.4 三种执行方式

| 方式 | 怎么工作 | 适合谁 |
|---|---|---|
| **命令行预设** | 内置了 40 个常见 Agent CLI 的 headless 参数，任务描述从标准输入或命令行参数传入 | Claude Code、Codex、Hermes、Pi 等有命令行模式的 Agent |
| **ACP 协议** | 用 Agent Client Protocol 和 Agent 对话一轮：初始化 → 新建会话 → 发送任务 → 收集回复。Agent 发来的权限请求一律拒绝 | Grok Build、OpenCode 等支持 ACP 的 Agent |
| **独立脚本** | `src/adapters/` 下的小程序，比如直接调用 xAI API 的脚本，Worker 把它当普通命令来跑 | 只有 API、没有命令行的平台 |

---

## 6. 消息该发给谁：路由规则

发消息、派任务时可以直接写收件人，也可以不写，交给 Bridge 按规则决定。完整的判断过程如下：

```mermaid
flowchart TD
  S(["发消息 / 派任务"]) --> P{"发起方属于这个项目吗？"}
  P -- 否 --> F1["拒绝：没有权限"]
  P -- 是 --> A{"写了收件人吗？"}
  A -- 写了 --> T1["就用它"]
  A -- 没写 --> R{"这个 key 以前用过吗？"}
  R -- 用过 --> T2["沿用上次的收件人"]
  R -- 没用过 --> O{"自己用 harness_switch 设过默认目标吗？"}
  O -- 设过 --> T3["用自己设的默认目标"]
  O -- 没设 --> C1{"配置里有专门给“这个身份 + 这个项目”的路由吗？"}
  C1 -- 有 --> T4["用它"]
  C1 -- 没有 --> C2{"配置里有这个项目的默认路由吗？"}
  C2 -- 有 --> T5["用它"]
  C2 -- 没有 --> F2["拒绝：不知道发给谁"]
  T1 --> Q{"目标也属于这个项目吗？"}
  T2 --> Q
  T3 --> Q
  T4 --> Q
  T5 --> Q
  Q -- 否 --> F3["拒绝：没有权限"]
  Q -- 是 --> D{"是派任务吗？"}
  D -- 不是 --> OK1["投递消息"]
  D -- 是 --> E{"目标能接活吗？"}
  E -- 不能 --> F4["拒绝：目标不支持委派"]
  E -- 能 --> OK2["任务进入队列"]
```

其中两处需要解释：

- **定下目标之后，还要再查一次权限。** 不管目标是怎么来的，都必须确认它也属于这个项目，防止通过路由配置把消息发到项目外面去。
- **重试时沿用上次的收件人。** 例如，Claude 发了一条消息，网络超时了；这期间它用 `harness_switch` 把默认目标从 Codex 改成了 Hermes，然后用同一个 key 重试。如果重新走一遍路由，这次会发给 Hermes，同一个 key 就对应了两个不同的收件人。所以 Bridge 先查“这个 key 以前有没有用过”，用过就沿用当时的收件人。

`harness_switch` 设置的默认目标保存在 `route_overrides` 表里，修改时要带上版本号（下一节会讲为什么）。设为 `null` 表示清掉自己的设置，回到配置文件里的路由。

“能接活”的意思是：这个身份在配置的 `commands` 里有对应的执行方式，或者被显式列进了 `taskTargets`。

---

## 7. 重复提交、同时修改怎么办

### 7.1 重复提交：靠重试键

网络不稳定时，客户端常常不知道上一次请求到底成功了没有，只能再发一次。Bridge 要求每次写操作都带一个**重试键**（key），然后这样处理：

| 情况 | Bridge 的反应 |
|---|---|
| 这个 key 第一次出现 | 正常写入 |
| 同一个 key、同样的内容再发一次 | 不重复写入，直接返回上次的结果。这是安全的重试 |
| 同一个 key、但内容变了 | 报错 `idempotency conflict`。这通常是客户端的 bug，Bridge 不会悄悄覆盖，也不会悄悄忽略 |

实现上，数据库有一个唯一约束（发件人 + 操作类型 + key），同时把请求内容规范化后存下来，用来比对。消息、回复、任务委派、Webhook、Telegram 都用这一套。

### 7.2 同时修改：靠版本号

共享记忆每一条都带一个**版本号**。修改时必须告诉 Bridge“我是基于第几版改的”：

```mermaid
sequenceDiagram
  participant A as Agent A
  participant M as 共享记忆
  participant B as Agent B

  A->>M: memory_get 读 schema
  M-->>A: 内容 + 版本 3
  B->>M: memory_get 读 schema
  M-->>B: 内容 + 版本 3
  A->>M: memory_put 新内容，我基于版本 3
  M-->>A: 成功，现在是版本 4
  B->>M: memory_put 另一份内容，我基于版本 3
  M-->>B: 冲突！已经是版本 4 了，请重新读取再改
```

- 版本号写 `0` 表示新建；写当前版本号表示修改。
- 版本对不上就报冲突，调用方应当重新读取，再决定怎么合并。这样，谁也不会在不知情的情况下覆盖别人的修改。
- “最后修改人”由 Bridge 自动填成当前身份，Agent 无法伪造。
- 默认路由（`harness_switch`）用的也是这一套版本号机制。

---

## 8. 外部系统怎么接进来

除了 stdio，还有三种接入方式：HTTP 和 Webhook 由 `serve` 进程提供，Telegram 由 `telegram` 进程提供。

### 8.1 HTTP 和 Webhook

`serve` 子命令启动一个 HTTP 服务。为了安全，它**只监听本机地址 127.0.0.1**；需要远程访问时，由管理员在前面加一层 HTTPS 反向代理。每个请求按下面的顺序处理：

```mermaid
flowchart LR
  R["收到 HTTP 请求"] --> H{"Host 和 Origin 是本机吗？"}
  H -- 否 --> X1["403 拒绝"]
  H -- 是 --> U{"访问哪个路径？"}
  U -- "/webhooks/名字" --> W{"签名正确，且时间在 5 分钟以内？"}
  W -- 否 --> X2["401 拒绝"]
  W -- 是 --> WM["以这个 Webhook 绑定的身份<br/>发一条消息"]
  U -- "/mcp" --> K{"令牌和配置里的对得上吗？"}
  K -- 对得上 --> OK["确定身份，处理 MCP 请求"]
  K -- 对不上 --> O{"配置了 OAuth 吗？"}
  O -- 没有 --> X3["401 拒绝"]
  O -- 有 --> I{"授权服务器确认令牌有效吗？"}
  I -- 有效 --> OK
  I -- 无效 --> X3
```

- **令牌。** 配置文件里只写“令牌放在哪个环境变量里”，不写令牌本身。比较令牌时用恒定时间的算法，避免别人通过响应快慢猜出令牌。
- **OAuth。** 给云端连接器用的兼容方式：Bridge 拿着令牌去问授权服务器“它有效吗、是谁的”，再按配置把用户映射成 Bridge 身份。
- **Webhook。** 给 CI、告警这类没有 MCP 客户端的系统用。对方用共享密钥对“时间戳 + 投递编号 + 正文”做签名；Bridge 验证签名，并要求时间在 5 分钟以内，防止旧请求被重放。**投递编号直接用作重试键**，所以对方重复推送同一个事件时，Agent 不会收到两条一样的消息。

### 8.2 Telegram

`telegram` 子命令每秒做两件事：

1. **收：** 从 Telegram 拉新消息，只接收指定群里、白名单用户发的文字，以 Telegram 身份投给目标 Agent。重试键里编了 Telegram 原消息的编号。
2. **发：** 看 Telegram 身份的信箱里有没有 Agent 的回复。有的话，按会话找到最初那条 Telegram 消息，以“回复”的形式发回群里，成功后再确认已读。发送失败就不确认，下一秒重试。

---

## 9. 安全：谁能做什么

Bridge 把参与者分成三类，信任程度各不相同：

| 谁 | 信任程度 | 说明 |
|---|---|---|
| **管理员** | 完全信任 | 写配置文件、决定每个进程用哪个身份启动、能直接访问数据库文件。能选择身份，就等于拥有那个身份 |
| **MCP 调用方**（各个 Agent） | 只在自己的项目里可信 | 只能操作被授权的项目，只能读自己的消息和自己发起的任务 |
| **消息正文、任务描述** | 不信任 | 只作为数据，不会被当成命令执行 |

具体规则：

- **身份不能自报。** 身份只能来自启动参数、令牌映射、OAuth 映射，或者 Webhook / Telegram 的配置。
- **每个操作都查权限。** 先查发起方，解析出目标后再查一次目标。读任务、读消息时，查询条件里带着“发起人 / 收件人必须是你”，光知道 ID 也看不到别人的东西。
- **凭据不落地。** 令牌、Cookie、密钥在配置里只写环境变量名；它们不会进入消息、记忆、审计日志或归档。
- **网络面尽量小。** 只监听本机，校验 Host 和 Origin；所有对外请求都禁止跟随跳转，凭据不会被带到别的网站。
- **执行受限。** 绝对路径、不经过 shell、环境变量白名单、超时、输出上限，见 5.3 节。
- **文件权限收紧。** 归档目录只有所有者能访问（目录 0700、文件 0600），拒绝符号链接；遇到看不懂的文件格式就直接报错，不去“自动修复”。

---

## 10. 数据存在哪

通信和执行的所有数据都在 `bridge.sqlite` 里，一共六张表：

```mermaid
erDiagram
  messages {
    int sequence PK "自增序号，用于翻页"
    text id UK "消息 ID"
    text conversation "会话 ID"
    text project "项目"
    text sender "发件人"
    text recipient "收件人"
    text body "正文"
    text request_key "重试键"
    int acknowledged "是否已读"
  }
  memory {
    text project PK "项目"
    text key PK "键"
    text value "内容"
    text author "最后修改人"
    int version "版本号"
  }
  tasks {
    int sequence PK "自增序号"
    text id UK "任务 ID"
    text requester "发起人"
    text target "执行者"
    text prompt "任务描述"
    text status "状态"
    text result "结果"
    int cancel_requested "是否请求取消"
  }
  task_handles {
    text task_id PK "任务 ID"
    text handle "外部会话 ID"
    text target_signature "执行配置指纹"
  }
  route_overrides {
    text project PK "项目"
    text principal PK "身份"
    text target "自己设的默认目标"
    int version "版本号"
  }
  audit {
    int sequence PK "自增序号"
    text occurred_at "时间"
    text actor "谁"
    text operation "做了什么"
    text object_id "对哪个对象"
    text outcome "结果"
  }
  tasks ||--o| task_handles : "可能有一个"
```

- **审计日志由数据库自己写。** 写消息、改记忆、建任务、改路由时，触发器会在**同一个事务**里顺手记一笔。业务数据和审计日志要么一起成功，要么一起失败，不会出现“改了但没记”的情况。审计只记 ID 和结果，不记正文和凭据。
- **升级有版本号。** 数据库结构的版本记录在 `PRAGMA user_version` 里（当前是 4）。启动时自动升级；遇到不认识的版本，直接拒绝启动。
- **多个进程可以同时用。** 数据库开启了 WAL 模式，多个进程同时读写时由 SQLite 自己排队，最多等 5 秒。

归档数据**不在**这个文件里，而是放在单独的归档目录，见下一节。

---

## 11. 历史导出与归档

### 11.1 要做到什么

导出是一种独立的能力：它和通信、执行分开登记、分开验证。目标是把**任何受支持的 Agent** 的历史都导出来。具体要求：

- **导什么：** 单个会话、单个 Agent / Bot，或者某个账号、某个本地目录下能访问到的所有会话。内容包括会话标题、Agent / Bot 名单和信息、完整的消息、角色、时间、附件和原始记录。平台没提供的数据，要明确标记为“缺失”，不能声称导全了。
- **存成什么样：** 人能读的 Markdown、程序能读的 JSON / JSONL、原始记录、索引，再加一份给 Agent 看的说明文件。保留平台、原始 ID、导出时间和格式版本。
- **怎么导：** 分页读取，限流时自动重试，汇报进度和错误；中途断了能接着导，重复导出不会重复追加同一条消息；导不出来的部分列成清单。
- **怎么查：** 命令行和 MCP 用同一套查询（列出、读取、全文搜索），遵守项目授权，**不联网也能查**。
- **底线：** 只读取管理员有权访问的数据；导出过程中**不发送新的聊天**；Cookie、令牌这些凭据不写进归档和日志；归档默认只有管理员能访问。

整体流程：

```mermaid
flowchart LR
  subgraph src["聊天历史在哪"]
    L1["本地 JSONL 文件<br/>Claude Code、Codex、Pi、Qoder、WorkBuddy …"]
    L2["本地 SQLite<br/>Hermes、OpenCode、Goose、Cursor …"]
    L3["grok.com<br/>普通对话 + Bot"]
  end
  subgraph read["读取"]
    RD["各平台的读取器<br/>只读，SQLite 先拷一份快照再读"]
  end
  subgraph save["保存"]
    V1["v1：每个来源一个 archive.json"]
    V2["v2：目录库 + 分块存储<br/>可续传，显式发布"]
  end
  subgraph use["使用"]
    Q["列出 / 读取 / 搜索<br/>离线，命令行与 MCP 通用"]
    P["可移植快照<br/>Markdown · JSONL · 原始记录 · 附件"]
  end
  L1 --> RD
  L2 --> RD
  L3 --> RD
  RD --> V1
  RD --> V2
  V1 --> Q
  V2 --> Q
  V2 --> P
```

### 11.2 参考实现：grok-export-tool 是怎么做的

Bridge 的导出功能参考了 grok-export-tool。这是一个专门导出 grok.com 历史的小工具：用 Python 3.9+ 写，只依赖 `websocket-client` 和 `cryptography` 两个库。它由三部分组成：

- `grok-bot-export.py`：导出脚本，约 1000 行。可以导出 Bot（`--mode bot`）、普通对话（`--mode chat`）或两者都导（`--mode all`）。
- `grok-bot-mcp.py`：一个只用 Python 标准库写的 stdio MCP 服务，让 Agent 能查询导出的 Bot 归档。
- `.claude/skills/grok-export/`：一个 Agent Skill，教 Agent 怎么调用上面两个工具。

```mermaid
flowchart TB
  subgraph local["你的电脑"]
    CK["Chrome 的 Cookie 数据库"] -->|先拷一份副本再解密| LC["grok.com 登录态<br/>sso、sso-rw 两个 Cookie"]
    MAN["或者手动传 --cookie"] --> LC
    LC --> EXP["grok-bot-export.py"]
    EXP --> OUT1[("Bot 导出目录<br/>名单 + 每个 Bot 一个文件夹 + 附件")]
    EXP --> OUT2[("普通对话导出目录<br/>每个会话一份 .md 和 .json")]
    OUT1 --> MCP["grok-bot-mcp.py<br/>list_bots · get_bot · search"]
    MCP --> AG["Claude Code / OpenCode / Codex …"]
  end
  subgraph grok["grok.com"]
    WS["Bot WebSocket<br/>JSON-RPC 协议"]
    HTTP["普通对话的 HTTP 接口<br/>/rest/app-chat/"]
  end
  EXP <-->|Bot 名单、聊天记录、附件| WS
  EXP <-->|会话列表、回复内容| HTTP
```

**第一步：拿到登录态。** 工具读取本机 Chrome 的 Cookie 数据库，找出 grok.com 的 `sso` 和 `sso-rw` 两个 Cookie。Chrome 把 Cookie 加密存放，各平台的解密方式不同：

| 平台 | 怎么解密 |
|---|---|
| macOS | 从钥匙串取出 “Chrome Safe Storage” 密码，推导出 AES 密钥后解密（AES-CBC） |
| Windows | 调用系统的 DPAPI 解密（需要 `pywin32`）；新版 Chrome 的 App-Bound 加密解不开，要手动传 `--cookie` |
| Linux | 只尝试老版本的固定密钥或明文，多数发行版需要手动传 `--cookie` |

Chrome 运行时会锁住 Cookie 数据库，所以工具先把它**拷贝成一个临时文件**（权限 0600），读完立即删除，然后才解密。也可以完全跳过这一步，直接 `--cookie "sso=...; sso-rw=..."`。

**第二步：导出 Bot。** Bot 的数据走 grok.com 的 Bot WebSocket，协议是 JSON-RPC：

```mermaid
sequenceDiagram
  autonumber
  participant E as grok-bot-export.py
  participant G as grok.com Bot WebSocket

  E->>G: 带 Cookie 建立连接，发送握手 kind = bot_client
  E->>G: bot.roster
  G-->>E: 账号下所有 Bot 的名单
  loop 每个 Bot
    loop 直到没有下一页
      E->>G: bot.transcript.offbox，带 agentId 和翻页游标
      G-->>E: 一页记录，每条的正文是 base64 编码的 JSON
    end
    E->>E: 按 seq 排序、解码、统一成消息格式，写入四个文件
  end
  Note over E,G: 消息全部写完后，再统一下载附件
  par 附件并行下载，默认 6 个线程，每个线程一条独立连接
    E->>G: readAttachmentChunk，偏移 0，长度 1 字节
    G-->>E: 文件总大小
    loop 每次 4 MB
      E->>G: readAttachmentChunk，偏移 N，长度 4 MB
      G-->>E: base64 数据块
    end
    E->>E: 字节数对上了，才把临时文件改成正式文件
  end
```

每个 Bot 导出成一个文件夹：`meta.json`（Bot 信息）、`transcript.json`（解码后的原始记录）、`messages.jsonl`（统一格式的消息，每行一条）、`conversation.md`（人能读的对话），以及 `attachments/` 附件目录。记录里有好几种类型：普通消息、Bot 发出的消息（文本、选项卡片、附件）、用户上传的附件、事件和语音通话，工具会把它们都整理成同一种消息格式，认不出的类型就原样保留。顶层还有 `roster.json`（名单）、`_index.md`（索引）和给 Agent 看的 `AGENTS.md`。

附件下载的细节：4 MB 是服务器单次返回的上限；单个附件超过 2 GB 就跳过；已经存在且非空的附件不再重复下载；下载时先写 `.partial` 临时文件，**总字节数对上了才改成正式文件**，否则删掉，下次重新下载整个文件。

**第三步：导出普通对话。** 普通对话走 HTTP 接口，分三步：

```mermaid
sequenceDiagram
  autonumber
  participant E as grok-bot-export.py
  participant H as grok.com 对话接口

  loop 翻页，每页 200 个会话
    E->>H: GET conversations，带翻页游标
    H-->>E: 会话列表
  end
  loop 每个会话
    E->>H: GET response-node，包含所有分支
    H-->>E: 这个会话里所有回复的 ID
    loop 每 50 个 ID 一批
      E->>H: POST load-responses
      H-->>E: 这批回复的完整内容
    end
  end
  Note over E,H: 遇到 429 太频繁或 5xx 服务器错误，最多重试 5 次，间隔 1、2、4、8 秒
```

每个会话导出一份 Markdown 和一份原始 JSON，再把所有消息合并成一个 `conversations.jsonl`。普通对话里的附件**不下载**，只保留引用。

**第四步：让 Agent 查询。** `grok-bot-mcp.py` 是一个极简的 MCP 服务：从标准输入逐行读 JSON-RPC 请求，提供三个工具。`list_bots` 列出 Bot 名称、消息数和最后活跃时间；`get_bot` 按名字、ID 片段或目录编号取一个 Bot 的消息；`search` 在所有 Bot 的消息里做子串搜索，并带上前后几条上下文。它只查 Bot 归档，**不查普通对话**，也不联网。

**它在安全上做了这些事：**

- 打印日志前，自动把 Cookie、令牌、JWT 这类内容替换成 `[redacted]`。
- HTTP 请求拒绝跳转到 grok.com 以外的网址，Cookie 不会被带到别的网站。
- 导出目录 0700、文件 0600；收紧权限时跳过符号链接，防止误改目录以外的文件。
- 文件名经过清理，去掉路径分隔符等危险字符。
- MCP 服务检查所有路径都在导出目录里面，拒绝 `..` 和指向外部的符号链接。
- 只读取已有历史，从不发送新消息。

**它的局限：** MCP 只能查 Bot；普通对话的附件不下载；附件下载失败后要整个重下，不能从中间续传；Linux 上自动解密 Cookie 基本走不通。它也不是 xAI 官方发布的工具，README 提醒 grok.com 的接口可能随时变更。

### 11.3 Bridge 借鉴了什么、改了什么

Bridge 把 grok-export-tool 的做法推广到所有 Agent，同时补上了它的几个短板：

| 方面 | grok-export-tool | Bridge |
|---|---|---|
| 覆盖范围 | 只有 Grok | 所有受支持的 Agent，Grok 是其中两个来源（`grok-chat`、`grok-bot`） |
| 登录态 | 自动解密 Chrome Cookie，或手动传入 | **只**从管理员指定的环境变量读，只接受 `sso` 和 `sso-rw`，从不读取浏览器的 Cookie 库 |
| 读取方式 | Bot 走 WebSocket，普通对话走 HTTP | 沿用同样的读取方式；同样只读、不发新消息，另外给每个请求加了 15 秒超时 |
| 附件 | 4 MB 分块并行下载，失败就整个重下 | 同样 4 MB 分块，但会**保存断点**，下次从已验证的位置接着下；文件按内容的 SHA-256 命名 |
| 查询 | MCP 只查 Bot | 普通对话和 Bot 都能列出、读取、搜索，并且受项目授权约束 |
| 产物 | Markdown、JSONL、原始 JSON、索引、AGENTS.md | 同类产物，外加来源 ID、导出时间、格式版本，各平台统一 |

### 11.4 第一代归档（v1）

v1 的做法是：每个“项目 × 来源”对应一个权威的 `archive.json`。每次导出，把新读到的会话合并进去，然后重新生成 `index.md`、`AGENTS.md`，以及每个会话的 `.md`、`.jsonl`、`.json` 视图。

- 每次 `export_run` 最多处理 10 个文件或会话，返回一个游标，下次带上它继续。来源的历史变了，旧游标会失效，需要从头再来。
- 单个原生文件最大 32 MB，单个来源的归档最大 64 MB。
- 已经支持的本地来源：Pi、Codex、Claude Code、Qoder / Qoder CN、WorkBuddy / WorkBuddy AI / CodeBuddy 的 JSONL，Hermes 的 SQLite，OpenCode 的 JSON 和 SQLite，Goose 的多种格式。在线来源：Grok 的普通对话和 Bot。

它的问题是整份归档要读进内存再合并，历史一多，内存和 64 MB 的上限都不够用。

### 11.5 第二代归档（v2）：可续传、显式发布

v2 换了一种思路：**不把整份东西读进内存**，而是边读边存；导出变成一个可以分很多次完成的“作业”；全部完成之后，再一次性“发布”给读者。

它由三部分组成：

- **分块存储**（`chunks.sqlite`）：存放大块内容，比如消息正文和原始记录。每块不超过 64 KB，并带校验值；单个内容最大默认 8 GB。
- **目录库**（`catalog.sqlite`）：存放元数据，比如有哪些会话、每条消息的角色和时间，以及正文存在哪个分块里。
- **可移植快照**：把已发布的版本导出成一组普通文件（清单、JSONL、Markdown、原始记录、附件），可以拷到别处使用。

一次 `export_v2_run` 调用做的事情：

```mermaid
flowchart TD
  S(["调用 export_v2_run"]) --> F{"带了作业 ID 和 token 吗？"}
  F -- 没带 --> B["新建作业，记下来源的指纹"]
  F -- 带了 --> RS["校验 token 和来源指纹，<br/>回到上一个检查点"]
  B --> ST
  RS --> ST["读取最多 10 个文件：<br/>大块内容存进分块库，元数据写进目录库"]
  ST --> CP["写检查点，只在一个会话完整结束时写"]
  CP --> D{"所有文件都处理完了吗？"}
  D -- 没有 --> RET["返回作业 ID、token 和下一个位置，<br/>下次带上它们继续"]
  D -- 处理完了 --> PB{"有失败或缺失的部分吗？"}
  PB -- 有 --> PP["发布为 partial：部分完成"]
  PB -- 没有 --> PC["发布为 complete：完整"]
  PP --> V["从这一刻起，读者看到新版本"]
  PC --> V
```

一个作业可能经历的状态：

```mermaid
stateDiagram-v2
  [*] --> staging: 新建作业，来源还没发布过
  [*] --> preparing: 新建作业，来源已有旧版本
  preparing --> recovering: 继续，先把旧版本的目录复制过来
  recovering --> staging: 回到上一个检查点
  staging --> staging: 读一批，写检查点
  staging --> paused: 调用被中断
  staging --> failed: 读取出错
  staging --> cancelling: 所有者取消，作业正在运行
  staging --> cancelled: 所有者取消，作业没在运行
  cancelling --> cancelled: 运行方收尾
  staging --> conflict: 期间有别的作业发布了新版本
  staging --> published: 发布
  paused --> published: 发布
  paused --> recovering: 继续
  failed --> recovering: 重试
  cancelled --> recovering: 重试
  published --> [*]
  conflict --> [*]
```

几个关键设计：

- **检查点只设在会话边界上。** 继续导出时，会先删掉上一个检查点之后写入的半截数据，再接着读。所以重复读到的记录不会变成重复数据。
- **只有“发布”才算数。** 存了分块、读完了文件、写了检查点，都不会让读者看到新数据；只有最后一步发布，才会把“当前版本”切换过去。失败最多留下一些没人引用的分块，**不会留下半成品归档**。
- **不覆盖别人刚发布的版本。** 导出期间如果有另一个作业先发布了新版本，这个作业就进入 `conflict`，需要重新开始，不会自动合并。
- **作业只属于发起人。** 只有发起人能继续、取消或补发 token。其他有项目权限的身份，只能读取已经发布的内容。作业 ID 本身不代表任何权限。
- **有缺失就只能标为 partial。** 有任何失败或缺失，就只能发布为 `partial`，不能声称导全了。

v2 已经支持的来源，除了 Pi、Claude Code、Codex、Goose 这几种 v1 也支持的格式，还有 Gemini CLI、Cline、OMP、Grok App / Grok Build 的本地记录、Kimi Code、Qwen Code、Crush、Vibe、Cursor 等；也可以把已有的 v1 归档转换成 v2（`export_v2_convert`），原文件不受影响。

### 11.6 “最新来源”和“保留的历史”

用户本地的历史会变：会话被删、文件被压缩、记录被截断。Bridge 的原则是：**来源里没有了，不等于归档里要删掉**。

- 完整导出时，消息按最新来源里的顺序排列。来源里已经消失的旧消息，作为“保留的历史”继续留在归档里，单独列出。
- 列表和读取结果会告诉你“来源里有几条、保留了几条”，每条消息也标明是否还在最新来源里。这样，人和 Agent 都能分清：哪些内容原平台上还有，哪些只剩归档里的这一份。

### 11.7 内存和规模

v2 的硬性规定是：任何环节都不把整个文件、整个会话列表或整个归档读进内存。数据从读取到存储一路以小块流动，下游不取，上游就不读。

用合成数据做过两次验收：

- 在 96 MB 的内存上限下，发布并更新了约 71 MB 的元数据（17,000 个会话），全部分页校验通过。
- 在 48 MB 的内存上限下，流式处理了约 66 MB 的 JSON，校验值全部吻合。

这些是合成数据上的观测结果，不是对任意数据的保证。

---

## 12. 要启动哪些进程

Bridge 没有一个“中心服务器”。所有进程都是同一个命令行程序的不同子命令，它们只通过同一个 SQLite 文件协作。用不到的进程不必启动。

```mermaid
flowchart TB
  subgraph procs["同一个命令行程序的不同子命令"]
    P1["mcp 配置 claude<br/>由 Claude Code 拉起"]
    P2["mcp 配置 codex<br/>由 Codex 拉起"]
    P3["serve 配置<br/>HTTP + Webhook"]
    P4["telegram 配置<br/>每秒轮询"]
    P5["worker 配置<br/>执行任务，只能有一个"]
    P6["call / tools / audit<br/>一次性命令"]
  end
  DB[("bridge.sqlite")]
  AR[("archive/ 归档目录")]
  P1 --- DB
  P2 --- DB
  P3 --- DB
  P4 --- DB
  P5 --- DB
  P6 --- DB
  P1 -.->|配置了归档时| AR
  P3 -.->|配置了归档时| AR
  P6 -.->|配置了归档时| AR
```

按需求从少到多：

| 想要什么 | 需要启动什么 |
|---|---|
| Agent 之间收发消息、共享记忆 | 每个 Agent 一个 `mcp` 进程（由 Agent 自己拉起） |
| 能派任务 | 再启动一个 `worker` |
| 远程接入、接收 Webhook | 再启动 `serve` |
| 接入 Telegram 群 | 再启动 `telegram` |
| 导出历史 | 在配置里加 `archive`，用 `call` 命令或 MCP 工具触发 |

一份把各种能力都打开的配置示例（相对路径以配置文件所在目录为准）：

```json
{
  "database": "./bridge.sqlite",
  "grants": { "claude": ["demo"], "codex": ["demo"], "ci-bot": ["demo"] },
  "routes": [{ "project": "demo", "target": "codex" }],
  "commands": {
    "codex": {
      "preset": "codex",
      "command": "/usr/local/bin/codex",
      "cwd": "./workspace",
      "inheritEnv": ["HOME", "PATH"],
      "timeoutMs": 120000
    }
  },
  "http": {
    "port": 8870,
    "tokenEnvByPrincipal": { "claude": "BRIDGE_CLAUDE_TOKEN" },
    "webhooks": { "ci": { "sender": "ci-bot", "project": "demo", "secretEnv": "CI_HOOK_SECRET" } }
  },
  "archive": {
    "root": "./archive",
    "sources": {
      "claude-work": { "project": "demo", "kind": "claude", "root": "/home/me/.claude/projects" }
    }
  }
}
```

---

## 13. 分几步交付、怎么验收

交付分五批，每批都有明确的“怎样算做完”：

| 批次 | 做什么 | 怎样算做完 |
|---|---|---|
| 1 | 通用信箱和参考适配器 | 两个身份通过 MCP 互相发信、回信、派任务，并读写项目记忆 |
| 2 | Claude Code 和 Codex | 两者各自作为被派活的目标跑通真实任务；再验证两个客户端都能通过 MCP 发起和接收交接 |
| 3 | Pi 和 Hermes | 按它们实际支持的入口（命令行、RPC 或 MCP）分别验证，记录能执行什么、能主动接收什么 |
| 4 | Grok 和外部通道 | 分别验证 Grok 的 API 调用和会话 / Bot 接入；加上签名 Webhook 和一个真实的聊天通道 |
| 5 | 下游接入和开源发布 | 独立启动服务，用 deepseek-super-agent 验证公开接口；发布安装文档、配置示例、带版本的支持矩阵和公开仓库 |

开发顺序和每一步的验收重点：

1. **仓库骨架。** 根目录放项目信息、许可证和说明，`docs/` 放技术方案。
2. **核心和存储。** 先验收四种“坏情况”：重复提交不重复生效；越权操作被拒绝；重启之后信还在；记忆版本冲突能被发现。
3. **入口。** 接上 MCP 和命令行，用两个真实的 MCP 客户端进程在不联网的环境里验证：工具发现、投递、回复。
4. **执行。** 交付任务状态和崩溃恢复。先用离线测试验证超时、取消、异常退出、重启时的状态，再用真实平台补全支持矩阵。
5. **通道、下游和发布。** 验证消息能回到原来的线程、重复的 Webhook 不会重复派活、Bridge 和下游能各自独立启动；发布前检查安装命令、许可证、示例配置和 CI。

验收要拿出的证据：离线测试的输出、带版本号的真实平台测试记录、下游接入记录和公开发布的地址。

---

## 14. 现在做到哪了

- **通信、记忆、委派**：已完成，有两个本地进程之间的集成测试。
- **真实平台**：Claude Code、Codex 已在真实环境里验证；Pi、Hermes、Grok Build 用本地模型模拟验证过；xAI API 和 Grok Bot 的线上验证还在等账号凭据。逐个平台的版本和证据见 [PLATFORMS.md](PLATFORMS.md)。
- **外部通道**：HTTP（令牌和 OAuth）、签名 Webhook、Telegram 已实现。
- **导出与归档**：v1 和 v2 的工具都已交付，覆盖了上面列出的来源。完整的平台覆盖、后台持续运行的导出任务、所有平台的附件导出还在推进中。**工具能调用，不等于所有平台都做完了**。逐个来源的状态和限制见 [EXPORT_COVERAGE.md](EXPORT_COVERAGE.md)。
- **下游与发布**：已提供 GitHub Release 安装包和安装文档；用 deepseek-super-agent 做的下游验证尚未在仓库中记录。
