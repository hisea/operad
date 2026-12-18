import Foundation
import Observation

/// A task's four actions (ADR 0002 D2, D3).
enum TaskAction: CaseIterable, Equatable {
    case done
    case close
    case moveToFront
    case runChecksAgain

    var title: String {
        switch self {
        case .done: return Words.done
        case .close: return Words.close
        case .moveToFront: return Words.moveToFront
        case .runChecksAgain: return Words.runChecksAgain
        }
    }

    /// The actions a task in `state` offers. A done or closed task has ended;
    /// only a queued task waits for a place to move to the front of; checks
    /// run again on work that exists, but not while its review is open.
    static func offered(for state: TaskState, step: TaskStep? = nil) -> [TaskAction] {
        switch state {
        case .queued: return [.moveToFront, .close]
        case .working:
            return step == .review ? [.done, .close] : [.done, .runChecksAgain, .close]
        case .pending: return [.done, .runChecksAgain, .close]
        case .done, .closed: return []
        }
    }
}

/// One task's page: `GET /v1/tasks/{task}` and its actions.
@MainActor
@Observable
final class TaskModel {
    /// A refused Done the person may confirm: the server's line, and the
    /// request Done anyway sends.
    struct Confirmation: Equatable {
        let message: String
        let next: Done
    }

    /// The server's two refusals of Done that a person may go past
    /// (`src/tasks/tasks.ts`, `src/projects/review.ts`), as the desktop app
    /// matches them (`confirmationFor` in desktop/src/logic/tasks.ts). The
    /// quoted task id is left out, so an id cannot change the choice.
    static let failedChecksLine = "has not passed its checks on the latest work; a person can confirm to merge it without them"
    static let reviewFindingsLine = "has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them"

    /// What Done anyway sends after `message` refused `sent`, or `nil` when
    /// confirming would not help.
    static func confirmation(for message: String, sent: Done) -> Done? {
        let line = message.replacingOccurrences(of: #""[^"]*""#, with: "\"\"", options: .regularExpression)
        if line.contains(reviewFindingsLine) {
            guard sent.pastReviewFindings != true else { return nil }
            var next = sent
            next.pastReviewFindings = true
            return next
        }
        if line.contains(failedChecksLine) {
            guard sent.pastFailedChecks != true else { return nil }
            var next = sent
            next.pastFailedChecks = true
            return next
        }
        return nil
    }

    let server: any OperadServer
    let id: String
    private(set) var task: TaskDetail?
    private(set) var error: String?
    private(set) var confirmation: Confirmation?
    private(set) var busy = false

    init(server: any OperadServer, id: String) {
        self.server = server
        self.id = id
    }

    var actions: [TaskAction] {
        task.map { TaskAction.offered(for: $0.state, step: $0.step) } ?? []
    }

    func load() async {
        do {
            task = try await server.readTask(task: id)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func perform(_ action: TaskAction) async {
        switch action {
        case .done:
            await done(nil)
        case .close:
            await send { try await $0.closeTask(task: self.id) }
        case .moveToFront:
            await send { try await $0.moveTaskToFront(task: self.id) }
        case .runChecksAgain:
            await send { try await $0.runChecksAgain(task: self.id) }
        }
    }

    /// Sends Done; a refusal a person may go past asks to confirm, any
    /// other refusal shows its line.
    private func done(_ body: Done?) async {
        await send { server in
            do {
                return try await server.doneTask(task: self.id, body: body)
            } catch let refusal as OperadAPIError where refusal.status == 409 {
                if let next = Self.confirmation(for: refusal.message, sent: body ?? Done()) {
                    self.confirmation = Confirmation(message: refusal.message, next: next)
                }
                throw refusal
            }
        }
    }

    /// The person confirmed Done past what `confirmation` says.
    func confirmDone() async {
        guard let confirmation else { return }
        self.confirmation = nil
        await done(confirmation.next)
    }

    func cancelConfirmation() {
        confirmation = nil
    }

    private func send(_ request: @escaping (any OperadServer) async throws -> TaskSummary) async {
        busy = true
        defer { busy = false }
        do {
            let summary = try await request(server)
            apply(summary)
            error = nil
        } catch {
            if confirmation == nil {
                self.error = error.localizedDescription
            }
            return
        }
        await load()
    }

    /// Shows the summary an action answered with until the task is read again.
    private func apply(_ summary: TaskSummary) {
        guard var task else { return }
        task.state = summary.state
        task.reason = summary.reason
        task.step = summary.step
        task.queue = summary.queue
        task.updatedAt = summary.updatedAt
        self.task = task
    }
}
