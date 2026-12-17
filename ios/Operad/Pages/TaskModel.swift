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
    /// run again on work that exists.
    static func offered(for state: TaskState) -> [TaskAction] {
        switch state {
        case .queued: return [.moveToFront, .close]
        case .working, .pending: return [.done, .runChecksAgain, .close]
        case .done, .closed: return []
        }
    }
}

/// One task's page: `GET /v1/tasks/{task}` and its actions.
@MainActor
@Observable
final class TaskModel {
    /// What Done waits for the person to confirm.
    enum Confirmation: Equatable {
        /// The task's checks failed: Done merges past them (ADR 0002 D5).
        case failedChecks
        /// The server refused Done with this line (for example a review's
        /// major findings, ADR 0002 D6); Done anyway accepts past findings.
        case refused(String)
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
        task.map { TaskAction.offered(for: $0.state) } ?? []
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
            if task?.check?.passed == false {
                confirmation = .failedChecks
                return
            }
            await send { server in
                do {
                    return try await server.doneTask(task: self.id, body: nil)
                } catch let refusal as OperadAPIError where refusal.status == 409 {
                    self.confirmation = .refused(refusal.message)
                    throw refusal
                }
            }
        case .close:
            await send { try await $0.closeTask(task: self.id) }
        case .moveToFront:
            await send { try await $0.moveTaskToFront(task: self.id) }
        case .runChecksAgain:
            await send { try await $0.runChecksAgain(task: self.id) }
        }
    }

    /// The person confirmed Done past what `confirmation` says.
    func confirmDone() async {
        guard let confirmation else { return }
        self.confirmation = nil
        let body: Done
        switch confirmation {
        case .failedChecks:
            body = Done(pastFailedChecks: true)
        case .refused:
            body = Done(
                pastFailedChecks: task?.check?.passed == false ? true : nil,
                pastReviewFindings: true
            )
        }
        await send { try await $0.doneTask(task: self.id, body: body) }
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
