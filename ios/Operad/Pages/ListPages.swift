import SwiftUI

/// The projects (ADR 0002 D10).
struct ProjectsPage: View {
    @State var model: ProjectsModel

    var body: some View {
        List {
            if let error = model.error {
                LoadError(message: error) { await model.load() }
            }
            ForEach(model.projects, id: \.id) { project in
                NavigationLink {
                    OwnerPage(
                        title: project.name ?? project.id,
                        chat: project.chat,
                        tasks: TasksModel(server: model.server, project: project.id)
                    )
                } label: {
                    VStack(alignment: .leading, spacing: ThemeSpacing.captionGap) {
                        Text(verbatim: project.name ?? project.id).foregroundStyle(Color.ink)
                        Text(verbatim: project.defaultQueue)
                            .font(.footnote)
                            .foregroundStyle(Color.weak)
                    }
                }
            }
            if model.loaded, model.error == nil, model.projects.isEmpty {
                EmptyLine(text: Words.none)
            }
        }
        .navigationTitle(Words.projects)
        .task { await model.load() }
        .refreshable { await model.load() }
    }
}

/// The bots (ADR 0002 D10).
struct BotsPage: View {
    @State var model: BotsModel

    var body: some View {
        List {
            if let error = model.error {
                LoadError(message: error) { await model.load() }
            }
            ForEach(model.bots, id: \.id) { bot in
                NavigationLink {
                    OwnerPage(
                        title: bot.name,
                        chat: bot.chat,
                        tasks: TasksModel(server: model.server, bot: bot.id)
                    )
                } label: {
                    VStack(alignment: .leading, spacing: ThemeSpacing.captionGap) {
                        Text(verbatim: bot.name).foregroundStyle(Color.ink)
                        Text(verbatim: bot.model ?? bot.agent)
                            .font(.footnote)
                            .foregroundStyle(Color.weak)
                    }
                }
            }
            if model.loaded, model.error == nil, model.bots.isEmpty {
                EmptyLine(text: Words.none)
            }
        }
        .navigationTitle(Words.bots)
        .task { await model.load() }
        .refreshable { await model.load() }
    }
}

/// A project or a bot: its chat and its tasks.
struct OwnerPage: View {
    let title: String
    let chat: String
    @State var tasks: TasksModel

    var body: some View {
        List {
            Section {
                NavigationLink(Words.chat) {
                    ChatPage(model: ChatModel(server: tasks.server, id: chat), title: title)
                }
            }
            Section(Words.tasks) {
                TaskListRows(model: tasks)
            }
        }
        .navigationTitle(title)
        .task { await tasks.load() }
        .refreshable { await tasks.load() }
    }
}

/// Every task (ADR 0002 D10), newest first.
struct TasksPage: View {
    @State var model: TasksModel

    var body: some View {
        List {
            TaskListRows(model: model)
        }
        .navigationTitle(Words.tasks)
        .task { await model.load() }
        .refreshable { await model.load() }
    }
}

/// The rows of a task list, each opening the task's page.
struct TaskListRows: View {
    let model: TasksModel

    var body: some View {
        if let error = model.error {
            LoadError(message: error) { await model.load() }
        }
        ForEach(model.tasks, id: \.id) { task in
            NavigationLink {
                TaskPage(model: TaskModel(server: model.server, id: task.id))
            } label: {
                TaskRow(task: task)
            }
        }
        if model.loaded, model.error == nil, model.tasks.isEmpty {
            EmptyLine(text: Words.none)
        }
    }
}

/// The inbox: pending tasks and questions, a question answered in place.
struct InboxPage: View {
    @State var model: InboxModel

    var body: some View {
        List {
            if let error = model.error {
                LoadError(message: error) { await model.load() }
            }
            ForEach(model.items) { item in
                switch item {
                case let .task(pending):
                    NavigationLink {
                        TaskPage(model: TaskModel(server: model.server, id: pending.task.id))
                    } label: {
                        TaskRow(task: pending.task)
                    }
                case let .question(asked):
                    VStack(alignment: .leading, spacing: 6) {
                        if let task = asked.task {
                            Text(verbatim: task.title ?? task.id)
                                .font(.footnote)
                                .foregroundStyle(Color.weak)
                        }
                        QuestionCard(question: asked.question) { answer in
                            await model.answer(asked, with: answer)
                        }
                    }
                    .listRowSeparator(.hidden)
                case let .login(login):
                    if let link = login.link {
                        Link(destination: link) {
                            Text(verbatim: login.prompt).foregroundStyle(Color.accText)
                        }
                    } else {
                        Text(verbatim: login.prompt).foregroundStyle(Color.ink)
                    }
                }
            }
            if model.loaded, model.error == nil, model.items.isEmpty {
                EmptyLine(text: Words.nothingWaits)
            }
        }
        .navigationTitle(Words.inbox)
        .task { await model.load() }
        .refreshable { await model.load() }
    }
}
