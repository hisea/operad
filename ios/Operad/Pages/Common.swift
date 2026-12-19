import SwiftUI

/// A task in a list: its title, its state and beside it the reason (queued,
/// pending) or the step (working), as ADR 0002 D3 says.
struct TaskRow: View {
    let task: TaskSummary

    var body: some View {
        VStack(alignment: .leading, spacing: ThemeSpacing.captionGap) {
            Text(verbatim: task.title ?? task.id)
                .foregroundStyle(Color.ink)
                .lineLimit(2)
            TaskStateLine(state: task.state, reason: task.reason, step: task.step)
        }
        .padding(.vertical, ThemeSpacing.rowVertical / 2)
    }
}

/// The state word, then the reason or the step.
struct TaskStateLine: View {
    let state: TaskState
    let reason: String?
    let step: TaskStep?

    static func detail(state: TaskState, reason: String?, step: TaskStep?) -> String? {
        switch state {
        case .working:
            let stepWord = step.map(Words.step)
            guard let reason, !reason.isEmpty else { return stepWord }
            guard let stepWord else { return reason }
            return "\(stepWord), \(reason)"
        case .queued, .pending: return reason
        case .done, .closed: return nil
        }
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(Words.state(state))
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Color.state(state))
            if let detail = Self.detail(state: state, reason: reason, step: step) {
                Text(verbatim: detail)
                    .font(.footnote)
                    .foregroundStyle(Color.weak)
                    .lineLimit(3)
            }
        }
    }
}

/// The line a page shows when the server could not be read, with a retry.
struct LoadError: View {
    let message: String
    let retry: () async -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: message)
                .font(.footnote)
                .foregroundStyle(Color.err)
            Button(Words.tryAgain) {
                _Concurrency.Task { await retry() }
            }
            .font(.footnote)
        }
    }
}

/// An empty list's line.
struct EmptyLine: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(Color.weak)
    }
}
