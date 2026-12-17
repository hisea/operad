import XCTest
@testable import Operad

/// The inbox shows pending tasks and questions, and answers a question.
@MainActor
final class InboxTests: XCTestCase {
    private let pending = InboxItem.task(InboxTask(task: Sample.summary("t1", state: .pending, reason: "waits for you")))
    private let asked = InboxQuestion(
        chat: "chat-t2",
        question: Sample.question("q1", choices: ["Allow", "Deny"]),
        task: Sample.summary("t2")
    )

    func testTheInboxShowsTheServersItems() async {
        let server = FakeServer()
        server.answer("readInbox", with: Inbox(items: [pending, .question(asked)]))
        let model = InboxModel(server: server)

        await model.load()

        XCTAssertEqual(model.items, [pending, .question(asked)])
        XCTAssertEqual(server.calls, [.readInbox])
    }

    func testTheInboxAnswersAQuestion() async {
        let server = FakeServer()
        server.answer("readInbox", with: Inbox(items: [pending, .question(asked)]))
        let model = InboxModel(server: server)
        await model.load()
        server.answer("answerQuestion", with: AnswerReceipt(chat: "chat-t2", question: "q1"))
        server.answer("readInbox", with: Inbox(items: [pending]))

        await model.answer(asked, with: Answer(choice: "Allow"))

        XCTAssertEqual(server.calls, [
            .readInbox,
            .answerQuestion(chat: "chat-t2", question: "q1", Answer(choice: "Allow")),
            .readInbox,
        ])
        XCTAssertEqual(model.items, [pending])
        XCTAssertNil(model.error)
    }

    func testARefusedAnswerKeepsTheQuestionAndSaysWhy() async {
        let server = FakeServer()
        server.answer("readInbox", with: Inbox(items: [.question(asked)]))
        let model = InboxModel(server: server)
        await model.load()
        server.refuse("answerQuestion", with: OperadAPIError(status: 409, message: "this question takes one choice"))

        await model.answer(asked, with: Answer(choices: ["Allow", "Deny"]))

        XCTAssertEqual(model.items, [.question(asked)])
        XCTAssertEqual(model.error, "this question takes one choice")
    }

    func testALoginLinkOpensOnlyAnHTTPSAddress() async {
        let server = FakeServer()
        let login = InboxLogin(prompt: "Log in to Tailscale", url: "https://login.tailscale.com/a/123")
        server.answer("readInbox", with: Inbox(items: [.login(login)]))
        let model = InboxModel(server: server)

        await model.load()

        XCTAssertEqual(model.items, [.login(login)])
        XCTAssertEqual(login.link, URL(string: "https://login.tailscale.com/a/123"))
        XCTAssertNil(InboxLogin(prompt: "x", url: "javascript:alert(1)").link)
        XCTAssertNil(InboxLogin(prompt: "x", url: "http://login.tailscale.com/a/1").link)
    }

    func testALoginPromptShowsNoLinkOfItsOwn() {
        let login = InboxLogin(prompt: "Log in at [this page](https://evil.example/x) or <https://evil.example/y>", url: "https://login.tailscale.com/a/1")

        XCTAssertTrue(login.shownPrompt.runs.allSatisfy { $0.link == nil })
        XCTAssertEqual(String(login.shownPrompt.characters), login.prompt)
    }

    func testAQuestionWithOneChoiceIsAnsweredByTappingIt() {
        let draft = QuestionDraft(question: Sample.question("q", choices: ["Allow", "Deny"]))
        XCTAssertEqual(draft.answer(tapping: "Deny"), Answer(choice: "Deny"))
    }

    func testAQuestionWithSeveralChoicesSendsTheChosenOnes() {
        var draft = QuestionDraft(question: Sample.question("q", choices: ["a", "b", "c"], multiple: true))
        XCTAssertNil(draft.answer(tapping: "a"))
        XCTAssertNil(draft.answer)
        draft.toggle("a")
        draft.toggle("c")
        XCTAssertEqual(draft.answer, Answer(choices: ["a", "c"]))
    }

    func testAQuestionThatTakesTextSendsIt() {
        var draft = QuestionDraft(question: Sample.question("q", freeText: true))
        XCTAssertNil(draft.answer)
        draft.text = "  next Tuesday "
        XCTAssertEqual(draft.answer, Answer(text: "next Tuesday"))
    }
}
