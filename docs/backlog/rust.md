# 服务器要不要换 Rust

owner 问（2026-12-21）："评估一下rust"。`rewrite.md` 的"Later, after dogfooding"说要等 dogfooding 之后，拿 TypeScript
服务器的实测数字来定。这里是 2026-12-21 的实测和结论；没有改任何产品代码。前一次测量（只用假 agent）见
`docs/research/2026-12-17-server-measurements.md`。

## 结论

**现在不换。** 实测里服务器的 CPU 和内存确实比 12-17 的假任务高很多，但能看到的大头是算法（每一步都把全部任务读出来再
JSON 解析一遍），换语言不会自己消失；而换 Rust 要重写约 8 万行服务器代码和 9 万行测试，还要给 pi 和 Claude SDK 留一个
Bun 子进程，Bun 依然要装。先修算法，再测一次。

会改变结论的情况：

- 修完"每步读全部任务"之后，serve 在真实任务下仍然平均超过 10% 的一个核，或者常驻内存仍然超过 500 MB。
- 要在内存小的机器上跑（树莓派、512 MB 的云主机）当 worker node 或服务器：节点守护进程是最先值得用 Rust 写的部分
  （小、协议固定、不用 pi）。
- 发布包大小成了真问题（比如 iOS 里内嵌服务器）：Bun 占了 70.7 MiB 里的 67.2 MiB。
- pi 有了非 TypeScript 的接口（稳定的 RPC 或 CLI 协议），能不靠 Bun 运行时接进来。

## 实测（Apple M4，10 核，32 GiB，macOS 27；测量时机器负载 11 到 21）

### 运行中的服务器（`~/.operad-next`，端口 8766，Bun 1.3.11，只读观察）

01:50 到 02:19，每 30 秒一次 `ps`，共 58 次；期间同时有 2 到 10 个 agent 在跑任务（平均 6.4），检查和合并也在跑。

| 项 | 数 |
|---|---:|
| serve 进程 CPU（29 分钟累计时间 ÷ 墙钟） | 一个核的 30.0% |
| 每 30 秒的 CPU：中位 / p90 / 最高 / 最低 | 28.9% / 43.1% / 61.2% / 15.0% |
| serve 常驻内存（RSS）：最低 / 中位 / p90 / 最高 | 298 / 715 / 1256 / 1944 MB |
| serve 的子进程（agent、检查命令等）：平均个数 / 最多 | 40 / 84 |
| 子进程 RSS 合计：平均 / 最多 | 1386 / 3476 MB |
| 对照：12-17 假任务时的 serve | 空闲 69 MB、0.15%；两个任务 75 MB、0.9% |

RSS 在 300 MB 和 1.9 GB 之间来回跳，是大块临时分配加垃圾回收：`sample` 抓的那一刻物理占用 168 MB，峰值 1.3 GB。

### 时间花在哪

- `sample` 抓 10 秒栈：主线程约 26% 的时间在忙（和上面的 30% 对得上）。忙的部分里 `sqlite3_step` 约 17%，`memmove`
  约 7%，其余在 Bun/JavaScriptCore 里（Bun 二进制没有符号，看不到 JS 函数名）。
- store 有 352 MB，其中 `object.put` 的事实 256 MB，任务占 177 MB：任务对象里带着全部消息（`messages`），每次改一个字段都
  把整个任务（平均 16 KB，最大 65 KB）再写一遍。
- 当前 945 个任务对象共 16.4 MB。`readTasks`/`taskMap`（`src/tasks/persistence.ts`）每次都把它们全部读出、逐个
  `JSON.parse`；`src/tasks/tasks.ts` 里有 29 处调用，`src/connection/resources.ts` 的 `allTasks` 也一样。
  只读打开这个库，读出并解析全部任务一次：中位 14.8 ms（20 次，13.5 到 26.6 ms）。30% 的核约等于每秒 20 次这样的全量读。
  这一段是推断：没有 JS 符号，不能把 30% 全部算到它头上。
- `store.list` 的 SQL 不带 `LIMIT`，翻页时每页都把剩下的行全读出来再丢掉（`src/store/sqlite.ts` 的 `list`）。
- 用户感到的时间不在服务器：从 12-20 起完成的 352 个任务，从开到完成中位 8.3 分钟（p90 119 分钟）；其中检查中位 135 秒
  （216 次），合并中位 135 秒（67 次），剩下的是 agent。服务器自己的一步是几十毫秒。

### 启动、大小、代码、测试

| 项 | 数 |
|---|---:|
| 启动到端口回应（`scripts/measure/start-time.ts`，10 次中位，临时 home，Bun 1.4.3） | 空 home 冷 149 ms / 热 108 ms；1 项目 50 任务 冷 149 ms / 热 102 ms |
| 仿 owner 的 home（320 任务、277 会话、110 个 worktree，store 36 MB，`start-owner.ts`）服务器自报启动 | 34 到 38 ms |
| Bun 可执行文件 / `bun build --compile` 结果（`size.ts`） | 67.2 MiB / 70.7 MiB |
| `src/`（不含测试） | 285 个文件，80,744 行，3.18 MiB |
| 测试 `test/` / 桌面 `desktop/src` + `desktop/test` | 92,907 行 / 13,226 + 12,246 行 |
| 服务器测试（检查日志，最近 5 次） | 约 2,920 个测试、238 个文件 84 到 99 秒，另一组 530 个测试、45 个文件 70 到 82 秒，两组并行，整个检查约 2 分钟 |

各模块（非测试 TypeScript 行数）：agents 22,372，connection 15,761，tasks 11,829，projects 8,808，platform 6,565，
bots 6,315，chats 3,916，cli 3,636，store 1,528。

（12-17 测的启动是 70 到 108 ms；这次高一些是因为机器满载。）

### Linux worker node（局域网里那台 16 核 Linux 机器，只读：`ps`、`/proc`、journal）

- 守护进程 `operad.ts node run`（Bun），29 分钟里 RSS 27 到 67 MB；它自己用了 20.6 秒 CPU（一个核的 1.2%），其中大部分
  在 02:05 之后它跑检查的时候。systemd 记录的整组峰值 4.1 到 4.3 GB 是它启动的测试，不是守护进程。
- 换版本靠退出码 75 让 systemd 重启：journal 里一次拿新版本 7 到 53 秒，之后约 2 到 4 秒连上服务器。
- 装在节点上的 `current/` 是 14 MB 的源码加依赖，Bun 另装。

## 换 Rust 会动到什么

| 部分 | 现在 | 换 Rust 要做的 |
|---|---|---|
| pi | `src/agents/pi/child.ts` 在一个 **Bun 子进程**里加载用户装的 `@earendil-works/pi-coding-agent` 库，用它的钩子做权限、裁剪上下文和提问工具 | pi 只有 TypeScript 库；Rust 服务器仍要启动 Bun 子进程跑这 2,400 行，或者改走 pi 的 CLI/RPC 并重做这些钩子 |
| Claude | `src/agents/claude/child.ts` 在 Bun 子进程里用 `@anthropic-ai/claude-agent-sdk`（唯一的运行依赖）；用量读取在 serve 进程里也加载它 | 同上：留 Bun 子进程，或者直接讲 `claude` 的 stream-json 协议（子进程里本来就是这个协议） |
| codex、grok、agy、radian | TypeScript 写的 JSON-RPC/ACP 客户端，对方是外部程序 | 重写客户端，没有绑定问题 |
| SQLite | `bun:sqlite`，8 个文件 | rusqlite，直接换 |
| 进程、锁、监视 | `Bun.spawn`/`spawnSync` 14 处，`bun:ffi` 4 个文件（文件锁、Windows job object、进程监视、tailnet） | Rust 本来就擅长；`src/platform/` 6,565 行重写 |
| tailnet | `libtailscale` 经 `bun:ffi` | Rust 一样走 C 接口，或用 iOS 那边已有的 `ios/native/nsh-tailnet` |
| HTTP、MCP | `Bun.serve`，自写的 MCP | 重写（axum 之类），MCP 有 Rust SDK |
| 接口类型 | `src/connection/api.json` 由 `scripts/generate-api.ts`（导入 `src/connection/api.ts`）生成 `desktop/src/api/operad-api.ts` 和 Swift | 描述文件不变；生成脚本可以留在 Bun 里（它是开发工具），服务器这边要再生成 Rust 类型 |
| 和应用共用的代码 | `desktop/src` 不导入服务器的 `src/`；桌面和 iPhone 共用的是 `desktop/src/logic`（TypeScript，在 nsh 里跑） | 不受影响 |
| nsh 能给的 | nsh 自己的 Rust 模块：`desktop/native`（钥匙串、mermaid，856 行）、`ios/native`（tailnet、二维码，2,981 行） | 能共用的只有 tailnet 和钥匙串这类原生小件；服务器的逻辑不在 nsh 里 |
| 测试 | 9.3 万行 `bun:test`，许多测试起真进程、杀真子进程 | 全部重写；规则（注入时钟、杀真子进程）照搬 |
| ADR | ADR 0001 D4："The runtime is Bun and the language is TypeScript for the server"；Rust 只用在应用的 nsh 模块里 | 要改 D4（单独的文档提交） |

## 得失

- 能得到的（都没实测，是估计）：常驻内存小且稳定（没有 GC 的大起大落）；发布包少掉大部分的 67 MiB（但 pi 和 Claude
  还要 Bun，所以只有不用这两个 agent 时才真的省）；启动从约 100 ms 到十几毫秒，对一个常驻的系统服务意义不大。
- 要付的：约 8 万行服务器、9.3 万行测试重写；两套语言（服务器 Rust，应用和 agent 子进程 TypeScript）；dogfooding 期间
  两套服务器并行（`rewrite.md` 已经吃过这个苦）。
- 风险：重写期间新功能停摆；pi 的钩子要么继续靠 Bun，要么自己重做，pi 一升级就可能对不上；ADR 0002 的任务规则（有 TLA+
  模型）要在新代码里再验证一遍。

## 先做的（不换语言也能做，做完再测）

1. 任务读取不再每步全量解析：按需要的字段建列或索引，或在内存里缓存已解析的任务，写时更新。
2. 消息从任务对象里拆出去，单独追加，不再每次改动都重写整个任务。
3. `store.list` 的 SQL 带上 `LIMIT`。
4. 然后用同样的方法再测 30 分钟（脚本思路：每 30 秒 `ps -o rss=,time=` 取 serve 和它的子进程树）。达到上面"会改变结论"的门槛
   再谈 Rust，并且先只做 worker node 守护进程。

## 修完之后（2026-12-21，任务 261221-83ut）

前三条已做（提交在 `work/261221-83ut`）：

1. 任务只有一份内存里的副本（`src/tasks/persistence.ts` 的 `TaskCopy`，每个 store 一份）。每次读先问 store 一个"变了没有"的
   标记（本连接写过多少次 `task`，加 SQLite 的 `PRAGMA data_version`，别的连接写了它就变）；没变就直接用副本，变了才比一遍各行的
   `version`，只重新读和解析版本变了的任务。`saveTask` 写完把写下的任务直接放进副本。`tasks.ts` 的 29 处调用不用改，行为不变。
2. 消息拆成自己的行：对象类型 `task-message`，id 是 `<任务 id>/<八位序号>`，和任务行在同一个事务里写（`store.putMany`），
   只写新的或变了的消息，多出来的删掉。store schema 升到 4：迁移把每个任务里的 `messages` 搬成行，任务行留下其余字段和原来的
   `version`；事实日志是历史，原样不动。旧版本打开新库会被拒绝（"upgrade operad"）。`doctor` 在迁移前后都是 ok。
3. `store.list` 在 SQL 里翻页：`where` 里普通字段名用 `json_type`/`json_extract` 比较（类型和值都要相同，和原来的
   `matchesWhere` 一样），查询带 `LIMIT`；字段名 SQL 路径写不了的，逐行读到够一页就停。

### 再测

运行中的服务器还是旧代码（没有部署新版本，这一步留给 owner）：同一天 03:15 只读再看 2 分钟（每 10 秒一次 `ps`），serve
2 分钟用了 34.3 秒 CPU（一个核的 28.6%），RSS 383 到 742 MB；它启动 1 小时 41 分以来平均一个核的 30.2%。和上面的"之前"一样。
所以服务器上的"之后"还没有测；部署后用同样的方法测 30 分钟，再填这里。

能测的部分用 `scripts/measure/` 的脚本在本机测，新旧两份代码各跑一次（旧的是 `main` 的 `git archive`），数据全是假的：

- 线上库的形状（只读，只取数字）：964 个任务，任务行共 17.6 MB；其中 `messages` 8.95 MB（51%），`openerText` 5.1 MB，
  `result` 1.7 MB；平均每个任务 1.8 条消息、9.3 KB。`task` 的事实 11,539 条共 190 MB，平均每个任务整份写了约 12 次。
  所以消息拆出去后，每次写任务少一半左右；`openerText`、`result` 还在任务行里。
- `scripts/measure/tasks-read.ts`（新脚本）：照这个形状造 964 个任务（每个两条消息，5,000 和 4,300 个字符的填充文字），
  再测读和写。两次运行：

| 项 | 之前（main） | 之后 |
|---|---:|---:|
| 打开后第一次读全部任务 | 26.1 / 29.4 ms | 19.1 / 24.0 ms |
| 没变时再读全部任务（50 次中位） | 5.2 / 5.9 ms | 0.021 / 0.023 ms |
| 回复一个任务后读全部任务（200 次中位） | 6.2 / 7.2 ms | 0.35 / 0.37 ms |
| 200 步"回复一个任务再读全部"的 CPU | 5.07 / 5.62 秒 | 0.18 / 0.15 秒 |
| 这 200 步里进程 RSS 峰值 | 221 / 242 MiB | 148 / 146 MiB |
| 每次回复让事实日志长多少 | 9,980 字节 | 627 字节 |
| 造完 964 个任务后 store 大小 | 34.1 MiB | 21.2 MiB |

- `scripts/measure/load.ts`（50 个小的已关闭任务，两个假 agent 任务走完全程）：空闲 60 秒 CPU 0.38% → 0.23%，RSS 中位
  104 → 82 MiB；两个任务跑的时候 1.47% → 1.47%，RSS 中位 87 → 84 MiB。这个 home 太小，看不出读任务的差别。

读一次全部任务从每次几毫秒变成几十微秒，每步的 CPU 少了约 30 倍；按上面"30% 的核约等于每秒 20 次全量读"的推断，服务器上这
一块应该接近消失，但要部署后实测才算数。"会改变结论"的门槛（平均超过 10% 的核，或常驻超过 500 MB）等那次实测再判断。

## 83ut 部署之后（2026-12-21，任务 261221-nwqy）

### 运行中的服务器（只读：`ps`、`ps -M`、`nettop`；没有停、没有重启、没有附加）

serve 在 03:58 到 04:03 之间用 `main` a8046aa6 重启过（pid 73682，Bun 1.3.11）。

| 时间 | 在跑的 agent | serve CPU | RSS |
|---|---|---:|---:|
| 04:03 到 04:32（启动以来累计 328 秒） | 4 到 6 个 | 一个核的 19% | 1.09 GB |
| 04:32，25 秒 | 同上 | 17% | 1.09 GB |
| 04:42:46 到 04:43:46 | 2 个（pi、claude） | 18% | 808 MB |
| 约 04:50，62 秒 | 1 个（claude） | 15% | 562 MB |

- `ps -M` 分线程：启动以来的 CPU 时间里约 88% 在主线程（JS、SQLite、JSON 都在这里），6 个同样大小的辅助线程各约 5 秒（多半是
  GC），其余很少。
- 请求量（`nettop` 两次快照相隔 60 秒）：两个 lead 的 `operad mcp` 桥共 4 条连接，每条每分钟进 4.5 KB、出 85 KB，按一次
  请求约 300 字节估，合计约每秒 1 个请求；桌面应用的连接 10 秒只有 13 字节（只是变化流的保活）；手机经 tailnet 代理 10 秒约
  出 0.6 KB。没有请求日志，所以这是按字节估的，不是计数。
- 所以这时候服务器的 CPU 不是请求带来的：每秒约 1 个请求，按下面每种请求的价钱合起来不到 1%。

### 在副本上测（`scripts/measure/serve-copy.ts`，新脚本）

做法：`sqlite3 ~/.operad/store.sqlite ".backup <副本>/home/store.sqlite"`（store 388 MB：978 个任务、1,754 条任务消息、919
个会话、会话消息的事实 3,745 条共 62 MB），副本里把指向本机文件夹的路径改到临时文件夹，`projects.json` 指向两个空 git 库，
`agents.json` 只有 `fake`，所以没有真 agent、也碰不到真文件夹。脚本起 `bun [--cpu-prof --cpu-prof-md] bin/operad.ts serve
--home <副本>/home --port <空闲端口>`，用 `ps` 读 serve 的 CPU 时间：每种请求连发 30 次算每次的 CPU；再 60 秒"忙"：另一个连接
每秒改一个任务，两个跟着变化流的客户端（像桌面和手机）每次变化读收件箱和项目的任务列表（间隔至少 250 ms），两个 lead 每 5
秒 `list_tasks`。之前是 `main`（`git archive`），之后是本分支，同一份副本各跑一次（不开 profile）。

| 请求 | 之前 CPU ms/次 | 之后 CPU ms/次 |
|---|---:|---:|
| `GET /v1/inbox` | 94 | 0.7 |
| MCP `list_inbox` | 9.3 | 2 |
| `GET /v1/tasks`（全部） | 3 | 3.7 |
| `GET /v1/tasks?project=` | 1 | 1.3 |
| `GET /v1/scheduled` | 0.7 | 0.3 |
| MCP `list_tasks` | 1 | 1 |
| MCP `read_task`（最大的任务） | 1.3 | 1.3 |
| `GET /v1/projects`、`/v1/bots`、`/v1/sessions`、`/v1/tasks/<id>` | 0 到 0.3 | 0 到 0.3 |

（`ps` 的 CPU 时间精度是 10 ms，30 次平均后单次约 0.3 ms 以下的数不准。）

| 项 | 之前 | 之后 |
|---|---:|---:|
| 启动到回应 / 那时的 CPU | 185 ms / 0.28 秒 | 166 到 190 ms / 0.23 秒 |
| 启动后 30 秒（含清理已结束任务的工作树） | 一个核的 2.1% | 2.1% 到 2.3% |
| 再 30 秒空闲 | 0.27% | 0.33% 到 0.4% |
| 忙 60 秒（60 次任务变化、120 个变化事件、240 次列表读取、24 次 `list_tasks`） | **32.3%** | **3.9%** |
| 忙时 RSS 中位 | **978 MiB**（开 profile 那次 1,327 MiB） | **266 到 279 MiB** |

### 时间花在哪，改了什么

profile（按样本数，不按带空闲间隔的时间）：之前忙的样本 62% 在 `chats.readFacts` → `store.readRows` → `factOfRow` 的
`JSON.parse`，来自 `chats.list()`：它把**每个会话的全部历史**读出来逐条解析（62 MB），而调用它的地方只要会话 id 或还没回答
的问题：

1. `GET /v1/inbox` 为了找机器人 Telegram 话题的会话 id 调了 `chats.list()`，还对每个在跑的任务和每个项目、机器人的会话
   `chats.get()` 读全部历史只为拿 `pending`。桌面和手机每次变化都读收件箱，桌面托盘还每 30 秒读一次。
2. Telegram 的收件箱发送（`InboxSender`）在**每个任务事实**和每个问题事实之后调一次 `chats.list()`（owner 开着 Telegram）。
3. Telegram 回复的 `sweepAll` 启动时调一次，也只要 id。
4. MCP `list_inbox` 对每个在跑的任务读全部历史，对每个已完成的任务 `latestReview` 再扫一遍全部任务（n²）；给 lead 的
   通知（`events.ts`）每次任务变化读一次那个任务会话的全部历史。

现在 `Chats` 多了 `ids()`（只读对象行的 id）和 `openQuestions(chat?)`（先只读问题和问题结束这两种事实，只有还有没回答的问题
的会话才读全部历史，结果和 `get().pending` 一样）。上面 4 处都改用它们；`list_inbox` 一次算出每个任务最新的评审
（`latestReviews`）。给人看的内容不变。

改的时候顺带发现并修了一个原有的竞争：`InboxSender.sync` 的循环看到"没有新变化"退出后，要到下一轮微任务的 `finally` 才放开
`draining`，这中间来的变化被丢掉（`sync` 看到 `draining` 还在就直接返回）。以前 `chats.list()` 慢，碰不上；读得快了以后
`test/connection/telegram/connection.test.ts` 的两个测试就碰上了。现在循环退出的同一步就放开。

### 还没解释的

- 服务器上 1 到 2 个 agent、每秒约 1 个请求时仍有一个核的 15% 到 18%，主要在主线程。修掉的这一块按服务器上的任务变化频率
  （拷贝前 30 分钟约 80 个任务事实，每个之前要 Telegram 一次加桌面、手机各一次约 100 ms 的读）算，大约 0.5% 到 1.5%，加上
  RSS 的大起大落；不够解释 15%。副本上没有真 agent（`fake` 不输出流），所以 agent 子进程的事件流、worker node 的检查输出、
  tailnet 代理这几样测不到。下一步：下次重启时用 `bun --cpu-prof --cpu-prof-md --cpu-prof-dir=<文件夹> bin/operad.ts serve`
  跑 30 分钟再停，看主线程的重函数（Bun 1.4 的 profile 有 JS 函数名）。
- 启动后的工作树清理（`sweepEnded`）对每个已结束任务同步跑几次 `git`：副本上约 3 秒 CPU、期间主线程被占住；只在启动时一次。
- `TaskCopy.refresh` 每次变化后用 `versions()` 比一遍全部任务的版本（副本上忙时约 10% 的剩余样本），首次读全部解析一次；
  现在都不是大头，没动。
- 门槛（平均超过 10% 的核，或常驻超过 500 MB）在服务器上仍然超过，要等部署这次修改、再测之后判断。
