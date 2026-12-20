import Foundation
import Observation

/// One chat, of a bot, a project or a task (ADR 0002 D10: one chat page for
/// all three), live from its event stream.
///
/// `run` reads the chat, then follows its events from the read's
/// `lastEventId`. When the stream ends or drops it waits `reconnectDelay` and
/// opens it again from the last event id it applied, so nothing is missed or
/// applied twice. The agent's reply as it is written (output events) is kept
/// apart in `reply`; the agent's stored message replaces it.
@MainActor
@Observable
final class ChatModel {
    let server: any OperadServer
    let id: String
    /// Waits before a reconnect; the argument is how many attempts in a row
    /// failed before it (0 for the first).
    private let reconnectDelay: (Int) async throws -> Void

    private(set) var kind: ChatKind?
    private(set) var messages: [Message] = []
    private(set) var questions: [Question] = []
    private(set) var task: TaskSummary?
    /// The agent's reply so far, before it is stored as a message.
    private(set) var reply = ""
    private(set) var lastEventId: String?
    private(set) var loaded = false
    /// True between a dropped stream and the next event.
    private(set) var reconnecting = false
    private(set) var error: String?
    /// The chat a reply went to when it was not this one: a reply to a done
    /// task opens a new task that follows it (ADR 0002 D3).
    private(set) var followUp: MessageReceipt?

    init(
        server: any OperadServer,
        id: String,
        reconnectDelay: @escaping (Int) async throws -> Void = ChatModel.backoff
    ) {
        self.server = server
        self.id = id
        self.reconnectDelay = reconnectDelay
    }

    /// One second, doubling to at most thirty.
    nonisolated static func backoff(_ attempt: Int) async throws {
        let seconds = min(30, 1 << min(attempt, 5))
        try await _Concurrency.Task.sleep(nanoseconds: UInt64(seconds) * 1_000_000_000)
    }

    /// Reads the chat and follows it until the calling task is cancelled.
    func run() async {
        var failures = 0
        while !_Concurrency.Task.isCancelled {
            if !loaded {
                do {
                    adopt(try await server.readChat(chat: id))
                } catch {
                    if _Concurrency.Task.isCancelled { return }
                    self.error = error.localizedDescription
                    if !(await wait(failures)) { return }
                    failures += 1
                    continue
                }
            }
            do {
                for try await event in server.chatEvents(chat: id, lastEventId: lastEventId) {
                    failures = 0
                    reconnecting = false
                    error = nil
                    apply(event)
                }
            } catch {
                if _Concurrency.Task.isCancelled { return }
                self.error = error.localizedDescription
            }
            if _Concurrency.Task.isCancelled { return }
            reconnecting = true
            if !(await wait(failures)) { return }
            failures += 1
        }
    }

    private func wait(_ failures: Int) async -> Bool {
        do {
            try await reconnectDelay(failures)
            return !_Concurrency.Task.isCancelled
        } catch {
            return false
        }
    }

    private func adopt(_ chat: Chat) {
        kind = chat.kind
        messages = chat.messages
        questions = chat.questions
        task = chat.task
        lastEventId = chat.lastEventId
        loaded = true
        error = nil
    }

    /// Applies one event of the stream, in the order the stream sent it.
    func apply(_ streamEvent: ChatStreamEvent) {
        switch streamEvent.event {
        case let .message(event):
            let message = event.message
            if let at = messages.firstIndex(where: { $0.id == message.id }) {
                messages[at] = message
            } else {
                messages.append(message)
            }
            if message.from == .agent { reply = "" }
        case let .question(event):
            if !questions.contains(where: { $0.id == event.question.id }) {
                questions.append(event.question)
            }
        case let .questionEnd(event):
            questions.removeAll { $0.id == event.question }
        case let .task(event):
            task = event.task
        case .item, .waiting, .waitingEdit, .waitingEnd:
            // Only a client that asks for them gets the waiting events; this page shows none yet.
            break
        case let .output(event):
            // `from` counts UTF-16 units, as the server's strings do.
            let kept = Array(reply.utf16.prefix(max(0, event.from)))
            reply = String(decoding: kept, as: UTF16.self) + event.text
        }
        if let id = streamEvent.id { lastEventId = id }
    }

    /// Sends the person's reply. The message comes back on the stream as
    /// well; it is shown once.
    func send(_ text: String) async -> Bool {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return false }
        do {
            let receipt = try await server.sendMessage(chat: id, body: NewMessage(text: text))
            if receipt.chat == id {
                if let message = receipt.message, !messages.contains(where: { $0.id == message.id }) {
                    messages.append(message)
                }
            } else {
                followUp = receipt
            }
            error = nil
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    /// Answers a question the chat's agent asks.
    func answer(_ question: Question, with answer: Answer) async {
        do {
            _ = try await server.answerQuestion(chat: id, question: question.id, body: answer)
            questions.removeAll { $0.id == question.id }
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}
