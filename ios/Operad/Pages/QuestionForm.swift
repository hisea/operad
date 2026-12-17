import SwiftUI

/// What the person gives a question, and the answer it becomes.
///
/// A question with choices and one answer is answered by tapping a choice. A
/// question that takes several choices or free text is answered with the
/// Answer button once something is given. The server reads `choice`,
/// `choices` and `text` (`answerFor` in `src/connection/tools.ts`); a yes/no
/// question comes with its two choices, so the app sends their labels.
struct QuestionDraft: Equatable {
    let question: Question
    var selected: [String] = []
    var text = ""

    init(question: Question) {
        self.question = question
    }

    var choices: [Choice] { question.choices ?? [] }
    var takesSeveral: Bool { question.multiple == true }
    /// Free text when the question says so, or when it offers nothing else.
    var takesText: Bool { question.freeText == true || choices.isEmpty }

    /// The answer a tap on a choice sends at once, when the question takes
    /// one choice and no text.
    func answer(tapping label: String) -> Answer? {
        guard !takesSeveral, !takesText else { return nil }
        return Answer(choice: label)
    }

    mutating func toggle(_ label: String) {
        if let at = selected.firstIndex(of: label) {
            selected.remove(at: at)
        } else if takesSeveral {
            selected.append(label)
        } else {
            selected = [label]
        }
    }

    /// The answer the Answer button sends, or `nil` while nothing is given.
    var answer: Answer? {
        let text = self.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let given = text.isEmpty ? nil : text
        if takesSeveral, !selected.isEmpty {
            return Answer(choices: selected, text: given)
        }
        if let one = selected.first {
            return Answer(choice: one, text: given)
        }
        return given.map { Answer(text: $0) }
    }
}

/// A question with its choices and the field it takes: the same card in the
/// inbox and in a chat.
struct QuestionCard: View {
    let question: Question
    let onAnswer: (Answer) async -> Void

    @State private var draft: QuestionDraft
    @State private var sending = false

    init(question: Question, onAnswer: @escaping (Answer) async -> Void) {
        self.question = question
        self.onAnswer = onAnswer
        _draft = State(initialValue: QuestionDraft(question: question))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: question.text)
                .foregroundStyle(Color.ink)
            ForEach(draft.choices, id: \.label) { choice in
                Button {
                    if let answer = draft.answer(tapping: choice.label) {
                        submit(answer)
                    } else {
                        draft.toggle(choice.label)
                    }
                } label: {
                    HStack(alignment: .top) {
                        if draft.takesSeveral || draft.takesText {
                            Image(systemName: draft.selected.contains(choice.label) ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(Color.accText)
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: choice.label).foregroundStyle(Color.ink)
                            if let description = choice.description {
                                Text(verbatim: description).font(.footnote).foregroundStyle(Color.weak)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(8)
                    .background(RoundedRectangle(cornerRadius: 8).stroke(Color.rule))
                }
                .buttonStyle(.plain)
                .disabled(sending)
            }
            if draft.takesText {
                TextField("", text: $draft.text, axis: .vertical)
                    .textFieldStyle(.roundedBorder)
            }
            if draft.takesSeveral || draft.takesText {
                Button(Words.answer) {
                    if let answer = draft.answer { submit(answer) }
                }
                .buttonStyle(.borderedProminent)
                .tint(Color.acc)
                .disabled(draft.answer == nil || sending)
            }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color.tint))
    }

    private func submit(_ answer: Answer) {
        sending = true
        _Concurrency.Task {
            await onAnswer(answer)
            sending = false
        }
    }
}
