import Foundation
import Observation

/// The projects page: `GET /v1/projects`.
@MainActor
@Observable
final class ProjectsModel {
    let server: any OperadServer
    private(set) var projects: [Project] = []
    private(set) var error: String?
    private(set) var loaded = false

    init(server: any OperadServer) {
        self.server = server
    }

    func load() async {
        do {
            projects = try await server.listProjects().projects
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        loaded = true
    }
}

/// The bots page: `GET /v1/bots`.
@MainActor
@Observable
final class BotsModel {
    let server: any OperadServer
    private(set) var bots: [Bot] = []
    private(set) var error: String?
    private(set) var loaded = false

    init(server: any OperadServer) {
        self.server = server
    }

    func load() async {
        do {
            bots = try await server.listBots().bots
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        loaded = true
    }
}

/// A list of tasks: every task, or one project's or one bot's
/// (`GET /v1/tasks`). The newest first, as a person reads a list.
@MainActor
@Observable
final class TasksModel {
    let server: any OperadServer
    let project: String?
    let bot: String?
    private(set) var tasks: [TaskSummary] = []
    private(set) var error: String?
    private(set) var loaded = false

    init(server: any OperadServer, project: String? = nil, bot: String? = nil) {
        self.server = server
        self.project = project
        self.bot = bot
    }

    func load() async {
        do {
            // The server lists oldest first.
            tasks = try await server.listTasks(project: project, bot: bot, state: nil).tasks.reversed()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        loaded = true
    }
}

/// The inbox: pending tasks and the questions agents ask the person
/// (`GET /v1/inbox`). A question is answered here.
@MainActor
@Observable
final class InboxModel {
    let server: any OperadServer
    private(set) var items: [InboxItem] = []
    private(set) var error: String?
    private(set) var loaded = false

    init(server: any OperadServer) {
        self.server = server
    }

    func load() async {
        do {
            items = try await server.readInbox().items
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        loaded = true
    }

    /// Answers a question of the inbox; once the server took the answer the
    /// question leaves the list, and the inbox is read again.
    func answer(_ item: InboxQuestion, with answer: Answer) async {
        do {
            _ = try await server.answerQuestion(chat: item.chat, question: item.question.id, body: answer)
            items.removeAll { candidate in
                if case let .question(question) = candidate {
                    return question.chat == item.chat && question.question.id == item.question.id
                }
                return false
            }
            error = nil
        } catch {
            self.error = error.localizedDescription
            return
        }
        await load()
    }
}

extension InboxLogin {
    /// The prompt as plain text: no Markdown is read in it, so it carries no
    /// link of its own. The item's one link is `link` below.
    var shownPrompt: AttributedString {
        AttributedString(prompt)
    }

    /// The app's one intended link: the server's Tailscale login link from
    /// its inbox, opened only when it is https, never another scheme a
    /// response could carry.
    var link: URL? {
        guard let url = URL(string: url), url.scheme?.lowercased() == "https", url.host != nil else { return nil }
        return url
    }
}

extension InboxItem: Identifiable {
    public var id: String {
        switch self {
        case let .task(item): return "task:\(item.task.id)"
        case let .question(item): return "question:\(item.chat):\(item.question.id)"
        case let .login(item): return "login:\(item.url)"
        }
    }
}
