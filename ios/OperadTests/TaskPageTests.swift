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
        XCTAssertEqual(TaskAction.offered(for: .pending), [.done, .runChecksAgain, .close])
        XCTAssertEqual(TaskAction.offered(for: .done), [])
        XCTAssertEqual(TaskAction.offered(for: .closed), [])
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

    func testDoneOnFailedChecksAsksFirstThenMergesPastThem() async {
        let server = FakeServer()
        let model = await loadedModel(server, check: CheckResult(passed: false, current: true))
        server.answer("doneTask", with: Sample.summary("t1", state: .done))

        await model.perform(.done)

        XCTAssertEqual(model.confirmation, .failedChecks)
        XCTAssertEqual(server.calls, [.readTask("t1")])

        await model.confirmDone()

        XCTAssertNil(model.confirmation)
        XCTAssertEqual(server.calls[1], .doneTask("t1", Done(pastFailedChecks: true)))
    }

    func testARefusedDoneShowsTheServersLineAndDoneAnywayAcceptsPastFindings() async {
        let server = FakeServer()
        let model = await loadedModel(server)
        server.refuse("doneTask", with: OperadAPIError(status: 409, message: "the latest review has a major finding"))

        await model.perform(.done)

        XCTAssertEqual(model.confirmation, .refused("the latest review has a major finding"))
        server.answer("doneTask", with: Sample.summary("t1", state: .done))

        await model.confirmDone()

        XCTAssertEqual(server.calls[2], .doneTask("t1", Done(pastReviewFindings: true)))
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
