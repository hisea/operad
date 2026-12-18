import XCTest
@testable import Operad

/// A task's page shows the task and sends each of its four actions.
@MainActor
final class TaskPageTests: XCTestCase {
    func testTheTaskPageShowsTheServersTask() async {
        let server = FakeServer()
        let task = Sample.detail("t1", state: .pending, reason: "waits for your review")
        server.answer("readTask", with: task)
        let model = TaskModel(server: server, id: "t1")

        await model.load()

        XCTAssertEqual(model.task, task)
        XCTAssertEqual(model.actions, [.done, .runChecksAgain, .close])
        XCTAssertEqual(server.calls, [.readTask("t1")])
    }

    func testEachStateOffersItsActions() {
        XCTAssertEqual(TaskAction.offered(for: .queued), [.moveToFront, .close])
        XCTAssertEqual(TaskAction.offered(for: .working), [.done, .runChecksAgain, .close])
        XCTAssertEqual(TaskAction.offered(for: .working, step: .review), [.done, .close])
        XCTAssertEqual(TaskAction.offered(for: .pending), [.done, .runChecksAgain, .close])
        XCTAssertEqual(TaskAction.offered(for: .done), [])
        XCTAssertEqual(TaskAction.offered(for: .closed), [])
    }

    func testATaskInReviewOffersDoneAndCloseButNotRunChecksAgain() async {
        let server = FakeServer()
        server.answer("readTask", with: Sample.detail("t1", state: .working, step: .review))
        let model = TaskModel(server: server, id: "t1")

        await model.load()

        XCTAssertEqual(model.actions, [.done, .close])
    }

    private func loadedModel(_ server: FakeServer, check: CheckResult? = nil) async -> TaskModel {
        server.answer("readTask", with: Sample.detail("t1", state: .pending, check: check))
        let model = TaskModel(server: server, id: "t1")
        await model.load()
        return model
    }

    func testDoneSendsDoneAndReadsTheTaskAgain() async {
        let server = FakeServer()
        let model = await loadedModel(server)
        server.answer("doneTask", with: Sample.summary("t1", state: .done))
        server.answer("readTask", with: Sample.detail("t1", state: .done))

        await model.perform(.done)

        XCTAssertEqual(server.calls, [.readTask("t1"), .doneTask("t1", nil), .readTask("t1")])
        XCTAssertEqual(model.task?.state, .done)
        XCTAssertEqual(model.actions, [])
    }

    func testCloseSendsClose() async {
        let server = FakeServer()
        let model = await loadedModel(server)
        server.answer("closeTask", with: Sample.summary("t1", state: .closed))
        server.answer("readTask", with: Sample.detail("t1", state: .closed))

        await model.perform(.close)

        XCTAssertEqual(server.calls[1], .closeTask("t1"))
        XCTAssertEqual(model.task?.state, .closed)
    }

    func testMoveToFrontSendsMoveToFront() async {
        let server = FakeServer()
        let model = await loadedModel(server)
        server.answer("moveTaskToFront", with: Sample.summary("t1", state: .queued, reason: "first in its queue"))

        await model.perform(.moveToFront)

        XCTAssertEqual(server.calls[1], .moveTaskToFront("t1"))
    }

    func testRunChecksAgainSendsRunChecksAgain() async {
        let server = FakeServer()
        let model = await loadedModel(server)
        server.answer("runChecksAgain", with: Sample.summary("t1", state: .working, step: .check))

        await model.perform(.runChecksAgain)

        XCTAssertEqual(server.calls[1], .runChecksAgain("t1"))
    }

    /// The server's lines, as src/tasks/tasks.ts and src/projects/review.ts write them.
    private let failedChecks = #"task "t1" has not passed its checks on the latest work; a person can confirm to merge it without them"#
    private let reviewFindings = #"the latest review of task "t1" has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them"#

    func testDoneRefusedForFailedChecksAsksThenMergesPastThem() async {
        let server = FakeServer()
        let model = await loadedModel(server)
        server.refuse("doneTask", with: OperadAPIError(status: 409, message: failedChecks))

        await model.perform(.done)

        XCTAssertEqual(model.confirmation, TaskModel.Confirmation(message: failedChecks, next: Done(pastFailedChecks: true)))
        XCTAssertNil(model.error)
        server.answer("doneTask", with: Sample.summary("t1", state: .done))

        await model.confirmDone()

        XCTAssertNil(model.confirmation)
        XCTAssertEqual(server.calls[1], .doneTask("t1", nil))
        XCTAssertEqual(server.calls[2], .doneTask("t1", Done(pastFailedChecks: true)))
    }

    func testDoneRefusedForReviewFindingsAcceptsPastThemAndKeepsWhatWasConfirmed() async {
        let server = FakeServer()
        let model = await loadedModel(server)
        server.refuse("doneTask", with: OperadAPIError(status: 409, message: failedChecks))
        await model.perform(.done)
        server.refuse("doneTask", with: OperadAPIError(status: 409, message: reviewFindings))

        await model.confirmDone()

        XCTAssertEqual(model.confirmation?.next, Done(pastFailedChecks: true, pastReviewFindings: true))
        server.answer("doneTask", with: Sample.summary("t1", state: .done))

        await model.confirmDone()

        XCTAssertEqual(server.calls[3], .doneTask("t1", Done(pastFailedChecks: true, pastReviewFindings: true)))
    }

    func testAnUnknownRefusalOfDoneShowsItsLineOnly() async {
        let server = FakeServer()
        let model = await loadedModel(server)
        let stale = #"the latest review of task "t1" read commit abc, but the commit to be merged is def; open a new review or reply to the task"#
        server.refuse("doneTask", with: OperadAPIError(status: 409, message: stale))

        await model.perform(.done)

        XCTAssertNil(model.confirmation)
        XCTAssertEqual(model.error, stale)
        XCTAssertEqual(server.calls, [.readTask("t1"), .doneTask("t1", nil)])
    }

    func testTheMatchedLinesAreTheServersOwn() throws {
        // The repository's sources, read from this test file's place: the
        // simulator reads the Mac's files.
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let tasks = try String(contentsOf: root.appendingPathComponent("src/tasks/tasks.ts"), encoding: .utf8)
        let review = try String(contentsOf: root.appendingPathComponent("src/projects/review.ts"), encoding: .utf8)
        // The task id stands between the quotes in the server's template.
        let failedChecksTemplate = #"has not passed its checks on the latest work${"#
        XCTAssertTrue(tasks.contains(failedChecksTemplate))
        XCTAssertTrue(TaskModel.failedChecksLine.hasPrefix("has not passed its checks on the latest work; "))
        XCTAssertTrue(tasks.contains(#"failed ? "; a person can confirm to merge it without them" : """#))
        XCTAssertTrue(review.contains(TaskModel.reviewFindingsLine))
    }

    func testARefusedActionShowsTheServersLine() async {
        let server = FakeServer()
        let model = await loadedModel(server)
        server.refuse("closeTask", with: OperadAPIError(status: 409, message: "the task has ended"))

        await model.perform(.close)

        XCTAssertEqual(model.error, "the task has ended")
        XCTAssertNil(model.confirmation)
    }
}
