import Foundation
import Observation
@testable import Operad

/// A node that records what the manager asked and publishes the state the test
/// says, so the Settings row's behavior is checked without Tailscale. A test
/// holds `start` or `stop` inside the backend with a gate instead of a delay,
/// and waits for what it records with `until`.
@MainActor
@Observable
final class FakeTailnetNode: TailnetNodeBackend {
    @ObservationIgnored var onStateChange: ((TailnetNodeState) -> Void)?
    @ObservationIgnored var onStartFailure: ((String) -> Void)?

    private(set) var started: [TailnetNodeConfiguration] = []
    private(set) var stopCount = 0
    private(set) var logOutCount = 0
    private(set) var sessionDrops = 0

    /// What `start` publishes. The manager's measurement and the row's words
    /// are read from it.
    var nextState: TailnetNodeState = .running(tailnet: "example.ts.net")
    /// Whether `start` publishes `nextState` before it returns. Off, `start`
    /// returns while the node is still starting, like the real backend, and
    /// the test publishes the state with `publish`.
    var publishesOnStart = true
    /// The failure `start` throws, for the row's start-error line.
    var startError: Error?
    /// The session `session()` hands out.
    var routedSession = URLSession(configuration: .ephemeral)
    /// The session the next `dropSession` swaps in.
    var nextSessionAfterDrop: URLSession?

    /// Holds `start` inside the backend until `releaseStart`.
    let startGate = Gate()
    /// Holds `stop` before it publishes stopped until `releaseStop`.
    let stopGate = Gate()

    func start(configuration: TailnetNodeConfiguration) async throws {
        started.append(configuration)
        await startGate.pass()
        if let startError { throw startError }
        if publishesOnStart { onStateChange?(nextState) }
    }

    func stop() async {
        stopCount += 1
        await stopGate.pass()
        onStateChange?(.stopped)
    }

    func logOut() async {
        logOutCount += 1
        onStateChange?(.stopped)
    }

    func session() async throws -> URLSession {
        routedSession
    }

    func dropSession() {
        sessionDrops += 1
        if let nextSessionAfterDrop {
            routedSession = nextSessionAfterDrop
            self.nextSessionAfterDrop = nil
        }
    }

    /// The node reports a state, the way the real backend's status poll does.
    func publish(_ state: TailnetNodeState) {
        onStateChange?(state)
    }
}

/// A door a fake's call waits at while it is held. Opening it lets every
/// waiting call and every later one through.
@MainActor
final class Gate {
    private var isHeld = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func hold() {
        isHeld = true
    }

    func open() {
        isHeld = false
        let waiting = waiting
        self.waiting = []
        for continuation in waiting { continuation.resume() }
    }

    func pass() async {
        guard isHeld else { return }
        await withCheckedContinuation { waiting.append($0) }
    }
}

/// Waits until `condition` holds, waking on each change of an observable
/// property it reads (the manager's or the fake node's), never on a timer.
@MainActor
func until(_ condition: @escaping @MainActor () -> Bool) async {
    while !condition() {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            withObservationTracking({ _ = condition() }, onChange: {
                Task { @MainActor in continuation.resume() }
            })
        }
    }
}

/// The manager's clock: `now` is what the test set, and a `pause` ends only
/// when the test moves the time past it (or its task is cancelled).
final class TestClock: @unchecked Sendable {
    private struct Sleeper {
        let deadline: Date
        let continuation: CheckedContinuation<Void, Never>
    }

    private struct Watcher {
        let condition: ([Date]) -> Bool
        let continuation: CheckedContinuation<[Date], Never>
    }

    private let lock = NSLock()
    private var current: Date
    private var sleepers: [UUID: Sleeper] = [:]
    private var watchers: [UUID: Watcher] = [:]

    init(_ start: Date = Date(timeIntervalSince1970: 1_000)) {
        current = start
    }

    func now() -> Date {
        lock.lock()
        defer { lock.unlock() }
        return current
    }

    func pause(_ seconds: TimeInterval) async {
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                lock.lock()
                let deadline = current.addingTimeInterval(seconds)
                if Task.isCancelled || deadline <= current {
                    lock.unlock()
                    continuation.resume()
                    return
                }
                sleepers[id] = Sleeper(deadline: deadline, continuation: continuation)
                let ready = takeReadyWatchersLocked()
                lock.unlock()
                resume(ready)
            }
        } onCancel: {
            lock.lock()
            let sleeper = sleepers.removeValue(forKey: id)
            lock.unlock()
            sleeper?.continuation.resume()
        }
    }

    /// Moves the time on and ends every pause whose time has come.
    func advance(by seconds: TimeInterval) {
        lock.lock()
        current = current.addingTimeInterval(seconds)
        let due = sleepers.filter { $0.value.deadline <= current }
        for id in due.keys { sleepers.removeValue(forKey: id) }
        let ready = takeReadyWatchersLocked()
        lock.unlock()
        for sleeper in due.values { sleeper.continuation.resume() }
        resume(ready)
    }

    /// Waits until a pause is running that ends at `deadline`.
    func waitForPause(endingAt deadline: Date) async {
        await waitForPauses { deadlines in
            deadlines.contains { abs($0.timeIntervalSince(deadline)) < 0.000_001 }
        }
    }

    /// Waits until any pause is running.
    func waitForAnyPause() async {
        await waitForPauses { !$0.isEmpty }
    }

    /// Waits until the running pauses' ends satisfy `condition`, or the task
    /// is cancelled, and returns those ends.
    @discardableResult
    func waitForPauses(_ condition: @escaping ([Date]) -> Bool) async -> [Date] {
        let id = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<[Date], Never>) in
                lock.lock()
                let deadlines = sleepers.values.map(\.deadline)
                if Task.isCancelled || condition(deadlines) {
                    lock.unlock()
                    continuation.resume(returning: deadlines)
                    return
                }
                watchers[id] = Watcher(condition: condition, continuation: continuation)
                lock.unlock()
            }
        } onCancel: {
            lock.lock()
            let watcher = watchers.removeValue(forKey: id)
            lock.unlock()
            watcher?.continuation.resume(returning: [])
        }
    }

    private func takeReadyWatchersLocked() -> (watchers: [Watcher], deadlines: [Date]) {
        let deadlines = sleepers.values.map(\.deadline)
        let ready = watchers.filter { $0.value.condition(deadlines) }
        for id in ready.keys { watchers.removeValue(forKey: id) }
        return (Array(ready.values), deadlines)
    }

    private func resume(_ ready: (watchers: [Watcher], deadlines: [Date])) {
        for watcher in ready.watchers {
            watcher.continuation.resume(returning: ready.deadlines)
        }
    }
}

/// How a manager's wait went on: it ended with its answer, or it started
/// another pause that `pauseCondition` describes.
enum WaitOutcome: Equatable {
    case ended(Bool)
    /// The ends of the pauses running then.
    case paused([Date])
}

/// Whichever comes first: `wait` ending, or the clock running a pause that
/// satisfies `pauseCondition`. A wait that is still pausing is cancelled, so a
/// broken budget fails the test instead of hanging it.
func firstOf(
    _ wait: Task<Bool, Never>,
    orPauseOn clock: TestClock,
    where pauseCondition: @escaping ([Date]) -> Bool
) async -> WaitOutcome {
    await withTaskGroup(of: WaitOutcome.self) { group in
        group.addTask { .ended(await wait.value) }
        group.addTask {
            .paused(await clock.waitForPauses(pauseCondition))
        }
        let first = await group.next() ?? .paused([])
        wait.cancel()
        group.cancelAll()
        return first
    }
}

/// A network the test changes by hand.
final class NetworkBox: NetworkPathObserving, @unchecked Sendable {
    private let lock = NSLock()
    private var stored: NetworkPathSnapshot
    private var observers: [@Sendable (NetworkPathSnapshot) -> Void] = []

    init(_ snapshot: NetworkPathSnapshot) {
        self.stored = snapshot
    }

    var current: NetworkPathSnapshot {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }

    func addNetworkObserver(_ observer: @escaping @Sendable (NetworkPathSnapshot) -> Void) {
        lock.lock()
        observers.append(observer)
        lock.unlock()
    }

    func set(_ snapshot: NetworkPathSnapshot) {
        lock.lock()
        stored = snapshot
        let observers = observers
        lock.unlock()
        for observer in observers { observer(snapshot) }
    }
}
