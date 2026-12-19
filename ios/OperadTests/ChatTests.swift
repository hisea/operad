import XCTest
@testable import Operad

/// The chat page applies its stream's events in order, and again after a
/// reconnect from the last event it applied.
@MainActor
final class ChatTests: XCTestCase {
    /// The waits a model asked for before reconnecting; returns at once.
    private final class Delays {
        var attempts: [Int] = []
    }

    private func event(_ id: String?, _ event: ChatEvent) -> ChatStreamEvent {
        ChatStreamEvent(id: id, event: event)
    }

    func testTheChatAppliesItsEventsInOrderAndAfterAReconnect() async throws {
        let server = FakeServer()
        let first = Sample.message("m1", from: .person, "Fix the build")
        server.answer("readChat", with: Sample.chat("c1", messages: [first], task: Sample.summary("t1", state: .queued), lastEventId: "10"))
        let delays = Delays()
        let model = ChatModel(server: server, id: "c1") { attempt in
            await MainActor.run { delays.attempts.append(attempt) }
        }
        let run = Task { await model.run() }

        let nextOne = await server.nextConnection()
        let one = try XCTUnwrap(nextOne)
        XCTAssertEqual(one.chat, "c1")
        XCTAssertEqual(one.lastEventId, "10")
        XCTAssertEqual(model.messages, [first])
        XCTAssertEqual(model.task?.state, .queued)

        let reply = Sample.message("m2", from: .person, "and the tests")
        one.continuation.yield(event("11", .message(MessageEvent(message: reply))))
        one.continuation.yield(event("12", .task(TaskEvent(task: Sample.summary("t1", state: .working, step: .work)))))
        one.continuation.yield(event(nil, .output(OutputEvent(from: 0, text: "Look"))))
        one.continuation.yield(event(nil, .output(OutputEvent(from: 4, text: "ing at"))))
        one.continuation.yield(event("13", .question(QuestionEvent(question: Sample.question("q1", choices: ["Allow", "Deny"])))))
        one.continuation.finish(throwing: URLError(.networkConnectionLost))

        let nextTwo = await server.nextConnection()
        let two = try XCTUnwrap(nextTwo)
        XCTAssertEqual(two.lastEventId, "13")
        XCTAssertEqual(model.messages, [first, reply])
        XCTAssertEqual(model.task?.state, .working)
        XCTAssertEqual(model.task?.step, .work)
        XCTAssertEqual(model.reply, "Looking at")
        XCTAssertEqual(model.questions.map(\.id), ["q1"])
        XCTAssertTrue(model.reconnecting)
        XCTAssertEqual(delays.attempts, [0])

        // On each connect the reply so far comes again from its start.
        two.continuation.yield(event(nil, .output(OutputEvent(from: 0, text: "Looking at it"))))
        XCTAssertEqual(server.calls.filter { $0 == .readChat("c1") }.count, 1)
        two.continuation.yield(event("14", .questionEnd(QuestionEndEvent(question: "q1", reason: .answered))))
        let answer = Sample.message("m3", from: .agent, "Looking at it: fixed.")
        two.continuation.yield(event("15", .message(MessageEvent(message: answer))))
        two.continuation.finish()

        let nextThree = await server.nextConnection()
        let three = try XCTUnwrap(nextThree)
        XCTAssertEqual(three.lastEventId, "15")
        XCTAssertEqual(model.messages, [first, reply, answer])
        XCTAssertEqual(model.reply, "")
        XCTAssertEqual(model.questions, [])
        XCTAssertTrue(model.reconnecting)
        XCTAssertEqual(delays.attempts, [0, 0])
        XCTAssertEqual(server.calls.filter { $0 == .readChat("c1") }.count, 1)

        run.cancel()
        await run.value
    }

    func testAnOutputEventCutsTheReplyAtTheServersCharacterCount() {
        let model = ChatModel(server: FakeServer(), id: "c1")
        model.apply(event(nil, .output(OutputEvent(from: 0, text: "😀ab"))))
        // The emoji is two UTF-16 units, as a JavaScript string counts it.
        model.apply(event(nil, .output(OutputEvent(from: 3, text: "c"))))
        XCTAssertEqual(model.reply, "😀ac")
    }

    func testAMessageTheStreamSendsAgainIsShownOnce() {
        let model = ChatModel(server: FakeServer(), id: "c1")
        let message = Sample.message("m1", from: .person, "hello")
        model.apply(event("1", .message(MessageEvent(message: message))))
        model.apply(event("1", .message(MessageEvent(message: message))))
        XCTAssertEqual(model.messages, [message])
    }

    func testSendingAReplyPostsItAndShowsItOnce() async {
        let server = FakeServer()
        let model = ChatModel(server: server, id: "c1")
        let sent = Sample.message("m9", from: .person, "go on")
        server.answer("sendMessage", with: MessageReceipt(chat: "c1", delivered: true, message: sent))

        // The stream can bring the message before the reply's answer does.
        model.apply(event("20", .message(MessageEvent(message: sent))))
        let accepted = await model.send("  go on ")

        XCTAssertTrue(accepted)
        XCTAssertEqual(server.calls, [.sendMessage("c1", NewMessage(text: "go on"))])
        XCTAssertEqual(model.messages, [sent])
        XCTAssertNil(model.followUp)
    }

    func testAReplyToADoneTaskShowsTheNewTask() async {
        let server = FakeServer()
        let model = ChatModel(server: server, id: "c1")
        let receipt = MessageReceipt(chat: "chat-t2", delivered: true, task: Sample.summary("t2", state: .queued))
        server.answer("sendMessage", with: receipt)

        _ = await model.send("one more thing")

        XCTAssertEqual(model.followUp, receipt)
        XCTAssertEqual(model.messages, [])
    }

    func testTheChatAnswersAQuestion() async {
        let server = FakeServer()
        let model = ChatModel(server: server, id: "c1")
        let question = Sample.question("q1", freeText: true)
        model.apply(event("1", .question(QuestionEvent(question: question))))
        server.answer("answerQuestion", with: AnswerReceipt(chat: "c1", question: "q1"))

        await model.answer(question, with: Answer(text: "tomorrow"))

        XCTAssertEqual(server.calls, [.answerQuestion(chat: "c1", question: "q1", Answer(text: "tomorrow"))])
        XCTAssertEqual(model.questions, [])
    }

    func testALinkInAnAgentsMessageIsNotALink() {
        let shown = ChatText.render("See [the fix](https://example.com/x) and <https://example.org/y>, **done**.")

        XCTAssertTrue(shown.runs.allSatisfy { $0.link == nil })
        XCTAssertEqual(String(shown.characters), "See the fix (https://example.com/x) and https://example.org/y, done.")
    }

    func testAMessageWithItemsStillDecodes() throws {
        let json = """
        {
          "id": "m1",
          "from": "agent",
          "text": "Done.",
          "attachments": [],
          "time": 1,
          "items": [
            { "kind": "text", "text": "Done." },
            { "kind": "thinking", "text": "thinking" },
            { "kind": "tool", "name": "bash", "summary": "ls", "result": "ok" },
            { "kind": "tool", "name": "bash", "summary": "rm", "result": "refused", "reason": "refused by the access profile" }
          ]
        }
        """
        let message = try JSONDecoder().decode(Message.self, from: Data(json.utf8))
        XCTAssertEqual(message.text, "Done.")
        XCTAssertEqual(message.items?.count, 4)
    }

    func testAnItemEventDecodesAndLeavesTheChatAsItIs() throws {
        let json = """
        {
          "type": "item",
          "index": 0,
          "at": 0,
          "item": { "kind": "thinking", "text": "weigh it" }
        }
        """
        let decoded = try JSONDecoder().decode(ChatEvent.self, from: Data(json.utf8))
        XCTAssertEqual(decoded, .item(ItemEvent(index: 0, at: 0, item: .thinking(MessageThinkingItem(text: "weigh it")))))
        let model = ChatModel(server: FakeServer(), id: "c1")
        model.apply(ChatStreamEvent(id: nil, event: decoded))
        XCTAssertTrue(model.messages.isEmpty)
        XCTAssertTrue(model.questions.isEmpty)
        XCTAssertEqual(model.reply, "")
        XCTAssertNil(model.lastEventId)
    }

    func testAnAgentsReplyShowsItsTimeAndTokensEachOnlyWhenKnown() {
        func reply(_ from: MessageFrom, took: Int?, tokens: Int?) -> Message {
            Message(id: "m", from: from, text: "x", attachments: [], tookMs: took, tokens: tokens, time: 1)
        }

        XCTAssertEqual(ReplyStats.line(reply(.agent, took: 228_000, tokens: 86_000)), "3m 48s · 86k tokens")
        XCTAssertEqual(ReplyStats.line(reply(.agent, took: 228_000, tokens: nil)), "3m 48s")
        XCTAssertEqual(ReplyStats.line(reply(.agent, took: nil, tokens: 842)), "842 tokens")
        XCTAssertNil(ReplyStats.line(reply(.agent, took: nil, tokens: nil)))
        XCTAssertNil(ReplyStats.line(reply(.person, took: 1_000, tokens: 5)))
        XCTAssertEqual(ReplyStats.took(400), "<1s")
        XCTAssertEqual(ReplyStats.took(45_000), "45s")
        XCTAssertEqual(ReplyStats.took(300_000), "5m")
        XCTAssertEqual(ReplyStats.took(3_900_000), "1h 5m")
        XCTAssertEqual(ReplyStats.tokens(1_500), "1.5k tokens")
        XCTAssertEqual(ReplyStats.tokens(999_600), "1M tokens")
        XCTAssertEqual(ReplyStats.tokens(1_240_000), "1.2M tokens")
    }
}
