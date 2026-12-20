import Foundation
@testable import Operad

/// A fake of the generated API (`OperadServer`): it answers from the values a
/// test sets, records every request in order, and hands each chat stream to
/// the test, which sends its events and ends it.
final class FakeServer: OperadServer, @unchecked Sendable {
    /// One request, with what it carried.
    enum Call: Equatable {
        case listProjects
        case listBots
        case listTasks(project: String?, bot: String?, state: [TaskState]?)
        case readTask(String)
        case doneTask(String, Done?)
        case closeTask(String)
        case moveTaskToFront(String)
        case runChecksAgain(String)
        case readInbox
        case readChat(String)
        case sendMessage(String, NewMessage)
        case answerQuestion(chat: String, question: String, Answer)
        case chatEvents(chat: String, lastEventId: String?)
    }

    /// One opened chat stream: the test yields its events and ends it.
    struct Connection {
        let chat: String
        let lastEventId: String?
        let continuation: AsyncThrowingStream<ChatStreamEvent, Error>.Continuation
    }

    private let lock = NSLock()
    private var recorded: [Call] = []
    private var answers: [String: Any] = [:]
    private var refusals: [String: Error] = [:]
    /// Requests held open until the test releases them, by name.
    private var holds: Set<String> = []
    private var waiting: [String: [CheckedContinuation<Void, Never>]] = [:]
    private let heldStream: AsyncStream<String>
    private let heldCall: AsyncStream<String>.Continuation
    private var heldIterator: AsyncStream<String>.Iterator
    private let opened: AsyncStream<Connection>
    private let open: AsyncStream<Connection>.Continuation
    private var openedIterator: AsyncStream<Connection>.Iterator

    init() {
        let (held, heldContinuation) = AsyncStream<String>.makeStream()
        heldStream = held
        heldCall = heldContinuation
        heldIterator = held.makeAsyncIterator()
        let (stream, continuation) = AsyncStream<Connection>.makeStream()
        opened = stream
        open = continuation
        openedIterator = stream.makeAsyncIterator()
    }

    var calls: [Call] {
        lock.lock()
        defer { lock.unlock() }
        return recorded
    }

    /// The answer of the request named `name` (the method's name).
    func answer<Output>(_ name: String, with output: Output) {
        lock.lock()
        answers[name] = output
        refusals[name] = nil
        lock.unlock()
    }

    /// Refuses the request named `name` with `error`.
    func refuse(_ name: String, with error: Error) {
        lock.lock()
        refusals[name] = error
        lock.unlock()
    }

    /// The next chat stream the app opens, once it opens it.
    func nextConnection() async -> Connection? {
        await openedIterator.next()
    }

    private func respond<Output>(_ name: String, _ call: Call) throws -> Output {
        lock.lock()
        defer { lock.unlock() }
        recorded.append(call)
        if let error = refusals[name] { throw error }
        guard let output = answers[name] as? Output else {
            throw OperadAPIError(status: 500, message: "the fake has no answer for \(name)")
        }
        return output
    }

    /// Holds every request named `name` open until `release(name)`.
    func hold(_ name: String) {
        lock.lock()
        holds.insert(name)
        lock.unlock()
    }

    /// Lets the held requests named `name` answer, and later ones too.
    func release(_ name: String) {
        lock.lock()
        holds.remove(name)
        let held = waiting.removeValue(forKey: name) ?? []
        lock.unlock()
        for continuation in held { continuation.resume() }
    }

    /// The name of the next request that is held open, once it is.
    func nextHeldCall() async -> String? {
        await heldIterator.next()
    }

    private func gate(_ name: String) async {
        lock.lock()
        let held = holds.contains(name)
        lock.unlock()
        guard held else { return }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            lock.lock()
            waiting[name, default: []].append(continuation)
            lock.unlock()
            heldCall.yield(name)
        }
    }

    func listProjects() async throws -> ProjectList {
        await gate("listProjects")
        return try respond("listProjects", .listProjects)
    }
    func listBots() async throws -> BotList { try respond("listBots", .listBots) }
    func listTasks(project: String?, bot: String?, state: [TaskState]?) async throws -> TaskList {
        try respond("listTasks", .listTasks(project: project, bot: bot, state: state))
    }
    func readTask(task: String) async throws -> TaskDetail { try respond("readTask", .readTask(task)) }
    func doneTask(task: String, body: Done?) async throws -> TaskSummary {
        try respond("doneTask", .doneTask(task, body))
    }
    func closeTask(task: String) async throws -> TaskSummary { try respond("closeTask", .closeTask(task)) }
    func moveTaskToFront(task: String) async throws -> TaskSummary {
        try respond("moveTaskToFront", .moveTaskToFront(task))
    }
    func runChecksAgain(task: String) async throws -> TaskSummary {
        try respond("runChecksAgain", .runChecksAgain(task))
    }
    func readInbox() async throws -> Inbox { try respond("readInbox", .readInbox) }
    func readChat(chat: String) async throws -> Chat { try respond("readChat", .readChat(chat)) }
    func sendMessage(chat: String, body: NewMessage) async throws -> MessageReceipt {
        try respond("sendMessage", .sendMessage(chat, body))
    }
    func answerQuestion(chat: String, question: String, body: Answer) async throws -> AnswerReceipt {
        try respond("answerQuestion", .answerQuestion(chat: chat, question: question, body))
    }

    func chatEvents(chat: String, lastEventId: String?) -> AsyncThrowingStream<ChatStreamEvent, Error> {
        lock.lock()
        recorded.append(.chatEvents(chat: chat, lastEventId: lastEventId))
        lock.unlock()
        let (stream, continuation) = AsyncThrowingStream<ChatStreamEvent, Error>.makeStream()
        open.yield(Connection(chat: chat, lastEventId: lastEventId, continuation: continuation))
        return stream
    }
}

/// Values the tests build responses from.
enum Sample {
    static func summary(
        _ id: String,
        state: TaskState = .working,
        reason: String? = nil,
        step: TaskStep? = nil,
        title: String? = nil
    ) -> TaskSummary {
        TaskSummary(
            id: id,
            title: title ?? "task \(id)",
            owner: Owner(type: .project, id: "p1"),
            state: state,
            reason: reason,
            step: step,
            queue: "default",
            chat: "chat-\(id)",
            createdAt: 1,
            updatedAt: 2
        )
    }

    static func detail(
        _ id: String,
        state: TaskState = .working,
        reason: String? = nil,
        step: TaskStep? = nil,
        check: CheckResult? = nil
    ) -> TaskDetail {
        TaskDetail(
            id: id,
            title: "task \(id)",
            owner: Owner(type: .project, id: "p1"),
            state: state,
            reason: reason,
            step: step,
            queue: "default",
            chat: "chat-\(id)",
            createdAt: 1,
            updatedAt: 2,
            after: [],
            checks: ["bun test"],
            doneBy: .accept,
            openerMayAccept: false,
            instructions: ["do it"],
            reports: [],
            check: check
        )
    }

    static func message(_ id: String, from: MessageFrom, _ text: String) -> Message {
        Message(id: id, from: from, text: text, attachments: [], time: 1)
    }

    static func question(_ id: String, choices: [String]? = nil, multiple: Bool? = nil, freeText: Bool? = nil) -> Question {
        Question(
            id: id,
            text: "question \(id)?",
            choices: choices?.map { Choice(label: $0) },
            multiple: multiple,
            freeText: freeText,
            askedAt: 1
        )
    }

    static func chat(
        _ id: String,
        messages: [Message] = [],
        questions: [Question] = [],
        task: TaskSummary? = nil,
        lastEventId: String = "10"
    ) -> Chat {
        Chat(
            id: id,
            kind: task == nil ? .project : .task,
            owner: "p1",
            messages: messages,
            questions: questions,
            answered: [],
            task: task,
            lastEventId: lastEventId
        )
    }
}
