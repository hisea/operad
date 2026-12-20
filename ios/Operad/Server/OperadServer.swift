import Foundation

/// What the pages ask the server, in the generated API's own words.
///
/// Every requirement is a method of `OperadAPI` (ios/Operad/API/, generated
/// from `src/connection/api.json`) with the same signature, so the real
/// conformance below adds nothing but the chat's event stream, and the stream
/// only sends the request `OperadAPI.chatEventsRequest` builds. The tests use a
/// fake of this protocol. No other code in the app talks to the server.
protocol OperadServer: Sendable {
    func listProjects() async throws -> ProjectList
    func listBots() async throws -> BotList
    func listTasks(project: String?, bot: String?, state: [TaskState]?) async throws -> TaskList
    func readTask(task: String) async throws -> TaskDetail
    func doneTask(task: String, body: Done?) async throws -> TaskSummary
    func closeTask(task: String) async throws -> TaskSummary
    func moveTaskToFront(task: String) async throws -> TaskSummary
    func runChecksAgain(task: String) async throws -> TaskSummary
    func readInbox() async throws -> Inbox
    func readChat(chat: String) async throws -> Chat
    func sendMessage(chat: String, body: NewMessage) async throws -> MessageReceipt
    func answerQuestion(chat: String, question: String, body: Answer) async throws -> AnswerReceipt
    /// The chat's events from after `lastEventId`, until the server ends the
    /// stream or the connection drops (the stream then finishes or throws).
    func chatEvents(chat: String, lastEventId: String?) -> AsyncThrowingStream<ChatStreamEvent, Error>
}

/// One event of a chat's stream with its id; output events have none.
struct ChatStreamEvent: Equatable, Sendable {
    let id: String?
    let event: ChatEvent
}

extension OperadAPI: OperadServer {
    func chatEvents(chat: String, lastEventId: String?) -> AsyncThrowingStream<ChatStreamEvent, Error> {
        let request = chatEventsRequest(chat: chat, lastEventId: lastEventId)
        let session = self.session
        return AsyncThrowingStream { continuation in
            let reader = _Concurrency.Task {
                do {
                    let (bytes, response) = try await session.bytes(for: request, delegate: RefuseRedirects.shared)
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    guard (200..<300).contains(status) else {
                        var body = Data()
                        for try await byte in bytes { body.append(byte) }
                        let refusal = try? JSONDecoder().decode(Refusal.self, from: body)
                        throw OperadAPIError(status: status, message: refusal?.message ?? "the server answered \(status)")
                    }
                    var parser = SSELineParser()
                    for try await byte in bytes {
                        guard let frame = try parser.consume(byte) else { continue }
                        let event = try JSONDecoder().decode(ChatEvent.self, from: Data(frame.data.utf8))
                        continuation.yield(ChatStreamEvent(id: frame.id, event: event))
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in reader.cancel() }
        }
    }
}

extension OperadAPIError: LocalizedError {
    public var errorDescription: String? { message }
}
