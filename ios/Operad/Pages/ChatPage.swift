import SwiftUI

/// The one chat page of bots, projects and tasks (ADR 0002 D10): the
/// messages, the agent's reply as it is written, its open questions, the
/// task's state for a task's chat, and the field to reply.
struct ChatPage: View {
    @State var model: ChatModel
    let title: String

    @State private var draft = ""
    @State private var sending = false

    var body: some View {
        VStack(spacing: 0) {
            if let task = model.task {
                TaskStateLine(state: task.state, reason: task.reason, step: task.step)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, ThemeSpacing.edge)
                    .padding(.vertical, 6)
                    .background(Color.tint)
            }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        ForEach(model.messages, id: \.id) { message in
                            MessageBubble(message: message)
                        }
                        if !model.reply.isEmpty {
                            Text(verbatim: model.reply)
                                .foregroundStyle(Color.weak)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        ForEach(model.questions, id: \.id) { question in
                            QuestionCard(question: question) { answer in
                                await model.answer(question, with: answer)
                            }
                        }
                        Color.clear.frame(height: 1).id(Self.bottom)
                    }
                    .padding(.horizontal, ThemeSpacing.edge)
                    .padding(.vertical, 10)
                }
                .defaultScrollAnchor(.bottom)
                .onChange(of: model.messages.count) { proxy.scrollTo(Self.bottom) }
                .onChange(of: model.reply) { proxy.scrollTo(Self.bottom) }
            }
            if model.reconnecting {
                Text(Words.reconnecting).font(.footnote).foregroundStyle(Color.weak)
            } else if let error = model.error {
                Text(verbatim: error).font(.footnote).foregroundStyle(Color.err)
            }
            if let followUp = model.followUp {
                NavigationLink {
                    ChatPage(model: ChatModel(server: model.server, id: followUp.chat), title: followUp.task?.title ?? Words.task)
                } label: {
                    Label(followUp.task?.title ?? Words.task, systemImage: "arrow.turn.down.right")
                }
                .padding(.vertical, 4)
            }
            composer
        }
        .background(Color.bg)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.run() }
    }

    private static let bottom = "bottom"

    private var composer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField("", text: $draft, axis: .vertical)
                .lineLimit(1...6)
                .textFieldStyle(.roundedBorder)
            Button(Words.send) {
                let text = draft
                sending = true
                _Concurrency.Task {
                    if await model.send(text) { draft = "" }
                    sending = false
                }
            }
            .buttonStyle(.borderedProminent)
            .tint(Color.acc)
            .disabled(sending || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .padding(.horizontal, ThemeSpacing.edge)
        .padding(.vertical, 8)
        .background(Color.bg)
    }
}

/// One message: the person's on the right, the agent's on the left, a
/// server's line in small type.
struct MessageBubble: View {
    let message: Message

    var body: some View {
        switch message.from {
        case .note:
            Text(verbatim: message.text)
                .font(.footnote)
                .foregroundStyle(Color.weak)
                .frame(maxWidth: .infinity, alignment: .center)
        case .person:
            Text(verbatim: message.text)
                .foregroundStyle(Color.ink)
                .padding(10)
                .background(RoundedRectangle(cornerRadius: 12).fill(Color.tint))
                .frame(maxWidth: .infinity, alignment: .trailing)
        case .agent:
            VStack(alignment: .leading, spacing: 4) {
                Text(ChatText.render(message.text))
                    .foregroundStyle(message.failed == true ? Color.err : Color.ink)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let stats = ReplyStats.line(message) {
                    Text(verbatim: stats)
                        .font(.caption)
                        .foregroundStyle(Color.weak)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .accessibilityIdentifier("stat:\(message.id)")
                }
            }
        }
    }
}

/// An agent's message as text a person reads: inline Markdown (emphasis,
/// code) with every link taken out, so nothing in a message opens a URL when
/// tapped. A link keeps its words and shows its address beside them.
enum ChatText {
    static func render(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        guard let parsed = try? AttributedString(markdown: text, options: options) else {
            return AttributedString(text)
        }
        var shown = AttributedString()
        for run in parsed.runs {
            var piece = AttributedString(parsed[run.range])
            let address = run.link?.absoluteString
            piece.link = nil
            let words = String(piece.characters)
            shown.append(piece)
            if let address, !address.isEmpty, words != address {
                shown.append(AttributedString(" (\(address))"))
            }
        }
        return shown
    }
}

/// The line under an agent's reply, "3m 48s · 86k tokens": how long it took
/// and how many tokens it used, each only when the server knows it. The same
/// forms as the desktop app's.
enum ReplyStats {
    static func line(_ message: Message) -> String? {
        guard message.from == .agent else { return nil }
        var parts: [String] = []
        if let ms = message.tookMs { parts.append(took(ms)) }
        if let count = message.tokens { parts.append(tokens(count)) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// "45s", "3m 48s", "1h 5m"; whole seconds, "<1s" under half a second.
    static func took(_ ms: Int) -> String {
        let total = Int((Double(ms) / 1000).rounded())
        if total < 1 { return "<1s" }
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let seconds = total % 60
        if hours > 0 { return minutes == 0 ? "\(hours)h" : "\(hours)h \(minutes)m" }
        if minutes > 0 { return seconds == 0 ? "\(minutes)m" : "\(minutes)m \(seconds)s" }
        return "\(seconds)s"
    }

    /// The count under 1,000, then "1.5k", "86k", "1.2M".
    static func tokens(_ count: Int) -> String {
        let word = count == 1 ? "token" : "tokens"
        func tenths(_ value: Double) -> String {
            let rounded = (value * 10).rounded() / 10
            return rounded == rounded.rounded() ? String(Int(rounded)) : String(rounded)
        }
        if count < 1000 { return "\(count) \(word)" }
        if count < 10_000 { return "\(tenths(Double(count) / 1000))k \(word)" }
        if count < 999_500 { return "\(Int((Double(count) / 1000).rounded()))k \(word)" }
        return "\(tenths(Double(count) / 1_000_000))M \(word)"
    }
}
