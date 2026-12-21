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
