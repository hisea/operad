# 给设计会话:新建和修改 Bot(桌面)

2026-12-20,lead 写,owner 已同意方向(见 `bot-chat.md`)。请照现有的设计语言画,不要发明新的组件:设置页(`Settings`)的 680px 单列和分组,药丸控件,56px 顶栏,`Composer` 的菜单。

## 背景

一个 Bot 是一个不结束的聊天,有自己的文件夹、记忆、agent 和权限。现在只能手写配置文件,应用里不能建。owner 目前一个 Bot 都没有,所以第一眼看到的是"空"的样子。

## 要画的

1. **侧栏。** "Bots" 这一组的标题右边有一个加号,鼠标经过或键盘选中时明显一些。没有 Bot 时,这一组仍然在,加号仍然看得到。72px 的窄侧栏里也要有办法新建。
2. **新建 Bot。** 点加号后,在右边那张纸上打开,不用弹窗。从上到下:
   - 名字:任何文字,中文也行。
   - Agent、模型、effort:三个选择。换 agent 后,模型和 effort 的选项跟着变;不选就用 agent 自己的默认值。有的 agent 没有 effort,这时不显示这一项。
   - 权限:四档选一,每档一行说明(见下面的表)。默认第三档。
   - 技能:从 `~/.agents/skills` 里勾选,默认一个都不勾;也可以添加别的文件夹。owner 有三十个左右,名字和一行说明都要看得到,要能按名字找。
   - 文件夹:默认在 operad 自己的文件夹里,平时收起来,只有一行字;点"换一个"才选别的。
   - 底部两个按钮:取消、新建。名字没填时不能点新建。建好后直接打开它的聊天。
3. **Bot 的设置。** 同一页的另一种状态:从 Bot 聊天的顶栏进入。改了立刻生效,没有保存按钮。多两样:
   - 换 agent 时说明:会开始新的对话,记忆和以前的聊天都在。
   - 最下面是移除:说明它的文件夹留在磁盘上。点了先问一次。
4. **出错时。** 名字已经有了;文件夹已被另一个 Bot 使用;所选的 agent 没有登录或没装。错误写在那一项下面,不弹窗。
5. **聊天里的权限菜单。** `Composer` 第 5 种状态的菜单里已有 Access。画出四档展开的样子,并分清两件事:菜单里改的只对这个聊天有效,设置里改的是默认值。选最宽的一档时要更显眼,但不多问一次。

每一块都要浅色和深色;新建 Bot 那页另外要一张中文的。窄窗口(640px)要一张新建 Bot。

6. **定时任务的一行。** 在 Tasks 页里,和普通任务放在一起但一眼能分开:标题、规则("每天 09:00""工作日 18:30")、下一次的时间、上一次的结果。点开是它以前每次的列表。暂停时的样子也要。板名 `TasksScheduled`、`TasksScheduledDark`。
7. **聊天里的添加项目。** Bot 提议把一个文件夹加成项目时的卡片:文件夹、测试命令、谁来写代码,两个选择(添加、不添加)。用现有的问题卡片。板名 `BotAddProject`。

不画:第三方 MCP 服务器和"用我自己的 agent 设置"(以后的一步,但请在设置页留出能再加两组的位置),手机。

## 权限的四档

| 服务器里的名字 | 不问就能做 | 草案 EN | 草案 中文 |
|---|---|---|---|
| `plan` | 读文件,只读的命令;要写时先问 | Read only | 只读 |
| `ask` | 读文件;每次写和每个命令都先问 | Ask first | 先问我 |
| `edits` | 读写自己文件夹里的文件;命令先问 | Edit its folder | 可改自己的文件夹 |
| `full` | 除了明确禁止的,都直接做 | Full access | 完全放开 |

codex 和 grok 只能用 `full`:选了它们,另外几档不能选,旁边写一行原因(Codex works only with full access. / Codex 只能用"完全放开"。)。

**owner 定了三档(2026-12-20):** 先问我(`plan`)、可改自己的文件夹(`edits`,默认)、完全放开(`full`)。下面这句是当时的问题。

`plan` 和 `ask` 差别很小(只读的命令问不问)。如果画出来觉得人分不清,请提议合并成三档。

## 文字(草案,owner 还没有批准)

| EN | 中文 |
|---|---|
| New bot | 新建 Bot |
| Name | 名称(已批准) |
| Model | 模型(已批准) |
| Effort | 思考强度 |
| Default | 默认 |
| Access | 权限 |
| Skills | 技能 |
| Find a skill | 查找技能 |
| Add a folder… | 添加文件夹… |
| Folder | 文件夹 |
| Change… | 更换… |
| Create | 新建 |
| Cancel | 取消(已批准) |
| Remove | 移除(已批准) |
| Remove this bot? Its folder stays on this computer. | 移除这个 Bot?它的文件夹会留在这台电脑上。 |
| Changing the agent starts a new chat. The bot keeps its memory. | 更换 Agent 会开始新的对话,Bot 的记忆会保留。 |
| A bot with this name exists. | 已有同名的 Bot。 |
| Another bot uses this folder. | 这个文件夹已被另一个 Bot 使用。 |
| For this chat only | 仅对这个聊天有效 |
| Every day at 09:00 | 每天 09:00 |
| Weekdays at 18:30 | 工作日 18:30 |
| Next: tomorrow at 09:00 | 下一次:明天 09:00 |
| Paused | 已暂停 |
| Add this project? | 添加这个项目? |
| Add | 添加 |
| Don't add | 不添加 |

Agent、Bot 在中文里保留英文。

## 交回什么

画好的板子放在 operad 的设计画布里,板名建议 `BotNew`、`BotNewDark`、`BotNewZh`、`BotNewNarrow`、`BotSettings`、`BotSettingsDark`、`BotAccess`、`BotAccessDark`、`SidebarNoBots`。文字改了哪些请列出来,owner 确认后 lead 复制进仓库再开任务。
