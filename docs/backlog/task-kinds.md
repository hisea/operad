# 任务类型和任务链

状态:owner 已同意(2026-12-18),还没有做。先用 TLA+ 模型验证,再改 ADR 0001 D3 和 ADR 0002 D3、D5、D6、D8、D9;ADR 的改动和代码一起合并。在那之前,现行 ADR 仍然有效。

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

1. 改 TLA+ 模型和 ADR。
2. 服务器:类型和链、交接、退回,先用生成的默认链替换写死的步骤,现有测试必须全过。
3. exec 环和它的实时输出。
4. person 环、`commit: "server"`。
5. 读和改项目设置的工具,给 bot 和项目的聊天用。
6. 桌面:只做一条链一行、点开看每一环、显示图片(先出设计),不做设置页面。
7. tkrs 搬过来(等 owner 说)。

正在排队的 `261217-h2x9`("in review")会被第 2 步取代一部分;它很小,又能马上改善 Inbox,先做。

## owner 定的(2026-12-18)

1. plan 之后默认要人批准。
2. 链走完且没有严重问题就自动合并;想要人批准,就在链里写 person 环。
3. 出图后接 code 时,图片和代码一起合并:一条链只有一个分支。

## TLA+ 检查(2026-12-18)

模型在 `docs/tla/Chains.tla`,自己的检查文件是 `ChainsMC.tla` 与 `.cfg`、`ChainsMC2.tla` 与 `.cfg`、`ChainsMC3.tla` 与 `.cfg`。旧的 `Tasks.tla` 和 `MC*.tla`、`MC*.cfg` 没有改。本机有 Java 11.0.11 和 TLC2 2.19(08 August 2024 的 `tla2tools` jar,在本地缓存里,没有安装任何东西);运行方式:

```sh
java -cp <tla2tools.jar> tlc2.TLC -config ChainsMC.cfg ChainsMC
```

(另两个是 `ChainsMC2.cfg ChainsMC2`、`ChainsMC3.cfg ChainsMC3`;都给 TLC 传了仓库外的 `-metadir`。)

### 规模与状态数

三个配置都检查六条不变式(`CheckedOnMain`、`OneLinkRunning`、`OneOpenPerEnd`、`FreshApproval`、`NoPlaceBetweenLinks`、`QueueCap`)和一条活性性质(`Liveness`)。下面都是完整跑完、没有报错的结果:

| 配置 | 链 | 队列容量 | 界限 | 生成状态数 | 不同状态数 | 图深度 | 用时 |
|---|---|---|---|---:|---:|---:|---:|
| `ChainsMC` | a: code→review; b: code→look | q=1, review=1 | Rounds=1, Rev=2, Steps=1, Crashes=1, Events=4 | 3,736,902 | 760,602 | 35 | 1m19s |
| `ChainsMC2` | a: plan→look→code; b: code→check→review→look | q=2, checks=1, review=1 | Rounds=2, Rev=3, Steps=2, Crashes=2, Events=16 | 3,205,909 | 662,202 | 69 | 1m14s |
| `ChainsMC3` | a: plan→look→code→check→review | q=1, checks=1, review=1 | Rounds=1, Rev=2, Steps=1, Crashes=1, Events=8 | 2,413 | 836 | 28 | 2s |

模型里没有建 `acceptByPerson`、`openerMayAccept`、多个任务合成一次主分支检查、文件通配符和 agent 提问的字段;这些点在第 3 节按设计文字报告。内容 id 按提交和合并内容分配(每次新提交和新合并内容都不同,比“树的哈希相同”更严格,所以只会多跑检查,不会漏检查)。

### 每条性质需要的建模

1. 检查过的内容才合并(`CheckedOnMain`):每个分支提交和每个合并后的内容都有精确的内容 id;`passed` 记录项目 checks 在哪个 id 上通过;链路 check 环通过只记当前 head;`mergedAt` 记下写入主分支的 id。主分支一动,`head` 与 `main` 组合出的合并内容 id 就变,旧的 `passed` 自然不能复用。人越过失败检查时,`overrode` 只在失败检查针对当前确切内容时置位,换内容就清掉。
2. 一条链同时一环、一次结束只开下一环一次(`OneLinkRunning`、`OneOpenPerEnd`):`active` 是当前运行的环集合,成功结束和打开下一环在同一步(不在两环之间留半个状态);`goodEnds` 和 `nextOpens` 是事件计数器。`Crash` 可在任何状态发生,只清运行中环节的进度,不清持久链状态;界内允许有限次崩溃。为有限状态,事件计数器封顶(`MaxEvents`)。
3. 不使用旧提交上的审查或人的批准(`FreshApproval`):`authKind` 和 `authCommit` 记合并所依据的批准类型和提交;审查 clean 或最后一个 person 环批准时记当前 head;任何新提交或退回都清掉旧批准;`MergeDo` 要求 `authCommit = head`,性质检查 `merging` 和 `done` 状态。显式 `Accept` 同样记 head 并在换提交时失效。
4. 链最终结束或等人(`Liveness`):每条链要求 `[]<>(phase ∈ {done, pending, closed})`,即从任何时刻起最终又会结束或等人,不能永远卡在 running 或 merging。假设的公平性是:每条链的内部步骤(开环、步进、结束、退回、合并检查、合并)的析取满足强公平(strong fairness);崩溃只发生有限次(`MaxCrashes`);没有永远沉默的 agent 或命令(运行中的环总有步进或结束步骤可走)。不强迫人的动作,所以人可以永远不答,链停在 pending 满足性质。重试次数有界,所有计数器有界,状态有限。
5. 两环之间不占队列位置(`NoPlaceBetweenLinks`、`QueueCap`):`held` 显式记队列位置,只有运行中的 agent 或 exec 环在 `StartInternal` 置位;结束并打开下一环(`OpenNext`)在同一步清掉;person 环、等批准、排队等待、合并、完成都不占位置;`Places(q)` 按 `held` 计数并受 `Cap[q]` 限制。崩溃不丢运行中环已占的持久位置。

### 故意的破坏(变异)检查

每次只改坏 `docs/tla/Chains.tla` 一处,跑 TLC,看到报告后恢复;每次都是完整跑完该次检查(没有超时)。

| 序号 | 改坏的地方 | 跑的配置 | TLC 报告 |
|---|---|---|---|
| M1 | `MergeDo` 去掉“通过检查或人越过失败检查”的前提 | ChainsMC | `Invariant CheckedOnMain is violated`(318 生成,176 不同状态) |
| M2 | `OpenNext` 不清掉旧环的 `active` | ChainsMC | `Invariant OneLinkRunning is violated`(27 生成,21 不同) |
| M3 | `Crash` 为运行中的链多加一次 `nextOpens` | ChainsMC | `Invariant OneOpenPerEnd is violated`(35 生成,25 不同) |
| M4 | 最后一个 review 记 `authCommit = base`(旧提交) | ChainsMC | `Invariant FreshApproval is violated`(1,094 生成,467 不同) |
| M5 | 最后一个 person 批准记 `authCommit = base`(旧提交) | ChainsMC | `Invariant FreshApproval is violated`(908 生成,374 不同) |
| M6 | `QueueAt` 不增加 `rounds`(重试次数永不用完) | ChainsMC3 | `Temporal properties were violated`(Liveness;8,918 生成,2,722 不同) |
| M7 | `OpenNext` 结束时仍保留旧环的 `held` | ChainsMC | `Invariant NoPlaceBetweenLinks is violated`(27 生成,21 不同) |
| M8 | `StartInternal` 去掉队列容量上限检查 | ChainsMC | `Invariant QueueCap is violated`(23 生成,19 不同) |

M1 到 M8 也记在 `MUTATIONS.md`。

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
