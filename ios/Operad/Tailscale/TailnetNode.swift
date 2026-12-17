import Foundation
import Observation
import UIKit

/// The state the Settings row shows. Tailscale has more backend states
/// (`Starting`, `NeedsMachineAuth`); the app shows the three a person acts on.
enum TailnetNodeState: Equatable, Sendable {
    /// The node is not running: off, stopped in the background, or not yet up.
    case stopped
    /// The node waits for a Tailscale login. The URL is the one Tailscale's
    /// control plane gave it; it is absent until the backend publishes it.
    case needsLogin(URL?)
    /// The node is up. `tailnet` is the tailnet's name, when the status has it.
    case running(tailnet: String?)

    var isRunning: Bool {
        if case .running = self { return true }
        return false
    }

    var loginURL: URL? {
        if case let .needsLogin(url) = self { return url }
        return nil
    }
}

/// What a backend needs to bring one node up.
struct TailnetNodeConfiguration: Equatable, Sendable {
    /// `operad-<device name>`, sanitized to a DNS label.
    let hostname: String
    /// The node's state directory, under Application Support.
    let stateDirectory: URL
    /// The control server. The real backend uses Tailscale's control plane.
    let controlURL: String
}

/// One tailnet node behind the Settings row. The real backend is
/// `TailscaleKitNode`; the tests use a fake, so the row's states, login URL,
/// off/on, log-out and background stop are checked without a network.
@MainActor
protocol TailnetNodeBackend: AnyObject {
    /// Tells the manager what the node is doing. The backend calls it on the
    /// main actor, and only while it is the current backend.
    var onStateChange: ((TailnetNodeState) -> Void)? { get set }

    /// Tells the manager a start failed after `start` returned, like the real
    /// node's `up()` task failing later. The backend calls it on the main
    /// actor, only while it is the current backend, before publishing stopped.
    var onStartFailure: ((String) -> Void)? { get set }

    /// Brings the node up. It returns once the node is starting, not once it is
    /// running; the state callback reports the running state.
    func start(configuration: TailnetNodeConfiguration) async throws

    /// Stops the node and keeps its state, so the next start is the same node.
    func stop() async

    /// Stops the node, logs it out and forgets its state.
    func logOut() async

    /// A session whose connections the running node carries. The backend keeps
    /// it until the node stops or the network path changes, and dropping it
    /// cancels what it carries, so the next request builds a new one.
    func session() async throws -> URLSession

    /// Drops the cached session without stopping the node, so the next
    /// request builds one on the phone's current network.
    func dropSession()
}

extension TailnetNodeBackend {
    func dropSession() {}
}

/// The node's hostname: the app's prefix and the device's name, lowercased and
/// reduced to a DNS label (letters, digits and single hyphens, at most 63
/// bytes). A name with nothing usable left falls back to `iphone`.
enum TailnetHostname {
    static let prefix = "operad-"
    static let fallback = "iphone"
    static let maximumLength = 63

    static func make(deviceName: String) -> String {
        var body = ""
        var lastWasHyphen = false
        for scalar in deviceName.lowercased().unicodeScalars {
            let isLetter = scalar.value >= 97 && scalar.value <= 122
            let isDigit = scalar.value >= 48 && scalar.value <= 57
            if isLetter || isDigit {
                body.unicodeScalars.append(scalar)
                lastWasHyphen = false
            } else if !body.isEmpty && !lastWasHyphen {
                body.append("-")
                lastWasHyphen = true
            }
        }
        while body.hasSuffix("-") { body.removeLast() }
        if body.isEmpty { body = fallback }
        let room = maximumLength - prefix.utf8.count
        if body.utf8.count > room {
            body = String(body.prefix(room))
            while body.hasSuffix("-") { body.removeLast() }
        }
        return prefix + body
    }
}

/// The node's state directory under the app's Application Support directory,
/// excluded from backup: the state is a credential and a cache, not a document
/// the person would want restored onto another phone.
enum TailnetStateDirectory {
    static let name = "tailscale"

    static func base(fileManager: FileManager = .default) -> URL {
        if let url = try? fileManager.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        ) {
            return url
        }
        return URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
    }

    /// The file protection of the node's state: readable once the phone was
    /// unlocked after a restart, so the node can start in the background then,
    /// and never before. New files take the directory's class.
    static let protection = FileProtectionType.completeUntilFirstUserAuthentication

    /// Gives one file or directory the state's protection.
    static func protect(_ url: URL) throws {
        try FileManager.default.setAttributes([.protectionKey: protection], ofItemAtPath: url.path)
    }

    /// Creates the directory, marks it excluded from backup, and gives it and
    /// every file already in it the protection above. `protect` is the seam a
    /// test records: the simulator has no data protection to read back.
    @discardableResult
    static func make(
        in base: URL,
        fileManager: FileManager = .default,
        protect: (URL) throws -> Void = TailnetStateDirectory.protect
    ) throws -> URL {
        let directory = base.appendingPathComponent(name, isDirectory: true)
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        try protect(directory)
        if let files = fileManager.enumerator(at: directory, includingPropertiesForKeys: nil) {
            for case let file as URL in files {
                try protect(file)
            }
        }
        var url = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        return directory
    }
}

/// The Settings row's behavior: off unless the person turned it on, started in
/// the foreground, stopped in the background unless a chat stream was open, and
/// off with its state removed after a log-out.
///
/// A request that waits for the node does not poll: it wakes when the
/// manager's state changes or when the injected `pause` ends, so a test drives
/// the waits with its own clock.
@MainActor
@Observable
final class TailnetNodeManager {
    nonisolated static let enabledKey = "tailnet.enabled"
    nonisolated static let defaultControlURL = "https://controlplane.tailscale.com"
    /// A login opened this recently keeps the node waiting through a
    /// background trip, so switching apps for a 2FA code does not abandon it.
    nonisolated static let loginGrace: TimeInterval = 10 * 60
    /// How long a failed request waits for a restarted node to report running
    /// before it gives up and reports the failure.
    nonisolated static let networkRecoveryWait: TimeInterval = 10
    /// How long a foreground request waits for an enabled node that is starting
    /// or recovering to report running before it reports the node as off.
    nonisolated static let foregroundWait: TimeInterval = 10
    /// How long a path change may turn a later failed request into a restart.
    /// A request that fails long after the path change is unrelated to it.
    nonisolated static let networkRecoveryWindow: TimeInterval = 60

    let hostname: String
    let stateBase: URL

    private let defaults: UserDefaults
    private let backend: any TailnetNodeBackend
    private let fileManager: FileManager
    private let now: () -> Date
    /// Waits the given seconds of `now`'s time, or until the waiting task is
    /// cancelled. A wait for the node pairs it with a state change.
    private let pause: @MainActor (TimeInterval) async -> Void
    private let presentLogin: @MainActor (URL) -> Void
    private let dismissLogin: @MainActor () -> Void
    private let controlURL: String
    /// How long a foreground request waits for a starting node. Tests set a
    /// shorter wait to check the timeout.
    private let startWait: TimeInterval
    /// Gives the state directory and its files their protection; a test
    /// records it, since the simulator has no data protection to read back.
    private let protectState: (URL) throws -> Void
    /// Long-lived streams to wake when a path change drops the cached session.
    nonisolated private let sessionDropObservers = SessionDropObservers()

    /// Whether the person turned the node on. Stored, so a relaunch and a
    /// return from the background know to bring the same node up again.
    private(set) var isEnabled: Bool
    private(set) var state: TailnetNodeState = .stopped
    /// Measured from the start to the first `running`, shown in the log and
    /// kept for the answer to "how long does it take?".
    private(set) var lastStartSeconds: TimeInterval?
    /// The backend's last start failure, if any. The row keeps showing stopped;
    /// the caption is where a view may name it.
    private(set) var message: String?

    private var startedAt: Date?
    private(set) var isStarting = false
    /// Whether the node should be up. A background stop or the off switch
    /// clears it, so a status that arrives from a start that has since been
    /// cancelled does not bring the row back to running.
    private var wantsRunning = false
    private(set) var isActive = true
    /// The active time before the current foreground stretch, and when the
    /// current stretch started. A request's wait budget counts only active
    /// time, so time spent in the background (including a suspension) pauses
    /// it without relying on the waiter polling while inactive.
    private var activeElapsed: TimeInterval = 0
    private var activeStartedAt: Date?
    /// Increments every time the app leaves the foreground. A write waiting
    /// for the node does not survive a background trip and get sent much later.
    private var backgroundGeneration = 0
    /// Whether a foreground return is about to bring an enabled stopped node
    /// up, including while it waits for an in-flight background stop. A waiter
    /// must not give up in the gap between that stop finishing and `start()`
    /// setting `wantsRunning`.
    private(set) var foregroundStartPending = false
    /// Whether an open stream kept the node up across the last background trip.
    /// On return its cached session is stale after suspension, so it is dropped
    /// and a network recovery armed before the live connection asks again.
    private var keptRunningInBackground = false
    private var openedLoginURL: URL?
    private var loginOpenedAt: Date?
    /// Whether a login sheet the app opened is still up. The dismissal is
    /// idempotent, so a stop that both a status and the manager report closes
    /// the sheet once instead of cancelling the session twice.
    private var isLoginPresented = false
    /// The stop currently running. A foreground start waits for it, so a
    /// background stop cannot overtake the start and leave the row stopped.
    private var stopTask: Task<Void, Never>?
    /// The start currently running. A second start waits for it and then
    /// starts again if the node is still stopped, so a quick background stop
    /// followed by a foreground start cannot leave an enabled node stopped.
    private var startTask: Task<Bool, Never>?
    /// When a network path change left the node unverified. The next failed
    /// request through the node restarts it once; a successful request on the
    /// current session or the window expiring clears it.
    private var pendingNetworkRecoveryAt: Date?
    /// The last network snapshot the monitor reported. The monitor's first
    /// callback only learns whether the path is known; it is not a path change.
    private(set) var lastNetworkSnapshot: NetworkPathSnapshot?
    /// Changes whenever the cached session is dropped or the node restarts, so
    /// a failure from a request that used an older session is retried on the
    /// fresh session before the node is restarted.
    private var sessionEpoch = 0
    /// The restart running for a path change. A repeated path change or a
    /// second failing request waits on it instead of starting another node.
    private var recoveryTask: Task<Bool, Never>?
    /// Whether the restart in flight is a network recovery, so a transient
    /// login state does not put a login sheet over the person.
    private var isRecovering = false

    init(
        defaults: UserDefaults = .standard,
        hostname: String? = nil,
        stateBase: URL = TailnetStateDirectory.base(),
        backend: (any TailnetNodeBackend)? = nil,
        fileManager: FileManager = .default,
        now: @escaping () -> Date = Date.init,
        pause: @MainActor @escaping (TimeInterval) async -> Void = { seconds in
            try? await _Concurrency.Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
        },
        presentLogin: @MainActor @escaping (URL) -> Void = { url in
            TailnetLoginPresenter.shared.present(url)
        },
        dismissLogin: @MainActor @escaping () -> Void = {
            TailnetLoginPresenter.shared.dismiss()
        },
        controlURL: String = TailnetNodeManager.defaultControlURL,
        network: (any NetworkPathObserving)? = nil,
        startWait: TimeInterval = TailnetNodeManager.foregroundWait,
        protectState: @escaping (URL) throws -> Void = TailnetStateDirectory.protect
    ) {
        self.defaults = defaults
        // The device name is read here, on the main actor, not in a default
        // argument, which Swift 5 evaluates outside it.
        self.hostname = hostname ?? TailnetHostname.make(deviceName: UIDevice.current.name)
        self.stateBase = stateBase
        self.backend = backend ?? TailnetNodeManager.makeBackend()
        self.fileManager = fileManager
        self.now = now
        self.pause = pause
        self.presentLogin = presentLogin
        self.dismissLogin = dismissLogin
        self.controlURL = controlURL
        self.startWait = startWait
        self.protectState = protectState
        self.isEnabled = defaults.bool(forKey: Self.enabledKey)
        self.lastNetworkSnapshot = network?.current
        self.backend.onStateChange = { [weak self] state in
            self?.apply(state)
        }
        self.backend.onStartFailure = { [weak self] description in
            self?.startFailed(description)
        }
        network?.addNetworkObserver { [weak self] snapshot in
            Swift.Task { @MainActor in self?.networkSnapshotReceived(snapshot) }
        }
    }

    var stateDirectory: URL {
        stateBase.appendingPathComponent(TailnetStateDirectory.name, isDirectory: true)
    }

    var loginURL: URL? { state.loginURL }

    /// The three words the row shows under its title.
    var stateText: String {
        switch state {
        case .stopped:
            return TailnetWords.stopped
        case .needsLogin:
            return TailnetWords.needsLogin
        case .running:
            return TailnetWords.running
        }
    }

    /// The tailnet's name while the node is running, else `nil`.
    var tailnetName: String? {
        if case let .running(tailnet) = state { return tailnet }
        return nil
    }

    // MARK: - The person's choices

    /// The row's switch. Off stops the node and keeps its state; logging out is
    /// the separate action that forgets it.
    func setEnabled(_ enabled: Bool) async {
        isEnabled = enabled
        defaults.set(enabled, forKey: Self.enabledKey)
        if enabled {
            await start()
        } else {
            await stop()
        }
    }

    /// The app came to the foreground. An enabled node starts again unless it
    /// kept running because a stream was open when the app left; a node that
    /// stayed up has its stale suspended session dropped and recovery armed.
    func enteredForeground() async {
        setActive(true)
        if isEnabled, stopTask != nil || state == .stopped {
            foregroundStartPending = true
        }
        if keptRunningInBackground, state.isRunning {
            dropSessionAndArmRecovery()
        }
        keptRunningInBackground = false
        // A background stop may still be waiting on its backend. Let it finish
        // first, then start if the person still has the node enabled. The app
        // may have gone back to the background while we waited: starting then
        // would leave an enabled node up with no foreground to stop it.
        if let stopTask { await stopTask.value }
        guard isActive else {
            foregroundStartPending = false
            return
        }
        if isEnabled, case .stopped = state {
            await start()
            foregroundStartPending = false
        } else {
            foregroundStartPending = false
            openLoginIfNeeded()
        }
    }

    /// The app went to the background. The node stays up only when a chat
    /// stream was open in the foreground; otherwise it stops and the enabled
    /// choice stays stored for the next foreground.
    func enteredBackground(streamOpen: Bool) async {
        setActive(false)
        foregroundStartPending = false
        guard !streamOpen else {
            keptRunningInBackground = state.isRunning
            return
        }
        keptRunningInBackground = false
        // A login opened a moment ago may still be in the in-app sheet, or the
        // person may have switched apps for a 2FA code. Keep the same node
        // waiting for a little while; after that the normal rule applies.
        if state.loginURL != nil, let loginOpenedAt,
           now().timeIntervalSince(loginOpenedAt) < Self.loginGrace {
            return
        }
        await stop()
    }

    /// The pairing is gone (Unpair or a 401). The Settings switch is not reachable
    /// until a new pairing, so the running node must not outlive the screen
    /// that can turn it off. The stored on/off choice stays: pairing again brings
    /// back the node the person had on.
    func stopForUnpair() async {
        await stop()
    }

    /// Forgets the node: stops it, logs it out and deletes its state directory,
    /// so the next start is a new node. The switch returns to off.
    func logOut() async {
        let wasWaiting = state.loginURL != nil
        isEnabled = false
        wantsRunning = false
        clearNetworkRecovery()
        defaults.set(false, forKey: Self.enabledKey)
        await backend.logOut()
        state = .stopped
        if wasWaiting { dismissLoginIfPresented() }
        startedAt = nil
        lastStartSeconds = nil
        openedLoginURL = nil
        loginOpenedAt = nil
        try? fileManager.removeItem(at: stateDirectory)
    }

    /// Opens the Tailscale login page again after the person dismissed it.
    func openLoginPage() {
        guard let url = loginURL else { return }
        openedLoginURL = url
        loginOpenedAt = now()
        isLoginPresented = true
        presentLogin(url)
    }

    // MARK: - Network changes

    /// The monitor's first callback only learns whether the phone's path is
    /// known, so it is not a path change and must not arm a recovery during a
    /// start. A later callback is a real change.
    private func networkSnapshotReceived(_ snapshot: NetworkPathSnapshot) {
        let previous = lastNetworkSnapshot
        lastNetworkSnapshot = snapshot
        guard let previous else { return }
        if !previous.isKnown, snapshot.isKnown { return }
        guard snapshot != previous else { return }
        networkPathChanged()
    }

    /// The phone's network path changed. With the node up and the app active,
    /// drop the session it cached on the old path; the next request builds one
    /// on the new path. The node is only restarted if a request still fails.
    /// A path change during a background stop, in the background or while a
    /// login waits does nothing. A change while the node is starting or a
    /// recovery is running still drops the session and arms the next one.
    func networkPathChanged() {
        guard isActive, isEnabled else { return }
        guard state.loginURL == nil else { return }
        guard stopTask == nil || recoveryTask != nil else { return }
        guard state.isRunning || isStarting || recoveryTask != nil else { return }
        dropSessionAndArmRecovery()
    }

    /// Drops the session built before a path change or a suspension and arms
    /// the next failure to restart the same node.
    private func dropSessionAndArmRecovery() {
        sessionEpoch += 1
        backend.dropSession()
        armNetworkRecovery()
        sessionDropObservers.notify()
    }

    /// Tracks foreground time for wait budgets, pausing while the app is in
    /// the background. The transition itself is recorded here, so a waiter
    /// suspended across the background sees the right budget when it resumes
    /// even if it never polled while inactive.
    private func setActive(_ active: Bool) {
        guard active != isActive else { return }
        let at = now()
        if active {
            isActive = true
            activeStartedAt = at
        } else {
            if let started = activeStartedAt {
                activeElapsed += max(0, at.timeIntervalSince(started))
            }
            activeStartedAt = nil
            isActive = false
            backgroundGeneration += 1
        }
    }

    private var activeTime: TimeInterval {
        if isActive, let started = activeStartedAt {
            return activeElapsed + max(0, now().timeIntervalSince(started))
        }
        return activeElapsed
    }

    private var hasPendingNetworkRecovery: Bool {
        guard let at = pendingNetworkRecoveryAt else { return false }
        if now().timeIntervalSince(at) < Self.networkRecoveryWindow { return true }
        pendingNetworkRecoveryAt = nil
        return false
    }

    private func armNetworkRecovery() {
        pendingNetworkRecoveryAt = now()
    }

    private func clearNetworkRecovery() {
        pendingNetworkRecoveryAt = nil
    }

    func recoverAfterNetworkChange() async -> Bool {
        await recoverAfterNetworkChange(failedEpoch: nil)
    }

    /// A request through the node failed. A failure from a session built
    /// before the path change is retried on the fresh session first. Only a
    /// failure on the current session restarts the same node once (its state
    /// and login are kept, and no login sheet is shown), returning true once
    /// the node reports running again. A concurrent failure waits for the same
    /// restart rather than starting another node.
    func recoverAfterNetworkChange(failedEpoch: Int?) async -> Bool {
        if let recoveryTask {
            _ = await recoveryTask.value
            return state.isRunning
        }
        if let failedEpoch, failedEpoch < sessionEpoch, state.isRunning {
            return true
        }
        guard isActive, isEnabled, hasPendingNetworkRecovery else { return false }
        if state.loginURL != nil {
            clearNetworkRecovery()
            return false
        }
        guard stopTask == nil, !isStarting, state.isRunning else { return false }
        clearNetworkRecovery()
        let task: Task<Bool, Never> = Task { [weak self] in
            guard let self else { return false }
            return await self.performNetworkRecovery()
        }
        recoveryTask = task
        _ = await task.value
        recoveryTask = nil
        return state.isRunning
    }

    /// Whether a tailnet request should wait for the node. Only an enabled,
    /// node on its way up (starting, recovering, or finishing a background
    /// stop before a foreground start) waits. A disabled node, a login or a
    /// start failure ends the wait so the existing note or error shows. While
    /// the app is in the background the wait stays pending for the next
    /// foreground start instead of failing the lists as unreachable.
    private var isWaitingForNode: Bool {
        guard isEnabled else { return false }
        if stopTask != nil { return true }
        if state.isRunning { return false }
        if case .needsLogin = state { return false }
        if message != nil, !isStarting, startTask == nil, recoveryTask == nil,
           !foregroundStartPending {
            return false
        }
        if !isActive { return true }
        return foregroundStartPending || wantsRunning || isStarting
            || startTask != nil || recoveryTask != nil || isRecovering
    }

    /// Waits for an enabled node that the foreground is bringing up to reach
    /// running, bounded by `startWait`. Returns false early when the node is
    /// switched off, needs a login or fails to start, and when the caller is
    /// cancelled. Time spent in the background does not spend the timeout.
    func waitForRunning() async -> Bool {
        await waitForRunning(allowsBackground: true)
    }

    /// The same wait for a caller that may or may not stay pending through a
    /// background trip. A write passes `false`: if the app leaves the
    /// foreground while the write waits, it fails instead of being sent much
    /// later.
    func waitForRunning(allowsBackground: Bool) async -> Bool {
        if isActive, activeStartedAt == nil { activeStartedAt = now() }
        let deadline = activeTime + startWait
        let generation = backgroundGeneration
        while true {
            if _Concurrency.Task.isCancelled { return false }
            if !allowsBackground, !isActive || backgroundGeneration != generation {
                return false
            }
            if !isWaitingForNode { return state.isRunning }
            let remaining = deadline - activeTime
            if remaining <= 0 { return state.isRunning }
            // In the background the budget does not run, so only a change
            // (the foreground return among them) wakes the wait.
            await nextChange(within: isActive ? remaining : nil) { [self] in
                _ = isWaitingForNode
                _ = isActive
                _ = backgroundGeneration
            }
        }
    }

    /// A start that was still coming up failed after `start` returned. Keep
    /// the backend's words in the Settings message and end every wait at once.
    private func startFailed(_ description: String) {
        guard wantsRunning else { return }
        message = description
        clearNetworkRecovery()
        if state.loginURL != nil { dismissLoginIfPresented() }
        state = .stopped
        startedAt = nil
    }

    /// A request through the node got an answer: the node works on the new
    /// path, so a pending path change needs no restart. An answer from a
    /// session built before the path change says nothing about the new path.
    nonisolated func nodeRequestSucceeded(epoch: Int?) async {
        await MainActor.run {
            if let epoch, epoch < sessionEpoch { return }
            guard recoveryTask == nil else { return }
            clearNetworkRecovery()
        }
    }

    nonisolated func addSessionDropObserver(_ observer: @escaping @Sendable () -> Void) {
        sessionDropObservers.add(observer)
    }

    private func performNetworkRecovery() async -> Bool {
        guard isEnabled, isActive, state.isRunning else { return false }
        isRecovering = true
        defer { isRecovering = false }
        // The row shows the existing starting state while the old node goes
        // away and the same node (with its stored login) comes back.
        state = .stopped
        await stop()
        guard isEnabled, isActive else { return false }
        // A path change while the old node was stopping is handled by the
        // start below, so consume it before starting. A change during the
        // start or while the new node comes up arms it again for later.
        clearNetworkRecovery()
        let started = await start()
        guard isEnabled, isActive else { return false }
        guard started else {
            armNetworkRecovery()
            return false
        }
        // The real backend's `start` returns once the node is starting; wait
        // for its status poll to report running so the caller retries then.
        let deadline = now().addingTimeInterval(Self.networkRecoveryWait)
        while !state.isRunning {
            if state.loginURL != nil || message != nil || !isEnabled || !isActive
                || _Concurrency.Task.isCancelled {
                if message != nil, isEnabled, isActive { armNetworkRecovery() }
                return false
            }
            let remaining = deadline.timeIntervalSince(now())
            if remaining <= 0 {
                // The restart did not reach running in time; keep the path
                // change so a later failed request can try again.
                armNetworkRecovery()
                return false
            }
            await nextChange(within: remaining) { [self] in
                _ = state
                _ = message
                _ = isEnabled
                _ = isActive
            }
        }
        return true
    }

    /// Suspends until a property `read` touches changes, `seconds` of the
    /// injected pause end (`nil`: no time limit), or the task is cancelled.
    /// The caller checks its conditions again after each wake.
    private func nextChange(within seconds: TimeInterval?, _ read: @escaping () -> Void) async {
        let wake = TailnetWake()
        let pause = self.pause
        await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                guard !wake.fired else {
                    continuation.resume()
                    return
                }
                wake.continuation = continuation
                withObservationTracking(read, onChange: {
                    _Concurrency.Task { @MainActor in wake.fire() }
                })
                if let seconds {
                    wake.timer = _Concurrency.Task { @MainActor in
                        await pause(seconds)
                        wake.fire()
                    }
                }
            }
        } onCancel: {
            _Concurrency.Task { @MainActor in wake.fire() }
        }
    }

    // MARK: - The node

    @discardableResult
    private func start() async -> Bool {
        if let stopTask { await stopTask.value }
        guard isEnabled else { return false }
        wantsRunning = true
        while true {
            if let stopTask { await stopTask.value }
            guard isEnabled, wantsRunning else { return false }
            if let startTask {
                // A start is already inside the backend. Wait for it, then
                // decide again: a stop and a new foreground request may have
                // happened while it was in flight.
                _ = await startTask.value
                continue
            }
            guard case .stopped = state else { return state.isRunning }
            let task: Task<Bool, Never> = Task { @MainActor [weak self] in
                guard let self else { return false }
                let result = await self.performStart()
                self.startTask = nil
                return result
            }
            startTask = task
            return await task.value
        }
    }

    private func performStart() async -> Bool {
        guard isEnabled, wantsRunning, case .stopped = state else { return false }
        isStarting = true
        startedAt = now()
        lastStartSeconds = nil
        message = nil
        defer { isStarting = false }

        do {
            let directory = try TailnetStateDirectory.make(in: stateBase, fileManager: fileManager, protect: protectState)
            let configuration = TailnetNodeConfiguration(
                hostname: hostname,
                stateDirectory: directory,
                controlURL: controlURL
            )
            try await backend.start(configuration: configuration)
            if !wantsRunning {
                // A background stop or the off switch arrived while the
                // backend was starting: do not leave the node up behind it.
                await backend.stop()
                state = .stopped
                startedAt = nil
                return false
            }
            return true
        } catch {
            message = error.localizedDescription
            clearNetworkRecovery()
            if state.loginURL != nil { dismissLoginIfPresented() }
            state = .stopped
            startedAt = nil
            return false
        }
    }

    private func stop() async {
        if let stopTask {
            await stopTask.value
            return
        }
        let task = Task { [weak self] in
            guard let self else { return }
            await self.performStop()
        }
        stopTask = task
        await task.value
        stopTask = nil
    }

    private func performStop() async {
        let wasWaiting = state.loginURL != nil
        wantsRunning = false
        clearNetworkRecovery()
        sessionEpoch += 1
        startedAt = nil
        await backend.stop()
        state = .stopped
        // The login sheet belongs to the node that just stopped; leaving it
        // up would let the person finish a login for a node that is gone.
        if wasWaiting { dismissLoginIfPresented() }
        openedLoginURL = nil
        loginOpenedAt = nil
    }

    private func apply(_ new: TailnetNodeState) {
        // A status from a start that has since been cancelled must not put the
        // node back up. Stop again, so the backend and the row agree.
        if !wantsRunning, new != .stopped {
            state = .stopped
            Swift.Task { [weak self] in await self?.backend.stop() }
            return
        }
        let wasWaiting = state.loginURL != nil
        state = new
        // Reaching running or stopping ends the login the sheet was opened
        // for; the app closes it instead of leaving a finished login on screen.
        if wasWaiting, new.loginURL == nil { dismissLoginIfPresented() }
        switch new {
        case .running:
            if let startedAt {
                let seconds = now().timeIntervalSince(startedAt)
                lastStartSeconds = seconds
                NSLog("tailnet: running after %.2f s (%@)", seconds, hostname)
                self.startedAt = nil
            }
        case .needsLogin:
            openLoginIfNeeded()
        case .stopped:
            // A backend's start may first stop the node it replaces, which
            // publishes stopped while the measurement is still running. Only a
            // stop after start returns ends the measurement.
            if recoveryTask == nil, !isStarting { clearNetworkRecovery() }
            if !isStarting { startedAt = nil }
        }
    }

    /// Closes the login sheet if this manager opened one. A status from the
    /// backend and the manager's own stop may both report the end of a login,
    /// so the dismissal is idempotent.
    private func dismissLoginIfPresented() {
        guard isLoginPresented else { return }
        isLoginPresented = false
        dismissLogin()
    }

    /// Opens the login page once per URL, and only while the app is active: a
    /// background start must not put a login sheet over whatever the person is
    /// doing.
    private func openLoginIfNeeded() {
        guard isActive, !isRecovering,
              let url = loginURL, url != openedLoginURL else { return }
        openedLoginURL = url
        loginOpenedAt = now()
        isLoginPresented = true
        presentLogin(url)
    }

    private static func makeBackend() -> any TailnetNodeBackend {
        #if canImport(TailscaleKit)
        return TailscaleKitNode()
        #else
        return TailnetNodeUnavailable()
        #endif
    }
}

/// One wait of `TailnetNodeManager.nextChange`: the first of a change, the
/// pause or a cancellation resumes it, and the others do nothing.
@MainActor
private final class TailnetWake {
    var continuation: CheckedContinuation<Void, Never>?
    var timer: _Concurrency.Task<Void, Never>?
    private(set) var fired = false

    func fire() {
        guard !fired else { return }
        fired = true
        timer?.cancel()
        timer = nil
        continuation?.resume()
        continuation = nil
    }
}

/// The observers a stream registers to reconnect when the cached session is
/// dropped. Lock-protected because the stream registers off the main actor.
private final class SessionDropObservers: @unchecked Sendable {
    private let lock = NSLock()
    private var observers: [@Sendable () -> Void] = []

    func add(_ observer: @escaping @Sendable () -> Void) {
        lock.lock()
        observers.append(observer)
        lock.unlock()
    }

    func notify() {
        lock.lock()
        let observers = observers
        lock.unlock()
        for observer in observers { observer() }
    }
}

/// The node as `TailnetDialer` sees it: running or not, and the session that dials
/// through it.
extension TailnetNodeManager: TailnetDialing {
    nonisolated var isRunning: Bool { get async { await state.isRunning } }

    func nodeSession() async throws -> URLSession {
        guard state.isRunning else { throw TailnetNodeError.nodeOff(hostname) }
        return try await backend.session()
    }

    func nodeSessionWithEpoch() async throws -> (session: URLSession, epoch: Int) {
        guard state.isRunning else { throw TailnetNodeError.nodeOff(hostname) }
        let epoch = sessionEpoch
        return (try await backend.session(), epoch)
    }
}
