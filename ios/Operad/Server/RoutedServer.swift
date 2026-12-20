import Foundation

/// The paired server through the network its address needs: the system's for
/// a local address, the app's tailnet node for a tailnet one.
///
/// Each request makes the generated `OperadAPI` with the session the dialer
/// gives at that moment, so a node that restarted after a network change
/// carries the next request without the pages knowing.
struct RoutedServer: OperadServer {
    let credentials: Credentials
    let dialer: TailnetDialer
    /// Called when the server refuses the token (401): it was revoked, and
    /// the app goes back to pairing.
    let onRefusedToken: @Sendable () -> Void

    private func api() async throws -> OperadAPI {
        OperadAPI(
            baseURL: credentials.url,
            token: credentials.token,
            session: try await dialer.session(for: credentials.url)
        )
    }

    private func call<Output>(_ request: (OperadAPI) async throws -> Output) async throws -> Output {
        do {
            return try await request(try await api())
        } catch let error as OperadAPIError where error.status == 401 {
            onRefusedToken()
            throw error
        }
    }

    func listProjects() async throws -> ProjectList { try await call { try await $0.listProjects() } }
    func listBots() async throws -> BotList { try await call { try await $0.listBots() } }
    func listTasks(project: String?, bot: String?, state: [TaskState]?) async throws -> TaskList {
        try await call { try await $0.listTasks(project: project, bot: bot, state: state) }
    }
    func readTask(task: String) async throws -> TaskDetail { try await call { try await $0.readTask(task: task) } }
    func doneTask(task: String, body: Done?) async throws -> TaskSummary {
        try await call { try await $0.doneTask(task: task, body: body) }
    }
    func closeTask(task: String) async throws -> TaskSummary { try await call { try await $0.closeTask(task: task) } }
    func moveTaskToFront(task: String) async throws -> TaskSummary { try await call { try await $0.moveTaskToFront(task: task) } }
    func runChecksAgain(task: String) async throws -> TaskSummary { try await call { try await $0.runChecksAgain(task: task) } }
    func readInbox() async throws -> Inbox { try await call { try await $0.readInbox() } }
    func readChat(chat: String) async throws -> Chat { try await call { try await $0.readChat(chat: chat) } }
    func sendMessage(chat: String, body: NewMessage) async throws -> MessageReceipt {
        try await call { try await $0.sendMessage(chat: chat, body: body) }
    }
    func answerQuestion(chat: String, question: String, body: Answer) async throws -> AnswerReceipt {
        try await call { try await $0.answerQuestion(chat: chat, question: question, body: body) }
    }

    func chatEvents(chat: String, lastEventId: String?) -> AsyncThrowingStream<ChatStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            let reader = _Concurrency.Task {
                do {
                    for try await event in try await api().chatEvents(chat: chat, lastEventId: lastEventId) {
                        continuation.yield(event)
                    }
                    continuation.finish()
                } catch let error as OperadAPIError where error.status == 401 {
                    onRefusedToken()
                    continuation.finish(throwing: error)
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in reader.cancel() }
        }
    }
}
