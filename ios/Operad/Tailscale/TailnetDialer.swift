import Foundation

/// What routing a request needs from the tailnet node: whether it is running,
/// and the session that dials through it.
///
/// The requirements are `async` so the real node (`TailnetNodeManager`, on the
/// main actor) and a test's fake (a plain lock-protected object that a stream can
/// restart from its own thread) can both conform.
///
/// The real node is `TailnetNodeManager`; a test uses a fake, so a tailnet
/// address is shown to take the node's session without a network.
protocol TailnetDialing: AnyObject, Sendable {
    var isRunning: Bool { get async }
    /// A session whose connections are carried by the running node. The node
    /// caches it until it stops or the network path changes.
    func nodeSession() async throws -> URLSession
    /// Waits while an enabled node is starting or recovering, up to its
    /// foreground wait. Returns true when the node runs, false when the wait
    /// ends because it is off, stopped, needs a login or failed to start.
    func waitForRunning() async -> Bool
    /// The same wait, optionally ending instead of staying pending while the
    /// app is in the background (a write must not be sent much later).
    func waitForRunning(allowsBackground: Bool) async -> Bool
    /// The node's session and the epoch it belongs to, so a failure can tell a
    /// session from before a path change from one built after it.
    func nodeSessionWithEpoch() async throws -> (session: URLSession, epoch: Int)
    /// A request through the node failed. A failure from a session built
    /// before the path change asks for a retry on the fresh session; one on
    /// the current session restarts the node (keeping its login) and returns
    /// true once it runs again.
    func recoverAfterNetworkChange(failedEpoch: Int?) async -> Bool
    /// A request through the node got an answer, so a pending path change no
    /// longer needs a restart. `epoch` is the session's epoch; a response from
    /// a session built before the path change must not clear the pending one.
    func nodeRequestSucceeded(epoch: Int?) async
    /// The node dropped its cached session after a path change. A long-lived
    /// stream uses this to reconnect at once instead of waiting out its idle
    /// timeout on the old session.
    func addSessionDropObserver(_ observer: @escaping @Sendable () -> Void)
}

extension TailnetDialing {
    func waitForRunning() async -> Bool { await isRunning }
    func waitForRunning(allowsBackground: Bool) async -> Bool { await waitForRunning() }
    func nodeSessionWithEpoch() async throws -> (session: URLSession, epoch: Int) {
        (try await nodeSession(), 0)
    }
    func recoverAfterNetworkChange(failedEpoch: Int?) async -> Bool { false }
    func recoverAfterNetworkChange() async -> Bool {
        await recoverAfterNetworkChange(failedEpoch: nil)
    }
    func nodeRequestSucceeded(epoch: Int?) async {}
    func nodeRequestSucceeded() async { await nodeRequestSucceeded(epoch: nil) }
    func addSessionDropObserver(_ observer: @escaping @Sendable () -> Void) {}
}

/// Chooses the network one server URL dials on, for every request and every
/// stream.
///
/// A LAN address keeps the system network. A tailnet address
/// (`PairingAddress.isTailnetURL`: a `.ts.net` name or a `100.64.0.0/10`
/// address or a Tailscale IPv6 address) goes through the app's own node, never
/// the system network. With the node off the dial fails at once with
/// `TailnetNodeError.nodeOff`, so the screens can say why instead of waiting
/// out a timeout.
///
/// `node` is `nil` when the app has no node to dial through (a stub, or a test
/// that only exercises the system network); every address then uses the
/// system network.
struct TailnetDialer: Sendable {
    let systemSession: URLSession
    let node: (any TailnetDialing)?

    init(systemSession: URLSession, node: (any TailnetDialing)? = nil) {
        self.systemSession = systemSession
        self.node = node
    }

    /// Whether the app has a tailnet node to wait for at all.
    var hasNode: Bool { node != nil }

    /// Whether the node is running right now, without waiting for a start.
    func nodeIsRunning() async -> Bool {
        guard let node else { return false }
        return await node.isRunning
    }

    /// The session to dial `url` on and, for a tailnet address, the node's
    /// session epoch at the time it was handed out. `waitForNode` is false for
    /// a first, non-blocking attempt at a tailnet address that has a fallback
    /// address to try: if the node is not running it fails at once with the
    /// node-off error so the fallback is not held up. `allowsBackgroundWait`
    /// is false for a write, which must not wait across a background trip.
    func dial(
        for url: URL,
        waitForNode: Bool = true,
        allowsBackgroundWait: Bool = true
    ) async throws -> (session: URLSession, nodeEpoch: Int?) {
        guard PairingAddress.isTailnetURL(url) else { return (systemSession, nil) }
        guard let node else { return (systemSession, nil) }
        let running: Bool
        if waitForNode {
            running = await node.waitForRunning(allowsBackground: allowsBackgroundWait)
        } else {
            running = await node.isRunning
        }
        if _Concurrency.Task.isCancelled { throw CancellationError() }
        guard running else {
            throw TailnetNodeError.nodeOff(url.host ?? "")
        }
        let dialed = try await node.nodeSessionWithEpoch()
        return (dialed.session, dialed.epoch)
    }

    func session(for url: URL) async throws -> URLSession {
        try await dial(for: url).session
    }

    func recoverAfterNetworkChange(failedEpoch: Int?) async -> Bool {
        guard let node else { return false }
        return await node.recoverAfterNetworkChange(failedEpoch: failedEpoch)
    }

    func recoverAfterNetworkChange() async -> Bool {
        await recoverAfterNetworkChange(failedEpoch: nil)
    }

    func nodeRequestSucceeded(epoch: Int?) async {
        await node?.nodeRequestSucceeded(epoch: epoch)
    }

    func nodeRequestSucceeded() async {
        await nodeRequestSucceeded(epoch: nil)
    }

    func addSessionDropObserver(_ observer: @escaping @Sendable () -> Void) {
        node?.addSessionDropObserver(observer)
    }
}
