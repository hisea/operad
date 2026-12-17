import SwiftUI

/// One task: its state with the reason or step, its four actions, its
/// reports and result, and its chat (ADR 0002 D3, D10).
struct TaskPage: View {
    @State var model: TaskModel

    var body: some View {
        List {
            if let error = model.error {
                Text(verbatim: error)
                    .font(.footnote)
                    .foregroundStyle(Color.err)
            }
            if let task = model.task {
                Section {
                    Text(verbatim: task.title ?? task.id)
                        .font(.headline)
                        .foregroundStyle(Color.ink)
                    TaskStateLine(state: task.state, reason: task.reason, step: task.step)
                    LabeledContent(Words.queue) { Text(verbatim: task.queue) }
                    if let model = task.model {
                        LabeledContent(Words.model) { Text(verbatim: model) }
                    }
                }
                if !self.model.actions.isEmpty {
                    Section {
                        ForEach(self.model.actions, id: \.self) { action in
                            Button(action.title, role: action == .close ? .destructive : nil) {
                                _Concurrency.Task { await self.model.perform(action) }
                            }
                            .disabled(self.model.busy)
                        }
                    }
                }
                Section {
                    NavigationLink(Words.chat) {
                        ChatPage(model: ChatModel(server: self.model.server, id: task.chat), title: task.title ?? task.id)
                    }
                }
                if !task.reports.isEmpty {
                    Section(Words.report) {
                        ForEach(Array(task.reports.enumerated()), id: \.offset) { _, report in
                            Text(verbatim: report.text)
                                .font(.footnote)
                                .foregroundStyle(report.silent ? Color.weak : Color.ink)
                        }
                    }
                }
                if let result = task.result {
                    Section {
                        Text(verbatim: result).font(.footnote)
                    }
                }
            }
        }
        .navigationTitle(Words.task)
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
        .refreshable { await model.load() }
        .confirmationDialog(
            confirmationText,
            isPresented: Binding(
                get: { model.confirmation != nil },
                set: { shown in if !shown { model.cancelConfirmation() } }
            ),
            titleVisibility: .visible
        ) {
            Button(Words.doneAnyway, role: .destructive) {
                _Concurrency.Task { await model.confirmDone() }
            }
            Button(Words.cancel, role: .cancel) { model.cancelConfirmation() }
        }
    }

    private var confirmationText: String {
        switch model.confirmation {
        case .failedChecks: return Words.checksFailed
        case let .refused(message): return message
        case nil: return ""
        }
    }
}
