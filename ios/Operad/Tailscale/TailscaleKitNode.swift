import Foundation

/// Which requests a dropped session cancels: a chat's live stream, which would
/// otherwise sit on the old network path. Other requests finish on the session
/// they started on.
enum TailnetStreamRequest {
    /// Whether a request is a chat's live stream: it asks for server-sent
    /// events, or its path is a chat's `/events`.
    static func isStream(_ request: URLRequest?) -> Bool {
        guard let request else { return false }
        if request.value(forHTTPHeaderField: "Accept")?.contains("text/event-stream") == true {
            return true
        }
        return request.url?.path.hasSuffix("/events") == true
    }
}

#if canImport(TailscaleKit)
import TailscaleKit

/// The real node: TailscaleKit's userspace tsnet node, started with its state
/// under Application Support and the system control plane. It publishes the
/// state by polling the node's own status, because `up()` waits for a login
/// and the Settings row must show the login URL while it waits.
@MainActor
final class TailscaleKitNode: TailnetNodeBackend {
    var onStateChange: ((TailnetNodeState) -> Void)?
    var onStartFailure: ((String) -> Void)?

    private var node: TailscaleKit.TailscaleNode?
    private var upTask: Task<Void, Never>?
    private var statusTask: Task<Void, Never>?
    /// Identifies the node a start brought up. A status or an `up()` failure
    /// from an older task must not speak for the node that replaced it.
    private var generation = 0
    /// The session every hub request dials through the node. It is built once
    /// from the node's SOCKS proxy and dropped on stop, so a request after a
    /// restart gets a session of the new node. Concurrent callers share the
    /// one in flight instead of each building (and leaking) a session.
    private var routedSession: URLSession?
    private var sessionTask: Task<URLSession, Error>?
    /// Identifies the session that may be cached, so a session still being
    /// built across a stop or a network change is not cached afterwards.
    private var sessionGeneration = 0

    func start(configuration: TailnetNodeConfiguration) async throws {
        await stop()

        let config = TailscaleKit.Configuration(
            hostName: configuration.hostname,
            path: configuration.stateDirectory.path,
            authKey: nil,
            controlURL: configuration.controlURL,
            ephemeral: false
        )
        // The initializer calls `tailscale_start`, which blocks while the node
        // starts. Do it off the main actor: the Settings row must stay live.
        let node = try await Task.detached(priority: .userInitiated) {
            try TailscaleKit.TailscaleNode(config: config, logger: nil)
        }.value
        generation += 1
        let current = generation
        self.node = node

        // `up()` waits for a successful login. It runs in its own task so the
        // status poll can publish `needsLogin` and the login URL meanwhile.
        upTask = Task { [weak self] in
            do {
                try await node.up()
            } catch {
                self?.report(error, generation: current)
            }
        }
        statusTask = Task { [weak self] in
            await self?.pollStatus(of: node, generation: current)
        }
    }

    func stop() async {
        generation += 1
        cancelRoutedSession()
        statusTask?.cancel()
        statusTask = nil
        upTask?.cancel()
        upTask = nil
        let node = self.node
        self.node = nil
        if let node {
            try? await node.close()
        }
        onStateChange?(.stopped)
    }

    /// The pinned libtailscale has no link-change or rebind hook (`tailscale.h`
    /// only starts, stops and configures the node). tsnet's own netmon watches
    /// the route socket; on the app side the cached proxy session is dropped
    /// here, and `TailnetNodeManager` restarts the node if a request still
    /// fails after the path change.
    ///
    /// Only the cache is forgotten: in-flight requests keep their old session
    /// so an owner write is not cancelled mid-flight, and the next request
    /// builds a fresh session on the new path. A session still being built has
    /// no connections yet, so letting its task finish and cache it is safe.
    /// An open chat stream, though, would sit on the old path until its idle
    /// timeout, so only those tasks are cancelled and the stream
    /// reconnects through the new session.
    func dropSession() {
        let old = routedSession
        routedSession = nil
        old?.getAllTasks { tasks in
            for task in tasks where TailnetStreamRequest.isStream(task.originalRequest ?? task.currentRequest) {
                task.cancel()
            }
        }
    }

    /// Drops the cached proxy session and cancels what it carries without
    /// invalidating the session object: a caught request may still hold it,
    /// and using an invalidated URLSession raises an Objective-C exception the
    /// app cannot catch. Dropping the last reference lets it go away once
    /// those callers are done.
    private func cancelRoutedSession() {
        sessionGeneration += 1
        sessionTask?.cancel()
        sessionTask = nil
        if let session = routedSession {
            session.getAllTasks { tasks in
                for task in tasks { task.cancel() }
            }
        }
        routedSession = nil
    }

    func session() async throws -> URLSession {
        if let routedSession { return routedSession }
        if let sessionTask { return try await sessionTask.value }
        guard let node else { throw TailnetNodeError.notRunning }
        let current = generation
        let currentSession = sessionGeneration
        let task = Task { [weak self] () throws -> URLSession in
            let configuration = URLSessionConfiguration.ephemeral
            try await configuration.proxyVia(node)
            // A stop, a network change or a restart may have happened while
            // the proxy was being set up. The resulting session would dial a
            // closed or replaced proxy, so it is not cached (and its caller
            // gets the node's real error).
            guard let self, self.generation == current,
                  self.sessionGeneration == currentSession, self.node === node else {
                throw TailnetNodeError.notRunning
            }
            let session = URLSession(configuration: configuration)
            self.routedSession = session
            return session
        }
        sessionTask = task
        defer { sessionTask = nil }
        return try await task.value
    }

    func logOut() async {
        // reset-auth makes the local node forget its login; with the state
        // directory deleted the next start is a new node. It does not remove
        // the old machine from the tailnet's admin console, which lists it
        // until the owner removes it or its node key expires.
        if let node {
            let api = TailscaleKit.LocalAPIClient(localNode: node, logger: nil)
            try? await api.resetAuth()
        }
        await stop()
    }

    // MARK: - Status

    private struct Status: Decodable {
        let backendState: String
        let authURL: String?
        let currentTailnet: Tailnet?

        enum CodingKeys: String, CodingKey {
            case backendState = "BackendState"
            case authURL = "AuthURL"
            case currentTailnet = "CurrentTailnet"
        }

        struct Tailnet: Decodable {
            let name: String?

            enum CodingKeys: String, CodingKey {
                case name = "Name"
            }
        }
    }

    /// The status is read every 400 ms until the node runs: fast enough that a
    /// login link appears while the person is looking, slow enough to leave the
    /// phone's CPU alone. Once running it keeps reading, more slowly, so a node
    /// that later needs a login or stops is reported instead of the row staying
    /// on its first `running` forever.
    private func pollStatus(of node: TailscaleKit.TailscaleNode, generation: Int) async {
        var lastPublished: TailnetNodeState?
        while !Task.isCancelled {
            guard self.generation == generation, self.node === node else { return }
            var running = false
            do {
                let data = try await node.statusJSON()
                let status = try JSONDecoder().decode(Status.self, from: data)
                if let mapped = Self.map(status) {
                    if mapped != lastPublished {
                        lastPublished = mapped
                        onStateChange?(mapped)
                    }
                    running = mapped.isRunning
                }
            } catch {
                // A node that is still starting has no usable status yet; the
                // next poll asks again. A cancelled close lands here too.
                if Task.isCancelled { return }
            }
            let interval: UInt64 = running ? 2_000_000_000 : 400_000_000
            try? await Task.sleep(nanoseconds: interval)
        }
    }

    private static func map(_ status: Status) -> TailnetNodeState? {
        switch status.backendState {
        case "Running":
            return .running(tailnet: status.currentTailnet?.name)
        case "NeedsLogin", "NeedsMachineAuth":
            return .needsLogin(status.authURL.flatMap(URL.init(string:)))
        case "Stopped":
            return .stopped
        default:
            // NoState and Starting keep the row on its previous word.
            return nil
        }
    }

    private func report(_ error: Error, generation: Int) {
        // An `up()` task of a node that has since been stopped or replaced
        // must not publish a stop for the node that is current now.
        guard self.generation == generation, node != nil else { return }
        // Tailscale's own text can carry addresses and names: the log gets the
        // error's type only.
        NSLog("tailnet: the node stopped after an error (%@)", String(describing: type(of: error)))
        onStartFailure?(error.localizedDescription)
        onStateChange?(.stopped)
    }
}

#else

/// The framework is not part of this build. The row still exists and can be
/// switched on; starting says why nothing came up instead of crashing.
@MainActor
final class TailnetNodeUnavailable: TailnetNodeBackend {
    var onStateChange: ((TailnetNodeState) -> Void)?
    var onStartFailure: ((String) -> Void)?

    func start(configuration: TailnetNodeConfiguration) async throws {
        throw TailnetNodeError.frameworkMissing
    }

    func stop() async {
        onStateChange?(.stopped)
    }

    func logOut() async {
        onStateChange?(.stopped)
    }

    func session() async throws -> URLSession {
        throw TailnetNodeError.frameworkMissing
    }
}

#endif
