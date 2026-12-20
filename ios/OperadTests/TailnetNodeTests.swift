import XCTest
@testable import Operad

/// The node behind the Settings row, its hostname and its state directory,
/// with a fake backend and a test clock: nothing here waits on real time.
@MainActor
final class TailnetNodeTests: XCTestCase {
    private var defaults: UserDefaults!
    private var suiteName: String!
    private var base: URL!
    private var opened: [URL] = []
    private var dismissed = 0
    private var clock: TestClock!

    override func setUp() async throws {
        suiteName = "TailnetNodeTests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)
        base = FileManager.default.temporaryDirectory
            .appendingPathComponent("TailnetNodeTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        opened = []
        dismissed = 0
        clock = TestClock()
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: suiteName)
        try? FileManager.default.removeItem(at: base)
    }

    private func makeManager(
        backend: FakeTailnetNode,
        hostname: String = "operad-test",
        network: (any NetworkPathObserving)? = nil,
        startWait: TimeInterval = TailnetNodeManager.foregroundWait,
        protectState: @escaping (URL) throws -> Void = { _ in }
    ) -> TailnetNodeManager {
        let clock = self.clock!
        return TailnetNodeManager(
            defaults: defaults,
            hostname: hostname,
            stateBase: base,
            backend: backend,
            now: { clock.now() },
            pause: { seconds in await clock.pause(seconds) },
            presentLogin: { [weak self] url in self?.opened.append(url) },
            dismissLogin: { [weak self] in self?.dismissed += 1 },
            network: network,
            startWait: startWait,
            protectState: protectState
        )
    }

    func testTheNodeIsOffByDefault() {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)

        XCTAssertFalse(manager.isEnabled)
        XCTAssertEqual(manager.state, .stopped)
        XCTAssertEqual(manager.stateText, TailnetWords.stopped)
        XCTAssertEqual(manager.stateText, "Stopped")
        XCTAssertEqual(manager.hostname, "operad-test")
        XCTAssertTrue(backend.started.isEmpty)
    }

    func testTurningOnStartsTheNodeAndShowsTheTailnet() async {
        let backend = FakeTailnetNode()
        backend.nextState = .running(tailnet: "example.ts.net")
        let manager = makeManager(backend: backend)

        await manager.setEnabled(true)

        XCTAssertTrue(manager.isEnabled)
        XCTAssertEqual(backend.started.count, 1)
        XCTAssertEqual(backend.started.first?.hostname, "operad-test")
        XCTAssertEqual(backend.started.first?.controlURL, TailnetNodeManager.defaultControlURL)
        XCTAssertEqual(
            backend.started.first?.stateDirectory.lastPathComponent,
            TailnetStateDirectory.name
        )
        XCTAssertEqual(manager.state, .running(tailnet: "example.ts.net"))
        XCTAssertEqual(manager.tailnetName, "example.ts.net")
        XCTAssertEqual(manager.stateText, TailnetWords.running)
        XCTAssertEqual(manager.stateText, "Running")
    }

    /// A waiting login is shown as its URL, and the URL is opened once, not
    /// again for a repeated status; the row opens it again on a tap.
    func testNeedsLoginShowsTheURLAndOpensItOnce() async {
        let login = URL(string: "https://login.tailscale.com/a/abcdef")!
        let backend = FakeTailnetNode()
        backend.nextState = .needsLogin(login)
        let manager = makeManager(backend: backend)

        await manager.setEnabled(true)

        XCTAssertEqual(manager.state, .needsLogin(login))
        XCTAssertEqual(manager.loginURL, login)
        XCTAssertEqual(opened, [login])
        XCTAssertEqual(manager.stateText, TailnetWords.needsLogin)
        XCTAssertEqual(manager.stateText, "Needs login")

        backend.publish(.needsLogin(login))
        XCTAssertEqual(opened, [login], "a repeated status opened the browser again")

        manager.openLoginPage()
        XCTAssertEqual(opened, [login, login])

        // The login is done once the node runs: the app closes the sheet
        // instead of leaving a finished login on screen.
        backend.publish(.running(tailnet: "example.ts.net"))
        XCTAssertEqual(dismissed, 1)
        XCTAssertEqual(manager.state, .running(tailnet: "example.ts.net"))
    }

    func testTurningOffStopsTheNodeAndKeepsItsState() async throws {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)
        XCTAssertTrue(FileManager.default.fileExists(atPath: manager.stateDirectory.path))

        await manager.setEnabled(false)

        XCTAssertFalse(manager.isEnabled)
        XCTAssertEqual(backend.stopCount, 1)
        XCTAssertEqual(manager.state, .stopped)
        XCTAssertFalse(defaults.bool(forKey: TailnetNodeManager.enabledKey))
        XCTAssertTrue(
            FileManager.default.fileExists(atPath: manager.stateDirectory.path),
            "turning the switch off must keep the node's state"
        )
    }

    func testLogOutForgetsTheNodeState() async throws {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)
        try Data("node state".utf8).write(to: manager.stateDirectory.appendingPathComponent("state"))

        await manager.logOut()

        XCTAssertEqual(backend.logOutCount, 1)
        XCTAssertEqual(manager.state, .stopped)
        XCTAssertFalse(manager.isEnabled)
        XCTAssertFalse(defaults.bool(forKey: TailnetNodeManager.enabledKey))
        XCTAssertFalse(
            FileManager.default.fileExists(atPath: manager.stateDirectory.path),
            "log out must remove the state directory"
        )
    }

    func testBackgroundStopsTheNodeUnlessAStreamWasOpen() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)
        XCTAssertEqual(backend.started.count, 1)

        await manager.enteredBackground(streamOpen: false)
        XCTAssertEqual(backend.stopCount, 1)
        XCTAssertEqual(manager.state, .stopped)
        XCTAssertTrue(manager.isEnabled, "the off switch was not the person's choice")

        await manager.enteredForeground()
        XCTAssertEqual(backend.started.count, 2)
        XCTAssertEqual(manager.state, .running(tailnet: "example.ts.net"))

        // A stream that was open in the foreground keeps the node up.
        await manager.enteredBackground(streamOpen: true)
        XCTAssertEqual(backend.stopCount, 1)
        XCTAssertEqual(manager.state, .running(tailnet: "example.ts.net"))

        await manager.enteredForeground()
        XCTAssertEqual(backend.started.count, 2)
        XCTAssertEqual(manager.state, .running(tailnet: "example.ts.net"))
    }

    func testForegroundStartsAnEnabledNodeAndLeavesADisabledOneAlone() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)

        await manager.enteredForeground()
        XCTAssertTrue(backend.started.isEmpty)
        XCTAssertEqual(manager.state, .stopped)

        await manager.setEnabled(true)
        await manager.enteredBackground(streamOpen: false)
        XCTAssertEqual(backend.stopCount, 1)

        await manager.enteredForeground()
        XCTAssertEqual(backend.started.count, 2)
        XCTAssertEqual(manager.state, .running(tailnet: "example.ts.net"))
    }

    func testTheEnabledChoiceSurvivesARelaunch() async {
        let first = makeManager(backend: FakeTailnetNode())
        await first.setEnabled(true)

        let secondBackend = FakeTailnetNode()
        let second = makeManager(backend: secondBackend)
        XCTAssertTrue(second.isEnabled, "the switch did not read the stored choice")
        XCTAssertEqual(second.state, .stopped)
        XCTAssertTrue(secondBackend.started.isEmpty, "reading the choice started the node")
    }

    /// The answer to "how long from start to running?" is measured once the
    /// node says running, not when `start` returns.
    func testStartToRunningIsMeasured() async {
        let backend = FakeTailnetNode()
        backend.publishesOnStart = false
        let manager = makeManager(backend: backend)

        await manager.setEnabled(true)
        XCTAssertNil(manager.lastStartSeconds)
        clock.advance(by: 1.5)
        backend.publish(.running(tailnet: nil))

        XCTAssertEqual(manager.lastStartSeconds ?? -1, 1.5, accuracy: 0.0001)
    }

    /// Unpair and a 401 take the Settings switch away, so the node they leave
    /// behind stops; the stored choice stays for the next pairing.
    func testStopForUnpairStopsTheNodeAndKeepsTheChoice() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        await manager.stopForUnpair()

        XCTAssertEqual(backend.stopCount, 1)
        XCTAssertEqual(manager.state, .stopped)
        XCTAssertTrue(manager.isEnabled)
        XCTAssertTrue(defaults.bool(forKey: TailnetNodeManager.enabledKey))
    }

    /// A login opened moments ago may still be in the in-app sheet, or the
    /// person may have switched apps for a 2FA code. A background then keeps
    /// the same node waiting and does not open a second login on the return.
    func testABackgroundDuringAFreshLoginKeepsTheNodeAndDoesNotReopen() async {
        let login = URL(string: "https://login.tailscale.com/a/abcdef")!
        let backend = FakeTailnetNode()
        backend.nextState = .needsLogin(login)
        let manager = makeManager(backend: backend)

        await manager.setEnabled(true)
        XCTAssertEqual(opened, [login])
        XCTAssertEqual(backend.started.count, 1)

        clock.advance(by: 60)
        await manager.enteredBackground(streamOpen: false)
        XCTAssertEqual(backend.stopCount, 0, "a fresh login keeps the node waiting")
        XCTAssertEqual(manager.state, .needsLogin(login))

        await manager.enteredForeground()
        XCTAssertEqual(opened, [login], "the same login URL was opened a second time")
        XCTAssertEqual(backend.started.count, 1)
        XCTAssertEqual(manager.state, .needsLogin(login))
    }

    /// The grace is ten minutes; after it the normal background rule stops the
    /// node.
    func testABackgroundAfterTheLoginWindowStopsTheNode() async {
        let login = URL(string: "https://login.tailscale.com/a/abcdef")!
        let backend = FakeTailnetNode()
        backend.nextState = .needsLogin(login)
        let manager = makeManager(backend: backend)

        await manager.setEnabled(true)
        clock.advance(by: TailnetNodeManager.loginGrace + 1)
        await manager.enteredBackground(streamOpen: false)

        XCTAssertEqual(backend.stopCount, 1)
        XCTAssertEqual(manager.state, .stopped)
    }

    /// A foreground start waits for a background stop that is still running,
    /// then starts because the person still has the node enabled.
    func testForegroundWaitsForAnInFlightBackgroundStop() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        backend.stopGate.hold()
        let background = Task { await manager.enteredBackground(streamOpen: false) }
        await until { backend.stopCount == 1 }
        let foreground = Task { await manager.enteredForeground() }
        await until { manager.foregroundStartPending }
        XCTAssertEqual(backend.started.count, 1, "the start overtook the stop")
        backend.stopGate.open()
        await foreground.value
        await background.value

        XCTAssertEqual(backend.stopCount, 1)
        XCTAssertEqual(backend.started.count, 2)
        XCTAssertEqual(manager.state, .running(tailnet: "example.ts.net"))
    }

    /// The login sheet belongs to the node that stops; turning the switch off
    /// closes it rather than leaving a login for a node that is gone.
    func testTurningOffClosesAWaitingLogin() async {
        let login = URL(string: "https://login.tailscale.com/a/abcdef")!
        let backend = FakeTailnetNode()
        backend.nextState = .needsLogin(login)
        let manager = makeManager(backend: backend)

        await manager.setEnabled(true)
        XCTAssertEqual(dismissed, 0)
        await manager.setEnabled(false)

        XCTAssertEqual(dismissed, 1)
        XCTAssertEqual(manager.state, .stopped)
    }

    /// A foreground that starts while a background stop is in flight must not
    /// start an enabled node after the app has gone back to the background.
    func testForegroundDoesNotStartAfterABackgroundDuringTheStopWait() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        backend.stopGate.hold()
        let background = Task { await manager.enteredBackground(streamOpen: false) }
        await until { backend.stopCount == 1 }
        let foreground = Task { await manager.enteredForeground() }
        // The foreground now waits on the stop; the app leaves again.
        await until { manager.foregroundStartPending }
        await manager.enteredBackground(streamOpen: true)
        backend.stopGate.open()
        await foreground.value
        await background.value

        XCTAssertEqual(backend.started.count, 1, "a backgrounded app started the node")
        XCTAssertEqual(manager.state, .stopped)
    }

    /// A node an open stream kept up in the background has a stale session
    /// after suspension. Returning to the foreground drops that session and
    /// arms recovery, so the first failure replaces it.
    func testForegroundAfterAStreamKeptTheNodeUpDropsItsStaleSessionAndArmsRecovery() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)
        await manager.enteredBackground(streamOpen: true)
        XCTAssertTrue(manager.state.isRunning)

        await manager.enteredForeground()

        XCTAssertEqual(backend.sessionDrops, 1, "the kept-alive node reused its suspended session")
        XCTAssertEqual(backend.started.count, 1)
        let recovered = await manager.recoverAfterNetworkChange()
        XCTAssertTrue(recovered, "the foreground return did not arm recovery for the stale session")
        XCTAssertEqual(backend.started.count, 2)
    }

    /// The foreground wait budget counts foreground (active) time only. A long
    /// background trip does not spend it: on return the remaining budget
    /// still applies.
    func testTheForegroundWaitPausesItsBudgetInTheBackground() async {
        let backend = FakeTailnetNode()
        backend.publishesOnStart = false
        let manager = makeManager(backend: backend, startWait: 0.5)
        await manager.setEnabled(true)
        XCTAssertFalse(manager.state.isRunning)
        let start = clock.now()

        let wait = Task { await manager.waitForRunning() }
        await clock.waitForPause(endingAt: start.addingTimeInterval(0.5))
        clock.advance(by: 0.3)
        await manager.enteredBackground(streamOpen: false)
        XCTAssertEqual(manager.state, .stopped)
        clock.advance(by: 60)
        await manager.enteredForeground()

        // The wait goes on with the 0.2 s of its budget the background left.
        let returned = clock.now()
        let outcome = await firstOf(wait, orPauseOn: clock) { deadlines in
            deadlines.contains { $0 > returned }
        }
        guard case let .paused(deadlines) = outcome else {
            return XCTFail("the background trip spent the wait's budget: \(outcome)")
        }
        XCTAssertEqual(deadlines.count, 1)
        XCTAssertEqual(
            deadlines.first?.timeIntervalSince(returned) ?? -1,
            0.2,
            accuracy: 0.000_001,
            "the wait did not keep the budget left before the background"
        )
        await manager.setEnabled(false)
    }

    /// The wait budget counts active foreground time before and after a
    /// background trip, so the background neither resets nor discards time
    /// already spent waiting.
    func testTheForegroundWaitBudgetCountsActiveTimeAcrossABackgroundTrip() async {
        let backend = FakeTailnetNode()
        backend.publishesOnStart = false
        let manager = makeManager(backend: backend, startWait: 0.2)
        await manager.setEnabled(true)

        let wait = Task { await manager.waitForRunning() }
        await clock.waitForAnyPause()
        clock.advance(by: 0.1)
        await manager.enteredBackground(streamOpen: false)
        clock.advance(by: 5)
        await manager.enteredForeground()
        clock.advance(by: 0.15)

        let now = clock.now()
        let outcome = await firstOf(wait, orPauseOn: clock) { deadlines in
            deadlines.contains { $0 > now }
        }
        XCTAssertEqual(
            outcome,
            .ended(false),
            "the active time spent before the background was forgotten"
        )
        await manager.setEnabled(false)
    }

    /// A wait whose node reaches running before the budget ends says so.
    func testTheForegroundWaitEndsWhenTheNodeRuns() async {
        let backend = FakeTailnetNode()
        backend.publishesOnStart = false
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        let wait = Task { await manager.waitForRunning() }
        await clock.waitForAnyPause()
        backend.publish(.running(tailnet: nil))

        let running = await wait.value
        XCTAssertTrue(running)
    }

    /// A write's wait ends as soon as the app leaves the foreground, instead
    /// of being sent much later.
    func testAWaitThatDoesNotAllowTheBackgroundEndsOnBackground() async {
        let backend = FakeTailnetNode()
        backend.publishesOnStart = false
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        let wait = Task { await manager.waitForRunning(allowsBackground: false) }
        await clock.waitForAnyPause()
        await manager.enteredBackground(streamOpen: true)

        let running = await wait.value
        XCTAssertFalse(running)
    }

    /// Turning the switch off and on while the backend is still stopping must
    /// leave the enabled node running, not off until the next foreground.
    func testTurningOnDuringTheStopStartsAfterIt() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        backend.stopGate.hold()
        let off = Task { await manager.setEnabled(false) }
        await until { backend.stopCount == 1 }
        let on = Task { await manager.setEnabled(true) }
        await until { manager.isEnabled }
        backend.stopGate.open()
        await on.value
        await off.value

        XCTAssertEqual(backend.started.count, 2)
        XCTAssertEqual(manager.state, .running(tailnet: "example.ts.net"))
    }

    /// Edge: a backend that refuses to start names its failure in `message`,
    /// which the Settings row shows under the switch.
    func testAFailedStartIsNamedInTheMessage() async {
        let backend = FakeTailnetNode()
        backend.startError = TailnetNodeError.notRunning
        let manager = makeManager(backend: backend)

        await manager.setEnabled(true)

        XCTAssertEqual(manager.state, .stopped)
        XCTAssertEqual(manager.message, TailnetNodeError.notRunning.localizedDescription)
    }

    /// A start failure reported after `start` returned (the real node's `up()`
    /// failing later) ends the start and keeps its words.
    func testALaterStartFailureStopsTheNodeAndKeepsItsWords() async {
        let backend = FakeTailnetNode()
        backend.publishesOnStart = false
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        let wait = Task { await manager.waitForRunning() }
        await clock.waitForAnyPause()
        backend.onStartFailure?("control plane unreachable")
        backend.publish(.stopped)

        let running = await wait.value
        XCTAssertFalse(running)
        XCTAssertEqual(manager.message, "control plane unreachable")
        XCTAssertEqual(manager.state, .stopped)
    }

    /// A network path change drops the cached session but leaves the node
    /// running; a request after that builds a session on the new path.
    func testANetworkPathChangeDropsTheSessionAndDoesNotRestartTheNode() async throws {
        let backend = FakeTailnetNode()
        let fresh = URLSession(configuration: .ephemeral)
        backend.nextSessionAfterDrop = fresh
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        manager.networkPathChanged()

        XCTAssertEqual(backend.sessionDrops, 1)
        XCTAssertEqual(backend.started.count, 1)
        XCTAssertEqual(backend.stopCount, 0)
        XCTAssertTrue(manager.state.isRunning)
        let session = try await manager.nodeSession()
        XCTAssertTrue(session === fresh, "the next request used the old path's session")
    }

    /// A stream registered for session drops hears the path change, so it can
    /// reconnect at once.
    func testAPathChangeTellsTheSessionDropObservers() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)
        let drops = DropCount()
        manager.addSessionDropObserver { drops.add() }

        manager.networkPathChanged()

        XCTAssertEqual(drops.value, 1)
    }

    /// The manager hears a path change from the network monitor.
    func testAnObservedNetworkPathChangeDropsTheSession() async {
        let box = NetworkBox(NetworkPathSnapshot(isOnWifi: true, epoch: 1))
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend, network: box)
        await manager.setEnabled(true)

        box.set(NetworkPathSnapshot(isOnWifi: true, epoch: 2))
        await until { backend.sessionDrops == 1 }
        XCTAssertTrue(manager.state.isRunning)
        XCTAssertEqual(backend.started.count, 1)
    }

    /// A path change while the app is in the background does nothing, even
    /// when an open stream kept the node running.
    func testANetworkPathChangeInTheBackgroundDoesNothing() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)
        await manager.enteredBackground(streamOpen: true)
        XCTAssertTrue(manager.state.isRunning)

        manager.networkPathChanged()

        XCTAssertEqual(backend.sessionDrops, 0)
        XCTAssertEqual(backend.stopCount, 0)
        XCTAssertEqual(backend.started.count, 1)
        XCTAssertTrue(manager.state.isRunning)
    }

    /// A path change while the node waits for a login must not restart it or
    /// show a second login sheet.
    func testAPathChangeWhileLoginIsPendingDoesNotRestartOrOpenALogin() async {
        let login = URL(string: "https://login.tailscale.com/a/abcdef")!
        let backend = FakeTailnetNode()
        backend.nextState = .needsLogin(login)
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)
        XCTAssertEqual(opened, [login])

        manager.networkPathChanged()

        XCTAssertEqual(backend.started.count, 1)
        XCTAssertEqual(backend.stopCount, 0)
        XCTAssertEqual(backend.sessionDrops, 0)
        XCTAssertEqual(manager.state, .needsLogin(login))
        XCTAssertEqual(opened, [login])
    }

    /// Repeated path changes drop the session each time but start at most one
    /// recovery node, including changes that arrive while its stop is running.
    func testRepeatedPathChangesStartOnlyOneRecoveryNode() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        manager.networkPathChanged()
        manager.networkPathChanged()
        XCTAssertEqual(backend.sessionDrops, 2)
        XCTAssertEqual(backend.started.count, 1, "a path change started a node before a request failed")

        backend.stopGate.hold()
        let recovery = Task { await manager.recoverAfterNetworkChange() }
        await until { backend.stopCount == 1 }
        manager.networkPathChanged()
        manager.networkPathChanged()
        backend.stopGate.open()
        let recovered = await recovery.value

        XCTAssertTrue(recovered)
        XCTAssertEqual(backend.stopCount, 1)
        XCTAssertEqual(backend.started.count, 2, "repeated changes started a second recovery node")
        XCTAssertEqual(manager.state, .running(tailnet: "example.ts.net"))
        XCTAssertEqual(backend.logOutCount, 0, "recovery logged the node out")
        XCTAssertEqual(
            backend.started.last?.stateDirectory,
            backend.started.first?.stateDirectory,
            "recovery started a different node instead of keeping the login"
        )

        let again = await manager.recoverAfterNetworkChange()
        XCTAssertFalse(again, "a consumed path change restarted the node again")
        XCTAssertEqual(backend.started.count, 2)
    }

    /// A recovery that is still waiting for the real backend's status keeps
    /// the login guard, even when `start` has already returned.
    func testANetworkRecoveryKeepsTheLoginGuardUntilTheNodeReports() async {
        let login = URL(string: "https://login.tailscale.com/a/abcdef")!
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)
        XCTAssertEqual(opened, [])

        backend.publishesOnStart = false
        manager.networkPathChanged()
        let recovery = Task { await manager.recoverAfterNetworkChange() }
        // The restart's `start` has returned; the recovery waits for a status.
        await clock.waitForPause(
            endingAt: clock.now().addingTimeInterval(TailnetNodeManager.networkRecoveryWait)
        )
        backend.publish(.needsLogin(login))
        let recovered = await recovery.value

        XCTAssertFalse(recovered)
        XCTAssertEqual(backend.started.count, 2)
        XCTAssertEqual(opened, [], "recovery opened a login sheet after start returned")
        XCTAssertEqual(manager.state, .needsLogin(login))
    }

    /// A restart that does not reach running within the recovery wait gives
    /// up and keeps the path change for a later failed request.
    func testARecoveryThatDoesNotReachRunningInTimeStaysArmed() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        backend.publishesOnStart = false
        manager.networkPathChanged()
        let recovery = Task { await manager.recoverAfterNetworkChange() }
        await clock.waitForAnyPause()
        clock.advance(by: TailnetNodeManager.networkRecoveryWait)
        let recovered = await recovery.value
        XCTAssertFalse(recovered)
        XCTAssertEqual(backend.started.count, 2)

        backend.publish(.running(tailnet: nil))
        backend.publishesOnStart = true
        let again = await manager.recoverAfterNetworkChange()
        XCTAssertTrue(again, "the timed-out restart consumed the path change")
        XCTAssertEqual(backend.started.count, 3)
    }

    /// A path change while the restarted node is still coming up drops the
    /// old session and stays armed, so a later failure can restart again.
    func testAPathChangeWhileTheRestartedNodeComesUpDropsTheSessionAndRearms() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        manager.networkPathChanged()
        backend.publishesOnStart = false
        let recovery = Task { await manager.recoverAfterNetworkChange() }
        await clock.waitForAnyPause()
        XCTAssertEqual(backend.started.count, 2)
        XCTAssertEqual(manager.state, .stopped)

        manager.networkPathChanged()
        XCTAssertEqual(backend.sessionDrops, 2)
        backend.publish(.running(tailnet: "example.ts.net"))
        let recovered = await recovery.value
        XCTAssertTrue(recovered)
        XCTAssertEqual(manager.state, .running(tailnet: "example.ts.net"))
        XCTAssertEqual(backend.started.count, 2)

        backend.publishesOnStart = true
        let again = await manager.recoverAfterNetworkChange()
        XCTAssertTrue(again, "the path change while coming up was not armed")
        XCTAssertEqual(backend.started.count, 3)
    }

    /// A failed restart does not consume the path change: a later failure
    /// after the node is running again can still recover it.
    func testAFailedRecoveryLeavesThePathChangeArmed() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        manager.networkPathChanged()
        backend.startError = TailnetNodeError.notRunning
        let failed = await manager.recoverAfterNetworkChange()
        XCTAssertFalse(failed)
        XCTAssertEqual(backend.started.count, 2)
        XCTAssertEqual(manager.state, .stopped)

        backend.startError = nil
        await manager.enteredForeground()
        XCTAssertTrue(manager.state.isRunning)
        XCTAssertEqual(backend.started.count, 3)

        let recovered = await manager.recoverAfterNetworkChange()
        XCTAssertTrue(recovered, "a failed restart consumed the path change")
        XCTAssertEqual(backend.started.count, 4)
    }

    /// A response from the session built before the path change does not
    /// clear the pending recovery; a response from the current session does.
    func testAnOldSessionsSuccessDoesNotClearThePendingRecovery() async throws {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)
        let oldEpoch = try await manager.nodeSessionWithEpoch().epoch

        manager.networkPathChanged()
        await manager.nodeRequestSucceeded(epoch: oldEpoch)
        let recovered = await manager.recoverAfterNetworkChange()
        XCTAssertTrue(recovered)
        XCTAssertEqual(backend.started.count, 2)

        manager.networkPathChanged()
        let currentEpoch = try await manager.nodeSessionWithEpoch().epoch
        await manager.nodeRequestSucceeded(epoch: currentEpoch)
        let again = await manager.recoverAfterNetworkChange()
        XCTAssertFalse(again, "a current-session success did not clear the path change")
        XCTAssertEqual(backend.started.count, 2)
    }

    /// A failure from a session built before the path change is retried on
    /// the fresh session instead of restarting the node.
    func testAFailureOnAnOldSessionRetriesWithoutARestart() async throws {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)
        let oldEpoch = try await manager.nodeSessionWithEpoch().epoch

        manager.networkPathChanged()
        let retry = await manager.recoverAfterNetworkChange(failedEpoch: oldEpoch)

        XCTAssertTrue(retry)
        XCTAssertEqual(backend.started.count, 1)
        XCTAssertEqual(backend.stopCount, 0)
    }

    /// A path change left pending too long does not restart the node on an
    /// unrelated much later failure.
    func testAPendingRecoveryExpires() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        manager.networkPathChanged()
        clock.advance(by: TailnetNodeManager.networkRecoveryWindow + 1)
        let recovered = await manager.recoverAfterNetworkChange()

        XCTAssertFalse(recovered)
        XCTAssertEqual(backend.started.count, 1)
    }

    /// The monitor's first callback only learns the path; it must not arm a
    /// recovery while the node is starting.
    func testTheMonitorsInitialCallbackDoesNotArmARecoveryDuringStart() async {
        let box = NetworkBox(NetworkPathSnapshot(isOnWifi: false, epoch: 0, isKnown: false))
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend, network: box)

        backend.startGate.hold()
        let start = Task { await manager.setEnabled(true) }
        await until { backend.started.count == 1 }
        let known = NetworkPathSnapshot(isOnWifi: false, epoch: 1, isKnown: true)
        box.set(known)
        await until { manager.lastNetworkSnapshot == known }
        backend.startGate.open()
        await start.value

        XCTAssertEqual(backend.sessionDrops, 0)
        let recovered = await manager.recoverAfterNetworkChange()
        XCTAssertFalse(recovered)
        XCTAssertEqual(backend.started.count, 1)
    }

    /// A quick background then foreground while the recovery's start is still
    /// inside the backend leaves the enabled node running, not stopped.
    func testBackgroundThenForegroundDuringRecoveryStartLeavesTheNodeRunning() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        manager.networkPathChanged()
        backend.startGate.hold()
        let recovery = Task { await manager.recoverAfterNetworkChange() }
        await until { backend.started.count == 2 }

        await manager.enteredBackground(streamOpen: false)
        let foreground = Task { await manager.enteredForeground() }
        await until { manager.foregroundStartPending }
        backend.startGate.open()
        await foreground.value
        let recovered = await recovery.value

        XCTAssertTrue(manager.isEnabled)
        XCTAssertTrue(manager.state.isRunning, "the enabled node was left stopped")
        XCTAssertTrue(recovered)
    }

    /// A recovery keeps the node's stored login and does not open a login
    /// sheet, even if the backend briefly reports that it needs a login.
    func testANetworkRecoveryDoesNotOpenALoginSheet() async {
        let login = URL(string: "https://login.tailscale.com/a/abcdef")!
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)
        XCTAssertEqual(opened, [])

        backend.nextState = .needsLogin(login)
        manager.networkPathChanged()
        let recovered = await manager.recoverAfterNetworkChange()

        XCTAssertFalse(recovered)
        XCTAssertEqual(backend.started.count, 2)
        XCTAssertEqual(backend.logOutCount, 0)
        XCTAssertEqual(opened, [], "recovery opened a login sheet")
        XCTAssertEqual(manager.state, .needsLogin(login))
    }

    /// A path change during a background stop does not start a node; coming
    /// back to the foreground still brings the enabled node up.
    func testAPathChangeDuringABackgroundStopStartsNoNode() async {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)
        await manager.setEnabled(true)

        backend.stopGate.hold()
        let background = Task { await manager.enteredBackground(streamOpen: false) }
        await until { backend.stopCount == 1 }
        manager.networkPathChanged()
        backend.stopGate.open()
        await background.value

        XCTAssertEqual(backend.sessionDrops, 0)
        XCTAssertEqual(backend.started.count, 1)
        XCTAssertEqual(manager.state, .stopped)

        await manager.enteredForeground()
        XCTAssertEqual(backend.started.count, 2)
        XCTAssertEqual(manager.state, .running(tailnet: "example.ts.net"))
    }

    /// The node hands out its session only while it runs; off, it names the
    /// node as the reason.
    func testTheNodeSessionNeedsARunningNode() async throws {
        let backend = FakeTailnetNode()
        let manager = makeManager(backend: backend)

        do {
            _ = try await manager.nodeSession()
            XCTFail("a stopped node handed out a session")
        } catch {
            XCTAssertEqual(error as? TailnetNodeError, .nodeOff("operad-test"))
        }
        let stoppedIsRunning = await manager.isRunning
        XCTAssertFalse(stoppedIsRunning)

        await manager.setEnabled(true)
        let session = try await manager.nodeSession()
        XCTAssertTrue(session === backend.routedSession)
        let runningIsRunning = await manager.isRunning
        XCTAssertTrue(runningIsRunning)
    }

    func testHostnameIsASanitizedDNSLabel() {
        XCTAssertEqual(TailnetHostname.make(deviceName: "Hai's iPhone"), "operad-hai-s-iphone")
        XCTAssertEqual(TailnetHostname.make(deviceName: "  MacBook Pro  "), "operad-macbook-pro")
        XCTAssertEqual(TailnetHostname.make(deviceName: "李的 iPhone"), "operad-iphone")
        XCTAssertEqual(TailnetHostname.make(deviceName: "---"), "operad-iphone")
        XCTAssertEqual(TailnetHostname.make(deviceName: ""), "operad-iphone")
        XCTAssertTrue(TailnetHostname.make(deviceName: String(repeating: "a", count: 80)).utf8.count <= 63)
        XCTAssertFalse(TailnetHostname.make(deviceName: String(repeating: "a", count: 80)).hasSuffix("-"))
    }

    func testTheStateDirectoryIsExcludedFromBackup() throws {
        let directory = try TailnetStateDirectory.make(in: base)

        XCTAssertEqual(directory.lastPathComponent, "tailscale")
        XCTAssertEqual(directory.deletingLastPathComponent().standardizedFileURL, base.standardizedFileURL)
        let values = try directory.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true)
    }

    func testTheStateDirectoryIsProtectedBeforeTheNodeStarts() async {
        let backend = FakeTailnetNode()
        var protected: [(name: String, startedBefore: Int)] = []
        let manager = makeManager(backend: backend, protectState: { url in
            protected.append((url.lastPathComponent, backend.started.count))
        })

        await manager.setEnabled(true)

        XCTAssertEqual(backend.started.count, 1)
        XCTAssertEqual(protected.first?.name, "tailscale")
        XCTAssertEqual(protected.first?.startedBefore, 0)
        XCTAssertEqual(backend.started.first?.stateDirectory.lastPathComponent, "tailscale")
    }

    func testTheStateAndItsFilesAreProtectedUntilTheFirstUnlock() throws {
        let earlier = base.appendingPathComponent("tailscale", isDirectory: true)
        try FileManager.default.createDirectory(at: earlier, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: earlier.appendingPathComponent("tailscaled.state"))
        var protected: [String] = []

        let directory = try TailnetStateDirectory.make(in: base) { url in
            protected.append(url.lastPathComponent)
        }

        XCTAssertEqual(directory.lastPathComponent, "tailscale")
        XCTAssertEqual(protected, ["tailscale", "tailscaled.state"])
        XCTAssertEqual(TailnetStateDirectory.protection, .completeUntilFirstUserAuthentication)
    }

    /// A dropped session cancels only a chat's live stream; other requests
    /// finish on the session they started on.
    func testOnlyAChatStreamIsCancelledWithADroppedSession() {
        var stream = URLRequest(url: URL(string: "https://mac.example.ts.net/v1/chats/c1/events")!)
        stream.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        XCTAssertTrue(TailnetStreamRequest.isStream(stream))

        var accepted = URLRequest(url: URL(string: "https://mac.example.ts.net/v1/other")!)
        accepted.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        XCTAssertTrue(TailnetStreamRequest.isStream(accepted))

        let path = URLRequest(url: URL(string: "https://mac.example.ts.net/v1/chats/c1/events")!)
        XCTAssertTrue(TailnetStreamRequest.isStream(path))

        let list = URLRequest(url: URL(string: "https://mac.example.ts.net/v1/chats")!)
        XCTAssertFalse(TailnetStreamRequest.isStream(list))
        XCTAssertFalse(TailnetStreamRequest.isStream(nil))
    }
}

/// How many times a session drop was heard, from any thread.
final class DropCount: @unchecked Sendable {
    private let lock = NSLock()
    private var stored = 0

    var value: Int {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }

    func add() {
        lock.lock()
        stored += 1
        lock.unlock()
    }
}
