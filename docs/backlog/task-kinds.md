# 任务类型和任务链

状态:owner 已同意(2026-12-18),第 1 到 5 步已做(各步"还剩"的除外),第 6 步桌面未开始。先用 TLA+ 模型验证,再改 ADR 0001 D3 和 ADR 0002 D3、D5、D6、D8、D9;ADR 的改动和代码一起合并。在那之前,现行 ADR 仍然有效。

## 为什么

现在的步骤写死在服务器里:准备 → 干活 → 检查 → 审查 → 合并。有三件事做不了或做得别扭:

- tkrs 的出图任务:要用 codex、用自己的说明、不要 AI 审查、由人看图批准。
- 难的任务先出方案再动手;很小的改动不审查。
- 检查没有自己的进度,人看不到跑到哪了。

审查其实已经是单独的任务,只是"做完代码就开审查"这条规则是写死的。把这个做法推广到每一步,就不需要流程引擎。

## 模型

**任务有类型。** 类型写在 `project.json` 的 `kinds` 里,决定任务由谁做、用哪份说明、做完接什么。执行者只有三种:

| 执行者 | 做什么 | 例子 |
|---|---|---|
| agent | 一个 agent 在聊天里做 | plan、code、image、review |
| exec | 服务器跑命令,不用 agent,输出就是它的记录 | check、Godot 导入、打包 |
| person | 等人批准 | 看图 |

**`then` 把类型串成链。** 上一个成功结束,服务器就开下一个。

```json
"kinds": {
  "plan":   { "queue": "opus", "brief": "plan.md", "changes": false, "then": "approve" },
  "approve":{ "person": true, "then": "code" },
  "code":   { "queue": "pi", "brief": "work.md", "then": "check" },
  "check":  { "run": ["bash scripts/verify.sh"], "queue": "checks", "then": "review" },
  "review": { "queue": "review", "brief": "review.md", "reviews": true },
  "image":  { "queue": "image", "brief": "image.md", "commit": "server", "then": "look" },
  "look":   { "person": true }
},
"defaultKind": "code"
```

- 开任务时选第一个类型,不选就是 `defaultKind`。
- 开任务时可以给这一条链单独写 `then`,比如小改动写成 code → check。
- 链上没有下一个时,链就结束:有改动就合并,没有改动就以最后的回复为结果。

## 交接

- 一条链共用一个 worktree 和一个分支,同一时间只有一环在跑。
- 下一环收到:链的第一条消息、上一环的结果文字、当前的提交。
- `changes: false` 和 `reviews: true` 的环不能改文件,沿用现在审查的只读规则。
- exec 环如果改了已跟踪的文件,算失败。
- `commit: "server"`:agent 结束后由服务器提交它留下的改动(给写不了 `.git` 的沙箱用)。

## 退回:只有一种回头路

- exec 环失败,或审查有 critical / major,退回给**最近的、会改文件的 agent 环**。日志末尾或问题清单作为消息发给它。
- 它改完,从它后面那一环重新走。
- 人在批准环回复一句话,等于退回,效果一样。
- 次数用完(现在的 `rounds`),停下来等人。
- 前面没有会改文件的 agent 环,直接等人。

没有条件,没有分支,没有并行,链里也不能出现循环:读配置时同一类型在一条链里出现两次就拒绝。

## 合并:不在链里,不能跳过

- 合并不是一环。只要有改动,链结束就进入合并。
- **合并前,项目的 `checks` 必须在合并后的内容上通过。** 链里漏写检查、写错顺序,都绕不过去。链里的 check 环只是为了早点发现问题。
- check 环已经在同一份内容上通过的,合并时不重复跑。
- `acceptByPerson`、`openerMayAccept`、过期的审查不能用来接受:都照旧。
- 去掉 `acceptWhenClean`:链走完且没有严重问题就合并;想让人批准,就在链里放一个 person 环。

## 编号(owner,2026-12-18)

- 整条链用一个编号,就是现在的任务编号,比如 `261217-j33r`。人和工具平时只用它。
- 每一环的编号是链的编号加序号,按打开的先后:`261217-j33r-1`(写代码)、`-2`(检查)、`-3`(审查)。
- 退回改代码时,回到原来那一环,编号和聊天都不变。之后重新走的检查和审查是新的记录,接着往下编:`-4`(检查)、`-5`(审查)。每次审查都是新的 agent 从头看。
- 序号只增加,不重用。

## 人看到什么

- 一条链在 Tasks、Inbox 和菜单栏里只占一行,标题是第一条消息的标题,状态是当前这一环的状态。
- 点开能看到每一环:agent 环是聊天,exec 环是实时输出,person 环是要批准的内容,图片直接显示。
- 只有轮到 person 环、agent 提问、退回次数用完时,才进 Inbox。
- 四段进度条要重新设计,因为环数不固定。
- 新词(类型的名字怎么显示、"环"叫什么)等设计时一起报批。

## 不做设置界面,用聊天来问和改(owner,2026-12-18)

- 类型、链、队列、检查、审查规则都不做设置页面。app 只显示任务走到哪、要人做什么。
- 人在聊天里问("现在出图任务怎么走?"),bot 或项目的聊天回答;人在聊天里说要改什么,它来改。
- 为此要给它们两个工具:读项目设置(连同每条链展开后的样子),和提出一处修改。
- 修改先以问题的形式给人看改前改后,人同意才写进 `project.json`。agent 不能自己放宽对自己的限制,比如 `acceptByPerson`、`access`、检查或批准环。
- 写之前按 schema 检查,不合格就拒绝并说明原因;写了就生效,不用重启。

## 重启和失败

- 每一环是一条任务记录,当前环和链的位置在一次写入里保存,重启后从当前环继续。
- agent 环:和现在一样恢复会话。
- exec 环:重启后整个重跑,所以命令必须可以重复跑。
- 上一环结束和下一环打开在同一次写入里,不会丢,也不会开两次。
- TLA+ 模型(`docs/tla/`)先改,检查三条:不会没通过检查就合并;一条链同时最多一环在跑;每条链最后都会结束或停下来等人。

## 队列

- exec 环也在队列里占位置。给检查一个单独的队列、限制同时跑几个,可以减少"机器太忙导致测试超时"。
- 一条链在两环之间不占位置。

## 旧配置

- 没写 `kinds` 的项目:服务器按现在的 `checks` 和 `review` 生成 code → check → review,行为不变。
- 已经开着的任务按旧规则走完,不迁移。

## 分几步做

1. 改 TLA+ 模型和 ADR。(已做)
2. 服务器:类型和链、交接、退回,先用生成的默认链替换写死的步骤,现有测试必须全过。
   - [x] 2a 设置 `kinds` 和 `defaultKind`、纯链与纯退回规则(261218-r7wg)。
   - [x] 2b-1 开场固定链、记录每一环并检查、只读显示(261218-9w9c);自定义链还不跑。
   - [x] 2b-2 agent 环、项目的 check 和它的 review 组成的链全部由链驱动:工作前的只读环和交接(261219-89vj);第二个可改文件的环、没有 check 或 review 的链、单任务 `then`、退回、共用的轮数上限、回复和批准作废(261219-wwxa)。
     还剩:
     - check 以外的 exec 环(第 3 步)、person 环和 `commit: "server"`(第 4 步)都已做。当时担心做 person 环后,回复会从任务自己的环之后退回到它之前;这不会发生:任务自己的环本身就是 agent 环,从它之后的位置往前找最近的 agent 环,最远只到它。
   - [x] 2b-3 审查是链的一环(261219-u4vf):审查和上一环结束在同一次写入里开始,用环的编号开任务,重启后接着同一环;旧记录按旧路径走完;`open_review` 在链上开下一个审查环;`read_task` 在环上显示问题清单;去掉 `acceptWhenClean`,审查没有严重问题就合并,有没有 `kinds` 都一样(owner 定的第 2 条)。
     还剩:
     - 规则 2 最后一句(人确认越过合并内容上失败的检查)和规则 5 的 Done 在 agent 环运行时直接进入合并(exec 环和 check 运行时的已在第 3 步做)。
3. [x] exec 环和它的实时输出(261219-8q7j):链里除第一环外任何位置都能放 exec 环,命令在链的 worktree 里依次跑,占自己队列的位置(队列指定 worker node 时在那台机器上跑);改了已跟踪的文件算失败,留下的未跟踪文件记下来,不挡合并;重启后同一环从第一条命令重跑;失败带着输出末尾退回,算一轮;`GET /v1/tasks/{task}/links/{link}/output` 按环的编号给输出,运行中和结束后都能读,`read_task` 给最后一个 exec 环的输出末尾;exec 环运行时的 Done、关闭和回复按规则 5;check 环已在同一份内容上通过时,合并不再重复跑。
   还剩:
   - 项目的 check 是一环,但跑法还是它自己的(在单独的 worktree 里按提交跑,失败的测试单独重跑),没有并进一般的 exec 环;名字叫 `check` 而内容不同的 exec 类型,开任务时仍然拒绝。
   - 桌面和手机还没有显示每一环的输出(第 6 步)。
   - 没写 `kinds` 的任务,合并时仍会再跑一次检查。
4. [x] person 环、`commit: "server"`(261219-c6j7):person 环可以放在链的任何位置,到了就等人,不占位置,重启后什么都不跑;只有人能批准(应用里的 Done,或开任务的会话带 `relayed: true` 转达),批准和下一环开始是同一次写入,只批准下一环,在链的最后时就是批准合并;回复退回它前面最近的 agent 环,只读的也算;批准合并之后分支上有了新提交,就重新问人;`read_task` 和 HTTP 详情在等人的那一环上给出要批准的结果、提交和改过的文件名;什么都没改时也照样问人。`commit: "server"` 的环由服务器提交 agent 留下的改动,exec 环生成的文件不算在内。
   还剩:
   - 桌面和手机还没有显示要批准的内容和图片,图片现在只给路径(第 6 步)。
   - 等人时的说明仍是"waiting for acceptance",没有写出在等哪一环;换成更清楚的一句要等 owner 批准(ADR 0002 D2)。
5. [x] 读和改项目设置的工具,给 bot 和项目的聊天用(261219-tbza):`read_project_settings` 和 `propose_settings_change`;只有会话名是 `project-<项目>` 或 `bot-<名字>` 的令牌能看到;写文件只由人的回答触发。还剩:
   - 项目聊天的 agent 现在要人手工发令牌(`serve token --session project-<项目>`),服务器还没有自动给项目聊天和 bot 聊天接上这两个工具。
   - 选项"Apply"和"Do not apply"这两个词等 owner 批准(ADR 0002 D2)。
   - 桌面和手机上多行改前改后的问题卡片还没有设计。
   - `project.schema.json` 在运行时由代码对照:提出的设置改动若带来新的不符合 schema 之处就被拒绝(`src/tasks/settings-schema.ts`);读取器读文件时不按它校验,读取器是准的。
6. [x] 桌面(261219-cek7):一条链一行、点开看每一环、显示图片,不做设置页面。任务列表的每个任务带 `progress`(每一环走到哪、跑过几次),`GET /v1/tasks/{task}/links/{link}/files` 给一环改过的文件名,`GET /v1/tasks/{task}/file` 给这条链的分支在某个提交上的一个文件。iOS 还是原来的样子。
7. tkrs 搬过来(等 owner 说)。

正在排队的 `261217-h2x9`("in review")会被第 2 步取代一部分;它很小,又能马上改善 Inbox,先做。

## owner 定的(2026-12-18)

1. plan 之后默认要人批准。
2. 链走完且没有严重问题就自动合并;想要人批准,就在链里写 person 环。
3. 出图后接 code 时,图片和代码一起合并:一条链只有一个分支。

## TLA+ 检查(2026-12-18)

模型在 `docs/tla/Chains.tla`,按 2026-12-18 定下的 15 条规则改了可建模的部分;没有建模的部分在下面"模型范围"里写明。自己的检查文件是 `ChainsMC.tla` 与 `.cfg`、`ChainsMC2.tla` 与 `.cfg`、`ChainsMC3.tla` 与 `.cfg`。旧的 `Tasks.tla` 和 `MC*.tla`、`MC*.cfg` 没有改。本机有 Java 11.0.11 和 TLC2 2.19(08 August 2024 的 `tla2tools` jar,在本地缓存里,没有安装任何东西);运行方式:

```sh
java -cp <tla2tools.jar> tlc2.TLC -config ChainsMC.cfg ChainsMC
```

(另两个是 `ChainsMC2.cfg ChainsMC2`、`ChainsMC3.cfg ChainsMC3`;都给 TLC 传了仓库外的 `-metadir`,仓库里没有 `states/` 目录。)

### 规模与状态数

三个配置都检查下面九条不变式和一条活性性质:`CheckedOnMain`、`OneLinkRunning`、`OneOpenPerEnd`、`FreshApproval`、`NoPlaceBetweenLinks`、`HeldIsRunningLink`、`ReturnTargetIsValid`、`RoundsBounded`、`QueueCap` 和 `Liveness`。下面都是完整跑完、没有报错的结果:

| 配置 | 链 | 队列容量 | 界限 | 生成状态数 | 不同状态数 | 图深度 | 用时 |
|---|---|---|---|---:|---:|---:|---:|
| `ChainsMC` | a: code→review; b: code→look | q=1, review=1 | Rounds=1, Rev=2, Steps=1, Crashes=1, Events=4, PersonActs=2 | 889,634 | 311,954 | 43 | 51s |
| `ChainsMC2` | a: plan→look→code; b: code→check→look→review | q=2, checks=1, review=1 | Rounds=1, Rev=2, Steps=1, Crashes=1, Events=8, PersonActs=2 | 143,236 | 43,954 | 46 | 8s |
| `ChainsMC3` | a: plan→look→code→check→review | q=1, checks=1, review=1 | Rounds=1, Rev=2, Steps=1, Crashes=1, Events=8, PersonActs=3 | 16,584 | 7,302 | 42 | 2s |

`ChainsMC2` 的 b 原来是 code→check→review→look,现改为 code→check→look→review,这样 person 环在所有会改文件的环之后但不在链尾,能检查第 6 条。模型范围:模型没有建 `acceptByPerson`、`openerMayAccept`、多个任务合成一次主分支检查、文件通配符和 `commit: "server"` 的字段;第 10 条只建模了一条链一次写主分支和按确切合并内容复用检查,没有建一次检查盖多个任务的批量证书;第 11 条只建模了写主分支和标完成的分步与幂等恢复,没有建 `commit: "server"` 的提交与会话恢复;规则 13 只建模了 agent 提问后等人、回答后同一环继续,没有建 agent 失败和会话恢复失败时重试一次再等人的路径;第 12、15 条没有模型改动,按设计文字报告。内容 id 按提交和合并内容分配(每次新提交和新合并内容都不同,比“树的哈希相同”更严格,所以只会多跑检查,不会漏检查)。

### 每条性质需要的建模

1. 检查过的内容才合并(`CheckedOnMain`):每个分支提交和每个合并后的内容都有精确的内容 id;`passed` 记录项目 checks 在哪个 id 上通过;链路 check 环通过只记当前 head。`overrode` 记人显式确认越过的那个确切合并内容 id,只由 `PersonOverride` 设置(可从 `pending` 或 `merging` 确认失败合并检查,并清掉 `checkFail`);`PersonAccept`(Done)不设置 `overrode`,所以 Done 不能越过失败检查。性质检查 `overrode` 有值时 `checkFail = "none"`,也检查 `main` 要么是初始内容,要么等于某条链已通过的 `mergedAt`;主分支一动,另一条链的 `MergeWrite` 会清掉等待/合并中的 `checkFail` 和 `overrode`,新内容要重新检查。状态加 `landed`:`MergeWrite` 只写一次主分支并记 `mergedAt`, `MergeMarkDone` 再标完成;所以 `mergedAt` 一旦有值,链就在 `landed` 或 `done`,崩溃后也不会再写主分支。
2. 一条链同时一环、一次结束只开下一环一次(`OneLinkRunning`、`OneOpenPerEnd`):`active` 是当前运行的环集合,成功结束和打开下一环在同一步;`goodEnds` 和 `nextOpens` 是事件计数器。`Crash` 可在任何状态发生,只清运行中环节的进度,不清持久链状态;界内允许有限次崩溃。为有限状态,事件计数器封顶(`MaxEvents`)。
3. 不使用旧提交上的审查或人的批准(`FreshApproval`):`authKind` 和 `authCommit` 记合并所依据的批准类型和提交;任何新提交和任何退回都清掉旧批准、Done 和审查结果(`reviewMajor`/`majorOK` 也清掉);合并检查和写主分支要求 `authCommit = head`。主分支移动不会让读分支 head 的审查或批准过期(审查仍绑 head);合并检查才绑合并内容。`FreshApproval` 还检查第 6 条:只有位于所有会改文件环之后的 person 环才记合并批准,中间 person 环只批准下一环;链尾有这种 person 环时,合并必须用人的批准或 Done,链尾没有时才自动合并或按最后 review 的审查结果合并。显式 Done 记 `auth` 和当前 head,换提交或退回即失效。
4. 链最终结束或等人(`Liveness`):每条链要求 `[]<>(phase ∈ {done, pending, closed})`,即从任何时刻起最终又会结束或等人,不能永远卡在 running 或 merging。公平性假设是:每条链的内部步骤(开环、步进、结束、退回、问答、合并检查、写主分支、标完成)的析取满足强公平(strong fairness);崩溃只发生有限次(`MaxCrashes`);人的动作只发生有限次(`MaxPersonActs`),因为第 4 条下人的回复清零 `rounds`,人可以靠无限次回复让链永不结束。没有哪个人、agent 或命令在公平运行里永远行动或永远沉默:自动退回有 `MaxRounds` 上限(`RoundsBounded` 要求每条链的 `rounds ≤ MaxRounds`,只有人的回复把它清零而不计数),运行中环节的步数和环数有界,内部公平保证不沉默;人一直不回答时链停在 `pending`,满足性质。所有计数器有界,状态有限。
5. 两环之间和等待、结束时都不占队列位置(`NoPlaceBetweenLinks`、`HeldIsRunningLink`、`QueueCap`):`held` 显式记队列位置,只有运行中的 agent 或 exec 环在 `StartInternal` 置位;结束、退回、等批准、提问、合并、landed、完成都在同一步清掉;`HeldIsRunningLink` 要求有位置就必是运行中的 agent/exec 环,所以 pending、queued、merging、landed、done 或 person 环都不能占位置;`NoPlaceBetweenLinks` 仍要求排队的两环之间不占位置;`Places(q)` 按 `held` 计数并受 `Cap[q]` 限制。崩溃不丢运行中环已占的持久位置。排队链收到人的回复不改状态、也不占位置、不改 `rounds`。
6. 退回目标(`ReturnTargetIsValid`):`waitWhy` 记退回是自动的、人的回复、提问后的继续,还是带回基点的回复。自动退回(exec 失败、review major、合并检查失败、合并冲突)落到会改文件的 agent 环(合并失败按当前或更早最近的);人的回复落到最近的 agent 环,包括 `changes: false` 的 plan,不含 review;从 `pending` 的合并冲突/失败回复和 `merging` 的回复把 `rebase` 置为 `base ≠ main`,这样重新提交会把基点更新为当前 main;排队未开始的回复不改状态也不改 `rounds`;运行中的 agent 环收到回复继续跑,运行中的 exec 或 review 停止并退回;用完轮数后停在 `pending` 的人仍可回复,回复把 `rounds` 清零。agent 提问会释放位置进入 `pending`,人回答后同一环重新排队继续跑。

### 故意的破坏(变异)检查

每次只改坏 `docs/tla/Chains.tla` 一处(有的把同一动作里的一个判断改坏),跑 TLC,看到报告后恢复;每次都是完整跑完该次检查(没有超时)。

| 序号 | 改坏的地方 | 跑的配置 | TLC 报告 |
|---|---|---|---|
| M1 | 第 1 条:person 环的回复只用更早的会改文件 agent 环,没有目标时退回当前 person 环(plan 不能重做) | ChainsMC3 | `Invariant ReturnTargetIsValid is violated`(104 生成,48 不同状态) |
| M2 | 第 2 条:`MergeWrite` 去掉“检查通过或人在确切内容上越过”的前提 | ChainsMC3 | `Invariant CheckedOnMain is violated`(428 生成,180 不同状态) |
| M3 | 第 3 条:合并冲突退回不更新基点也不增加 `rounds`,一直循环不等人 | ChainsMC | `Temporal properties were violated`(Liveness;1,361,297 生成,504,660 不同状态) |
| M4 | 第 4 条:review major 自动退回不增加 `rounds` | ChainsMC3 | `Temporal properties were violated`(Liveness;22,683 生成,9,256 不同状态) |
| M5 | 第 5 条:`PersonAccept` 停运行中的环时不清 `active` | ChainsMC3 | `Invariant OneLinkRunning is violated`(10 生成,10 不同状态) |
| M6 | 第 6 条:最后一个 person 环不记合并批准 | ChainsMC | `Invariant FreshApproval is violated`(744 生成,274 不同状态) |
| M7 | 第 11 条:`Crash` 把已经写主分支的 landed 链放回 merging | ChainsMC3 | `Invariant CheckedOnMain is violated`(691 生成,293 不同状态) |
| M8 | 新不变式:`ToPending` 不放下队列位置 | ChainsMC3 | `Invariant HeldIsRunningLink is violated`(1,812 生成,781 不同状态) |
| M9 | 第 9 条:`PersonAccept` 不记人对当前提交 review major 的确认 | ChainsMC3 | `Temporal properties were violated`(Liveness;16,420 生成,7,206 不同状态) |
| M10 | 第 3 条:从 `pending` 合并冲突/失败回复不设 `rebase` | ChainsMC | `Invariant ReturnTargetIsValid is violated`(16,591 生成,5,181 不同状态) |
| M11 | 第 2 条:让 `PersonAccept` 再设置 `overrode`,Done 就能越过失败检查 | ChainsMC3 | `Invariant CheckedOnMain is violated`(568 生成,239 不同状态) |
| M12 | 第 13 条:agent 提问进入 `pending` 时仍占队列位置 | ChainsMC3 | `Invariant HeldIsRunningLink is violated`(8 生成,8 不同状态) |
| M13 | 第 13 条:回答 agent 提问时排到下一环而不是原环 | ChainsMC3 | `Invariant ReturnTargetIsValid is violated`(30 生成,19 不同状态) |
| M14 | 第 5 条:排队链收到回复时占了队列位置 | ChainsMC3 | `Invariant NoPlaceBetweenLinks is violated`(3 生成,3 不同状态) |
| M15 | 第 5 条:排队链收到回复时改变 `rounds` | ChainsMC3 | `Invariant RoundsBounded is violated`(3 生成,3 不同状态) |
| M16 | 第 5 条:运行中的 agent 环收到回复时停下改回排队(而不是继续跑) | ChainsMC3 | `Invariant OneLinkRunning is violated`(9 生成,9 不同状态) |
| M17 | 第 4 条:运行中的 agent 环收到回复时增加 `rounds` 而不是清零 | ChainsMC3 | `Invariant RoundsBounded is violated`(36 生成,23 不同状态) |
| M18 | 第 4 条:`pending` 中的人回复增加 `rounds` 而不是清零(zero) | ChainsMC3 | `Invariant RoundsBounded is violated`(491 生成,205 不同状态) |
| M19 | 第 5 条:运行中的 exec/review 收到回复后退回它自己而不是更早的 agent 环 | ChainsMC3 | `Invariant ReturnTargetIsValid is violated`(406 生成,164 不同状态) |
| M20 | 第 3 条:`merging` 中的人回复不设 `rebase` | ChainsMC | `Invariant ReturnTargetIsValid is violated`(31,318 生成,9,851 不同状态) |
| M21 | 第 6 条:还有会改文件环在后时,person 环也记成合并批准 | ChainsMC3 | `Invariant FreshApproval is violated`(1,176 生成,470 不同状态) |
| M22 | 第 5 条:`PersonClose` 不停运行中的环,留下 `active` | ChainsMC3 | `Invariant OneLinkRunning is violated`(11 生成,10 不同状态) |
| M23 | 第 2 条:`PersonOverride` 记下越过但不清掉 `checkFail` | ChainsMC3 | `Invariant CheckedOnMain is violated`(567 生成,236 不同状态) |

M1 到 M23 也记在 `MUTATIONS.md`。

### 设计没有决定或决定错的地方

下面每条后面是建议写进 ADR 的规则。

1. `changes: false` 的 agent 环(如 plan)退不回去。设计说退回“最近的、会改文件的 agent 环”,而 plan 不改文件;人在 plan 后的批准环回复一句时,模型里找不到退回目标,链直接停下等人,plan 永远不能重跑。建议:人批准环的回复退回最近的 agent 环,包括 `changes: false` 的 plan;exec 失败和审查 major 的退回仍只找会改文件的 agent 环。
2. 合并时项目 checks 失败后没有规则。设计只规定合并前必须在合并内容上通过,没有说失败后退回哪个环、是否计 `rounds`、没有更早的会改文件 agent 时怎么办、人怎样越过。模型暂按“退回最近的(含当前)会改文件 agent,计一轮,否则或用完则等人;人可按当前确切内容确认越过”来跑。建议明确写入 ADR,并说明人确认只对当前合并内容有效,主分支再动就要重跑检查。
3. 合并冲突在链里退到哪一环没有说。旧 D3 只说“回到 working”,但新链设计的回头路只列了 exec 失败、审查 major、人回复。若链尾是 review 或 person,冲突后先退回哪个环?建议:退回链尾(含链尾若本身会改文件)最近的会改文件 agent 环,计一轮,它后面的 check、review、person 全部重跑,清掉旧批准和审查,并把分支基点更新到当前 main;没有目标或次数用完就等人。
4. `rounds` 的范围和计数对象不清楚。旧的 `rounds` 是自动审查的轮数;新链上可能有多个 exec fail、多个 review major、person 回复、合并冲突、合并检查失败。是否共用一条链的总次数、person 回复是否清零重算(旧 D6 说人的回复开新系列)、合并冲突和合并检查失败算不算,都没有说。模型用每条链共用一个上限,每次退回加一,person 回复也消耗次数,批准不重置。建议:一条链一个总上限,所有退回(含 person 回复、冲突、合并检查失败)都计一次;只有新任务新链才清零(若保留旧 D6 的“人回复清零”,要明确写出人可以靠反复回复让链永不等人)。
5. 人在运行中的环上回复、接受或关闭时做什么没有定。设计说人在任何时刻(包括 exec 或 review 运行时)可以关闭、回复、接受,但没说是否杀掉正在跑的环、丢掉输出、跳到哪一环、是否跳过后面还没跑的环、合并写主分支前关闭是否取消合并。模型采用:回复取消当前环并退回(当前是会改文件 agent 就退回它,否则退回它之前最近的会改文件 agent),接受取消当前环并在当前 head 结束整条链(跳过余下环),关闭取消并绝不写主分支。建议明确这些规则,并说运行中的 exec 或 agent 被取消时它的结果丢弃、不能留下提交。
6. 最后一个环之前的 person 环批准的是交接还是最终合并。`plan→approve→code` 里 approve 批准的是 plan,不是后面的代码;若只在链里放了中间 person 环,链尾仍自动合并。模型把 person 环当作批准下一环(以及最后一环时的合并依据),中间的 person 批准不当作最终合并批准。建议明确:person 环只批准下一环;最终合并要人批准就把 person 环放在最后(且在任何会改文件的环之后),否则链尾自动合并。
7. 人批准或显式 Done 过期后由谁清掉没有说。链因为冲突、失败或人回复退回后,分支会有新提交;旧的人批准(包括链中 person 环的批准和人按的 Done)必须作废。模型在换提交和退回时清批准,最后合并要求 `authCommit = head`。建议明确:任何新提交或退回都清掉所有旧批准和旧审查;链尾 person 或 review 在退回后必须重跑重问;显式 Done 只对按下时的确切提交有效,新提交后必须重新批准(除非链本身无需人批准而自动合并)。
8. 主分支移动时旧审查算不算过期没有说清。D6 的过期审查比的是任务 head 提交;新设计只说“旧提交上的审查不能用来接受”。若主分支移动、分支 head 不变但合并后内容变了,审查读的是分支改动而非主分支新增内容。模型把审查绑定分支 head 提交,同时把项目 checks 绑定确切的合并后内容。建议写明:审查证书绑定它读的分支 head 提交;合并内容一因主分支移动而变化,合并检查必须在新内容上通过;如果要求审查也覆盖合并后的全部内容,就要把审查证书绑定合并内容并在主分支移动后重跑审查。
9. 审查 major 后人的接受和 `pastReviewFindings` 没有规则。设计说 major 退回、次数用完等人,又说过期审查不能用来接受“照旧”;旧 D6 允许人确认后越过 critical 或 major,opener 不能。新模型没有跟踪“旧提交上的 major 结论”与“我在当前提交上确认越过 major”;人接受后只要 checks 通过仍可合并。建议保留旧 D6 的规则并写进新链设计:major 结论绑定它读的确切提交;人只能显式确认在当前提交上越过 major,opener 不能;换提交后旧的 major 结论不再阻止也不再授权。
10. 两条链差不多同时合并、一次 check 盖多个任务时没有失效规则。旧 D9 允许合并检查一次覆盖多个任务;链设计要求检查通过“合并后的内容”且同一内容才跳过。若两条链一起在一份合并内容上通过检查,然后其中一条被关闭、退回或主分支又动,剩下那条现在要合并的内容已经不同,不能复用那次通过。模型给每个确切合并内容一个 id,变了就重跑。建议:合并队列串行写主分支;一次批量检查的证书记录确切的 base main 和分支提交集合;集合或 base 有变就作废,剩下的链各自或重新成批检查;冲突的链回第 3 条。
11. 合并和 `commit: "server"` 在崩溃时的原子性没有说。设计只说“上一环结束和下一环打开同一次写入”,没说合并检查结果、写主分支和标记链完成是否同一次持久写入,也没说 `commit: "server"` 的提交和结束环记录是否原子。崩溃若发生在主分支已写但链还没标记完成之间,重启可能重复合并或把已合并内容再检查一遍;若发生在服务端提交之后、环结束之前,重启可能再开 agent 会话并重复提交。建议:合并候选的确切内容(分支提交、base main 或合并内容 id)和通过结果持久保存;写主分支和标记链完成用同一次持久写入,或用链 id 做幂等键,重启看到主分支已含它就当完成;`commit: "server"` 的提交哈希与环结束和下一环打开同一次写入,重启先看工作区是否已有该提交,不重复提交。
12. exec 环重启重跑的前提没有强制规则。设计说 exec 重启后整个重跑所以命令必须可重复跑,但服务器不能保证外部副作用(发布、上传、发消息)可重复;exec 只检查已跟踪文件没被改,也不管未跟踪或忽略文件。建议:把“exec 命令必须可重复、且不得依赖或留下工作区外或未跟踪的副作用”写成明确约束;服务器重跑前清理或记录未跟踪文件,重跑后发现已跟踪文件变化按失败处理,并在文档里提醒命令不要做不可重复的外部动作。
13. agent 环失败、提问或停不下来时的去向没有说。设计只规定了 exec 失败、审查 major、人回复这三种退回;agent 环出错、问问题、崩溃后会话恢复不了怎么办没有写。模型只让 agent 环成功提交或不提交,假设它不会沉默;提问等人在 `pending` 满足性质。建议:agent 提问进入等人(当前环 pending),人回复后重跑或继续当前环;agent 会话恢复失败或出错时按失败处理退回或等人,不能自动无限重试。
14. Person 环和合并占不占队列位置没有在链设计里写全。旧 D8 说 pending 和合并不占位置,链设计只说 exec 环占位置、两环之间不占位置,没明说 person 环等待和链尾合并占不占;也没说崩溃时运行中环的队列位置如何恢复(持久恢复还是重新排队)。模型采用:只有运行中的 agent 或 exec 环占位置,person 等待、排队、合并、完成都不占;崩溃后运行中的环仍算占着位置。建议明确写出这三类都不占位置,并规定重启时由持久记录重建占位,仍受队列容量限制。
15. 配置约束和 `acceptByPerson`、`openerMayAccept` 在链里的适用范围。设计拒绝同一类型在一条链出现两次,模型只假设给它的链定义已经满足;`acceptByPerson` 和 `openerMayAccept` 说“照旧”,但链里有多个会改文件的环时,要检查的是整条链从主分支分叉到当前提交的所有改动,而且换提交或主分支移动后旧的接受也要失效。建议明确:配置读取时拒绝重复类型和空链;最终合并时对整条链的改动重算 `acceptByPerson`,匹配时只有人和 relay 能接受;opener 授权仍按旧规则绑定当前确切提交,换提交要重新授权。

## 模型查出的 15 处:定下的规则(2026-12-18)

编号对应上一节"设计没有决定或决定错的地方"。4、5、8 是 owner 定的,其余是 lead 定的。和上面的正文不一致时,以这里为准;写 ADR 时一起改。

1. **人在批准环回复**:退回最近的 agent 环,`changes: false` 的也算(plan 可以重做)。exec 失败和审查的 critical / major 仍只退回最近的、会改文件的 agent 环。
2. **合并前项目 checks 失败**:退回最近的、会改文件的 agent 环,算一轮,它后面的环全部重跑。没有这样的环或轮数用完,等人。人可以确认越过失败的检查,只对当前这份合并内容有效,主分支再动就要重跑。
3. **合并冲突**:和 2 一样退回、算一轮;分支基点更新到当前 main,旧的批准和审查清掉。
4. **轮数(owner)**:一条链的自动退回共用一个上限(exec 失败、审查 major、合并检查失败、合并冲突各算一轮)。人的回复不算轮数,并把计数清零。
5. **人在环运行时的动作(owner)**:
   - Done:停掉当前环,跳过后面没跑的环,在当前提交上进入合并;项目 checks 仍然必须通过。有未解决的 critical / major 时要人再确认一次。
   - 关闭:停掉当前环,绝不写主分支。
   - 回复:当前环是 agent 环,就发给它的会话;是 exec 环或审查,就停掉它并按 1 退回。
   - 被停掉的环结果作废,不留下提交。
   - 轮数用完后人仍然可以回复(回复清零);排队中的链收到回复,只是多一条消息,不算轮数,也不改变状态。
6. **person 环批准什么**:只批准下一环。要在合并前由人批准,就把 person 环放在链的最后(在所有会改文件的环之后);否则链尾自动合并。
7. **批准何时作废**:任何新提交或退回,都清掉旧的批准、Done 和审查结论;退回后链尾的 person 环和审查要重做。Done 只对按下时的那个提交有效。
8. **主分支变了(owner)**:审查不重做。审查绑定它读的分支 head 提交;主分支移动只让合并检查在新的合并内容上重跑。
9. **越过审查的严重问题**:沿用 D6。major 结论绑定它读的提交;只有人能显式确认在当前提交上越过,opener 不能;换提交后旧结论既不阻止也不授权。
10. **同时合并**:写主分支一个一个来。一次检查覆盖多个任务时,记录确切的 base 和分支提交集合;集合或 base 变了就作废,重新检查。
11. **崩溃时的原子性**:合并候选的确切内容和检查结果持久保存;写主分支和标记链完成以链的编号去重,重启时看到主分支已含它就当作完成。`commit: "server"` 的提交哈希和环结束、下一环打开在同一次写入里,重启先看提交是否已在,不重复提交。
12. **exec 命令**:必须可以重复跑。重跑后已跟踪文件有变化算失败。文档写明:不要在 exec 环里做发布、上传、发消息这类不能重复的事。
13. **agent 环出错或提问**:提问就等人,人回答后当前环继续。出错或会话恢复不了算失败:按现在的规则续一次,再不行就等人,不无限重试。
14. **队列位置**:只有运行中的 agent 环和 exec 环占位置。person 环等待、排队、等人、合并、完成都不占。重启时按持久记录重建占位,仍受队列容量限制。
15. **配置和接受**:读配置时拒绝同一类型在一条链里出现两次,也拒绝空链。合并时按整条链从分叉点到当前提交的全部改动计算 `acceptByPerson`;opener 的授权绑定当前提交,换提交要重新授权。

审查 `261218-e8kg` 对模型提的两处(`PersonReply` 和第 5 条不一致;`NoPlaceBetweenLinks` 只查了排队中的链)在改模型的任务里一起改。
