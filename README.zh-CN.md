<p align="center"><a href="README.md">English</a> · <b>中文</b></p>

<p align="center">
<img alt="operad" src="docs/assets/logo-light.png#gh-light-mode-only" width="320">
<img alt="operad" src="docs/assets/logo-dark.png#gh-dark-mode-only" width="320">
</p>

<p align="center"><b>你的 Bot 和编码 Agent，在电脑和手机上用。</b><br>
你自己电脑上的一个服务器：养着有记忆的 Bot，让项目里的任务写完代码、通过测试、合并进去。</p>

<p align="center"><a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a></p>

<p align="center"><img alt="operad 桌面应用：一个项目里有三个等你接受的任务，都已写好、检查并审查" src="docs/assets/desktop.png" width="820"></p>

---

operad 为一个人做四件事：

- **Bot。** Bot 是一段不会结束的聊天。它有自己的记忆，和你的其他 Bot 共用一个知识库（wiki），还能定时做事。
- **项目里的任务。** 你在项目的聊天里说话，它的 Agent 把工作拆成任务、盯着进展、直到合并。
- **任意编码 Agent。** Claude Code、Codex、pi、Grok 和 Antigravity（agy）。聊天、Bot 和任务各自指定用哪个 Agent。
- **电脑和手机。** 两个应用连的是你电脑上的同一个服务器，中间没有云服务。

日常使用没有命令行（[ADR 0001](docs/adr/0001-direction.md)、[ADR 0002](docs/adr/0002-core-boundary.md)）。

## 安装

在装有 macOS 14 或更新版本的 Apple 芯片 Mac 上，从[最新发布](https://github.com/hisea/operad/releases/latest)下载磁盘映像，把 operad 移到“应用程序”；或者：

```sh
brew install --cask hisea/tap/operad
```

打开应用即可，它自带服务器。另外需要 git，以及上面至少一个装好并登录的 Agent：operad 用的是你自己的 Agent 和账号。`brew uninstall` 会移除应用和它安装的服务，你在 `~/.operad` 里的数据保留不动。

### 从源码安装

用于 Linux 和 Intel Mac，或者要改 operad 本身时。另外需要 [Bun](https://bun.com)；桌面应用需要 macOS，打包要用 [Native Shell](https://nsh.dev)（`nsh`）和 Rust。在本仓库的克隆里：

```sh
bun install
bun link                          # 让 `operad` 进入 PATH
operad serve install              # 把服务器装成当前用户的系统服务
bun scripts/desktop-package.ts --sign "Developer ID Application: <name> (<team>)"   # 打包到 dist/desktop/
```

把 `operad.app` 移到 `/Applications`。应用用你自己的 Developer ID 签名，从你的服务器自我更新；第一次打包前，先按 [Install and update the desktop app](docs/dogfood.md#install-and-update-the-desktop-app) 生成你的更新密钥并打开更新。

服务器启动不了或没有回应时，`operad doctor` 会说明原因。旧版 operad 留下的 `~/.operad` 会被拒绝，先把它挪开。

**手机。** 在装有 Xcode 和 Native Shell（`nsh`）的 Mac 上，按 [`ios/`](ios/README.md) 里的步骤构建 iPhone 应用，然后运行 `operad pair --url <手机能访问的地址>`，扫码。服务器默认只响应本机：在家里的网络用，[给它一个地址](CONTRIBUTING.md#addresses)；出门在外，先运行一次 `bash scripts/build-libtailscale.sh` 构建它的库（需要 Go），再打开服务器的 Tailnet 节点（[Tailscale](https://tailscale.com)），用它的 `https://…ts.net` 地址配对。

## 快速上手

1. **打开桌面应用。** 如果没有服务器在运行，它会问要不要让 operad 在这台电脑上保持运行。
2. 点**新建 Bot**：起个名字，选它用的 Agent。
3. **添加项目。** 让 Bot 把你的仓库加进来。它会列出文件夹、测试命令和 Agent；在你选**添加**之前什么都不会改。
4. 在项目的聊天里**说你要做什么**。它的 Agent 开任务。
5. **验收结果。** 等你处理的任务在收件箱里：看一看，回复要改的地方，或者点**完成**。

## 工作方式

任务是一段有终点的聊天：

1. **代码。** Agent 在任务自己的 git worktree 里干活并提交。
2. **测试。** 跑项目的测试命令。失败了任务回去继续做。
3. **审查。** 项目配置了审查时，一个 Agent 读改动。有重要问题就退回，次数有上限。哪个 Agent 都可以做审查。
4. **合并。** 你验收，任务就合并。测试没过不会合并，除非你本人确认。如果你事先授权，开任务的那个 Agent 可以验收；配置了审查的项目里，审查没有问题就自动合并。

每个任务都在一个队列里。队列指定哪些 Agent 干它的活、同时跑几个任务；还不能开始的任务会说明原因。任务也可以定在某个时间开始，或者重复执行。

## 在哪里用

- **桌面应用。** 收件箱、任务、Bot、项目、知识库和终端。
- **iPhone 应用。** 收件箱、任务、Bot 和项目，聊天是同一份。
- **Telegram。** 和 Bot 聊天，处理收件箱里的事。
- **Claude Code。** 任何带 operad MCP 工具的 Agent 会话都能带项目的任务，配合 [lead skill](skills/lead/SKILL.md)。见[怎么接上](docs/dogfood.md#make-a-token-and-add-the-mcp-server-to-claude-code)。

## 文档

文档目前是英文。

- [用户手册](https://operad.io/zh/docs/)
- [给 Agent 查的参考](docs/user/index.md)：每个设置和规则，供 Bot 和带任务的会话查阅。
- [Architecture decision records](docs/adr/)：在用的决定。
- [docs/backlog/](docs/backlog/)：计划和还没定的问题。
- [docs/dogfood.md](docs/dogfood.md)：本仓库自己的开发怎样跑在 operad 上。
- [CONTRIBUTING.md](CONTRIBUTING.md)：目录结构、项目配置、测试、监听地址。

## 状态

operad 还在开发中。它是 [operad-io/operad](https://github.com/operad-io/operad) 的重写，自己的日常开发已经改用这一版（[计划](docs/backlog/rewrite.md)）。目前还没有发布的包或应用下载。会有毛边，也会有变动。

## 许可

MIT，见 [LICENSE](LICENSE)。
