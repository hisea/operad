import XCTest
@testable import Operad

/// The projects, bots and tasks pages show what the server answers and ask
/// for the right resource.
@MainActor
final class PagesTests: XCTestCase {
    func testTheProjectsPageShowsTheServersProjects() async {
        let server = FakeServer()
        let projects = [
            Project(id: "operad", name: "operad", chat: "c1", queues: ["default"], defaultQueue: "default", doneBy: .accept),
            Project(id: "notes", chat: "c2", queues: ["main"], defaultQueue: "main", doneBy: .checks),
        ]
        server.answer("listProjects", with: ProjectList(projects: projects))
        let model = ProjectsModel(server: server)

        await model.load()

        XCTAssertEqual(model.projects, projects)
        XCTAssertNil(model.error)
        XCTAssertEqual(server.calls, [.listProjects])
    }

    func testAPageShowsTheServersRefusal() async {
        let server = FakeServer()
        server.refuse("listProjects", with: OperadAPIError(status: 500, message: "the store is closed"))
        let model = ProjectsModel(server: server)

        await model.load()

        XCTAssertEqual(model.error, "the store is closed")
        XCTAssertTrue(model.projects.isEmpty)
    }

    func testTheBotsPageShowsTheServersBots() async {
        let server = FakeServer()
        let bots = [Bot(id: "home", name: "Home", agent: "claude", model: "opus", chat: "c-home")]
        server.answer("listBots", with: BotList(bots: bots))
        let model = BotsModel(server: server)

        await model.load()

        XCTAssertEqual(model.bots, bots)
        XCTAssertEqual(server.calls, [.listBots])
    }

    func testTheTasksPageShowsEveryTaskNewestFirst() async {
        let server = FakeServer()
        server.answer("listTasks", with: TaskList(tasks: [Sample.summary("t1"), Sample.summary("t2")]))
        let model = TasksModel(server: server)

        await model.load()

        XCTAssertEqual(model.tasks.map(\.id), ["t2", "t1"])
        XCTAssertEqual(server.calls, [.listTasks(project: nil, bot: nil, state: nil)])
    }

    func testAProjectsTasksAreAskedForThatProject() async {
        let server = FakeServer()
        server.answer("listTasks", with: TaskList(tasks: []))

        await TasksModel(server: server, project: "operad").load()
        await TasksModel(server: server, bot: "home").load()

        XCTAssertEqual(server.calls, [
            .listTasks(project: "operad", bot: nil, state: nil),
            .listTasks(project: nil, bot: "home", state: nil),
        ])
    }

    func testATaskShowsItsReasonWhenQueuedOrPendingAndItsStepWhenWorking() {
        XCTAssertEqual(TaskStateLine.detail(state: .working, reason: nil, step: .check), Words.step(.check))
        XCTAssertEqual(TaskStateLine.detail(state: .working, reason: nil, step: .review), "in review")
        XCTAssertEqual(TaskStateLine.detail(state: .working, reason: "queue \"checks\" is full", step: .check), "check, queue \"checks\" is full")
        XCTAssertEqual(TaskStateLine.detail(state: .working, reason: "queue \"checks\" is full", step: .merge), "merge, queue \"checks\" is full")
        XCTAssertEqual(Words.step(.review), "in review")
        XCTAssertEqual(TaskStateLine.detail(state: .pending, reason: "the review is clean", step: nil), "the review is clean")
        XCTAssertEqual(TaskStateLine.detail(state: .queued, reason: "waits for t1", step: nil), "waits for t1")
        XCTAssertNil(TaskStateLine.detail(state: .done, reason: "old", step: .merge))
    }

    func testTheStateWordsAreADR0002s() {
        XCTAssertEqual(TaskState.allCases.map(Words.state), ["Queued", "Working", "Pending", "Done", "Closed"])
        XCTAssertEqual(TaskAction.allCases.map(\.title), ["Done", "Close", "Move to front", "Run checks again"])
    }
}
