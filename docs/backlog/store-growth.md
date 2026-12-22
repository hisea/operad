# store 怎么不再靠副本变大

owner 2026-12-22 要求。这里只有提案，没有删除或改写任何已有的数据；删不删由 owner 决定。
数字有两种来源：标“实测”的是 lead 在 owner 的服务器上读到的，标“估算”的是按它推出来的。

## 结论

1. **先做方案一**：`mcp-told` 每个会话、每个任务存一行，不再每次重写整张表。不丢任何东西，不改 ADR，新增量的
   三成左右就没有了，而且它是唯一会随任务数越长越快的一项。
2. **再做方案二**：任务里的长文字分开存。做之前先用文末的命令看清是哪几个字段大。不丢东西，不改 ADR。
3. **方案三由 owner 决定**：被替换的对象，过 N 天后不再保留它的内容。只有它能让现在这 452 MB 变小，也只有它要改
   ADR 0002。

## 现在是什么样

`put`、`update`、`putMany` 每改一次对象，就把整个对象作为一条 `object.put` 事实再写一遍，另外更新 `objects` 表里的
当前值。事实从不删除，所以每个旧版本都是一份完整的副本。

| 内容（实测，2026-12-22，库共 452 MB） | 大小 | 条数 | 平均 |
|---|---:|---:|---:|
| `object.put` 的内容合计 | 328 MB | | |
| 其中 `task` | 214 MB | 14,278 | 15 KB |
| 其中 `mcp-told` | 98 MB | 3,080 | 32 KB |
| 其中其余类型 | 约 16 MB | | |
| `chat.message`（不是副本，是原文） | 73 MB | | |

- 1,082 个任务，每个约 13 份副本。当前值只要一份：任务约 16 MB（`rust.md`，12-21 实测，945 个任务），`mcp-told` 每个会话一行，
  不到 1 MB。
- **`task` 的 214 MB 大部分是旧的。** 12-21 03:13 的 `a7ca7ef0` 把任务的消息移到了单独的行（`task-message`）；`rust.md`
  在那之前量到 177 MB。所以之后一天多只增加了约 37 MB（估算：两次测量的差）。
- **`mcp-told` 越来越快。** 它记着一个会话被告知过的每个任务，一行约 50 到 90 字节，每告知一次就整张重写。1,000 个任务时
  一次写 64 KB（`scripts/measure/running.ts`），3,000 个任务时一次约 190 KB：总量随任务数的平方增长。
- 本任务已经改掉的：任务刚打开、什么也没告知时不再重写这张表（三个短任务从 6 次、382 KB 降到 3 次、190 KB）；每次启动不再
  把每个结束任务的清理结果重存一遍（1,000 个任务 1,000 条）。

## 今天谁读旧的 `object.put`

查了 `src/` 里所有读事实的地方：

| 谁 | 用到什么 | 用到旧内容吗 |
|---|---|---|
| 变化流 `changeEvents`、聊天流 `chatEvents`，包括带 `Last-Event-ID` 回来的 | 序号、类型、id、`cause`；要显示的东西读当前值 | 不用；现在连读都不读了（本任务） |
| 进程内的其他 watch（runner、Telegram、bot、节点、更新、终端） | 类型、id、`cause`，然后读当前值 | 不用 |
| 对象的版本号（`objectPutCount`） | 对象被删后再建时，数它有几条事实 | 不用内容，但要这一行在 |
| 重启后的恢复 | `objects` 里的当前值；聊天的问题和消息用自己的事实（`chat.*`） | 不用 |
| 设置变更的恢复 | 自己的事实（状态索引），再读当前值 | 不用 |
| 聊天历史、bot 的搜索 | `chat.message` 等事实 | 不用 `object.put` |
| `operad serve rename-project` | 把事实的 `object_id` 改名，按行数核对；在 `chat.message` 里改会话名 | 不用内容，但要行在 |
| 重复任务过期的运行（ADR 0002 D7） | 整个对象连同事实一起删 | 不用 |

也就是说：**没有代码读旧版本的内容**，需要的是那一行本身（序号、类型、id、`cause`、时间）。旧内容现在唯一的用处，是人
出事后用 sqlite 去看“当时是什么样”。

## 方案一：`mcp-told` 每个任务一行

一个对象 `<会话>/<任务>`，内容是 `{ key, reports, questions }`，只在真的告知了什么时写这一行。做法和 `task-message` 一样。

- **省多少**：每次写从 32 KB 降到约 0.1 KB。同样的 3,080 次写，98 MB 变成不到 1 MB（估算）；以后不再随任务数的平方增长。
  已有的 98 MB 不会变小，要靠方案三。
- **丢什么**：什么都不丢。
- **已有的 store 怎么过去**：schema 版本加一，在一次写事务里把每个 `mcp-told` 对象拆成多行，和 v3 到 v4 拆消息时一样；旧事实
  不动。旧版本的程序打不开新 store（现有的规则）。
- **要一起改的**：`connection/events.ts`、`tasks/told.ts`（过期的运行要从里面去掉）、`cli/rename-project.ts`（会话改名）。
- **ADR**：不用改。

## 方案二：任务的长文字分开存

任务的一行里，`openerText`、`brief`、`result`、`reports`、`lastFailure`、`findings`、`links` 都可能很长，而改动最多的是 `state`、
`step`、`head` 这些几个字节的字段。把长文字放进自己的行，只在它变了时写。

- **省多少**：如果长文字占 15 KB 里的 12 KB，每个任务的 13 次写就从 195 KB 降到约 50 KB，新增的 `task` 部分少约四分之三（估算：
  比例没有实测，先跑文末的第二条命令；拆出消息之后，新的一行可能已经没有 15 KB）。
- **丢什么**：什么都不丢。但读一个任务要拼更多行；内存里的任务副本（`TaskCopy`）已经在为消息做同样的事。
- **已有的 store 怎么过去**：同样是 schema 版本加一，拆当前值，旧事实不动。
- **ADR**：不用改。
- **另一种做法，不建议**：事实里只存变了的字段。写得最少，但“一条 `object.put` 就是整个对象”不再成立，任何要看旧版本的人都得
  从头拼起，和方案三也不好一起用。

## 方案三：被替换的内容过一段时间不再保留

一条 `object.put` 事实，如果它的对象后来又写过（或已删除），而且它已经超过 N 天（建议 7 天），就把 `payload` 换成 `null`。行留下：
序号、类型、id、`cause`、时间都在。每个对象最新的一条不动，`chat.*` 等不是对象副本的事实永远不动。

- **省多少**（估算，全部旧副本都过了 N 天时）：328 MB 减去当前值约 20 MB，**约 300 MB**，库从 452 MB 到约 150 MB。之后库的
  大小约等于聊天原文、当前值，再加最近 N 天的副本。单独做它，N = 7、每天新增 60 到 100 MB 时，最近 7 天的副本仍有
  300 到 600 MB；**所以要先做方案一和二，它才有用。**
- **丢什么**：N 天以前“这个任务当时是什么样”再也看不到，只看得到什么时候、因为什么变过。丢了就找不回来。
- **已有的 store 怎么过去**：不用改 schema。运行中的服务器每小时做一小批（和过期的运行同一个时刻），每批一个短的写事务，所以
  第一次会慢慢做完，中途崩溃也没关系。腾出的页 sqlite 会接着用，库不再变大，但**文件不会自己变小**。要让文件变小得在服务器
  停着时 `VACUUM`，需要约等于新库大小的空闲磁盘，由人来做一次。第一次之前先 `VACUUM INTO` 备份一份。
- **ADR 0002 要改**：
  - 模块表里 store 那一行：“Nothing is taken out of the log except what an expired run of a repeating task stored (D7)”，加上
    “and, after N days, the data of an object that was replaced since; the fact itself stays”。
  - D7 不用改，但它说的“the stored history included”仍指整行都删，两处要说清区别。
  - 还要定：N 是固定的，还是一个设置；设置就会有一个人看得见的新词。

## 比较

| | 新增量 | 已有的 452 MB | 丢什么 | ADR |
|---|---|---|---|---|
| 一 `mcp-told` 分行 | 少约三成，且不再越长越快 | 不变 | 无 | 不改 |
| 二 长文字分开 | `task` 部分少约四分之三（待实测） | 不变 | 无 | 不改 |
| 三 旧内容过期 | 不变，但有上限 | 到约 150 MB（要 `VACUUM`） | N 天前的旧版本 | 改 D1 |

## 要 owner 定的

- 方案三做不做；做的话 N 是几天，要不要做成设置。
- `VACUUM` 由人做，还是某次更新时服务器自己做（那一次启动会慢）。

## 做之前要先读的数（只读，在 owner 的机器上由 lead 跑）

每天、每种类型增加多少：

```sh
sqlite3 -readonly ~/.operad/store.sqlite "SELECT date(time/1000,'unixepoch','localtime') AS day, object_type, COUNT(*) AS facts, SUM(LENGTH(payload))/1000000 AS mb FROM facts WHERE kind='object.put' GROUP BY day, object_type HAVING mb > 0 ORDER BY day, mb DESC;"
```

任务的当前行里哪些字段大（拆出消息之后的样子）：

```sh
sqlite3 -readonly ~/.operad/store.sqlite "SELECT f.key, COUNT(*) AS tasks, SUM(LENGTH(f.value))/1000 AS kb, MAX(LENGTH(f.value)) AS longest FROM objects, json_each(objects.data) AS f WHERE objects.type='task' GROUP BY f.key ORDER BY kb DESC LIMIT 12;"
```
