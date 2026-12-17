import XCTest
@testable import Operad

/// A node seen through `TailnetDialing`: running or not, with a session of
/// its own. Lock-protected, so any thread may ask it.
final class FakeDialNode: TailnetDialing, @unchecked Sendable {
    private let lock = NSLock()
    private var storedIsRunning: Bool
    private let storedSession: URLSession
    private var storedSessionRequests = 0
    private var storedWaits: [Bool] = []

    init(isRunning: Bool, session: URLSession) {
        self.storedIsRunning = isRunning
        self.storedSession = session
    }

    var isRunning: Bool {
        lock.lock()
        defer { lock.unlock() }
        return storedIsRunning
    }

    var sessionRequests: Int {
        lock.lock()
        defer { lock.unlock() }
        return storedSessionRequests
    }

    /// The `allowsBackground` of every wait the dialer asked for.
    var waits: [Bool] {
        lock.lock()
        defer { lock.unlock() }
        return storedWaits
    }

    func waitForRunning(allowsBackground: Bool) async -> Bool {
        lock.withLock {
            storedWaits.append(allowsBackground)
            return storedIsRunning
        }
    }

    func nodeSession() async throws -> URLSession {
        try lock.withLock {
            guard storedIsRunning else { throw TailnetNodeError.nodeOff("operad-test") }
            storedSessionRequests += 1
            return storedSession
        }
    }
}

/// Which network one server URL dials on.
final class TailnetDialerTests: XCTestCase {
    private let system = URLSession(configuration: .ephemeral)
    private let routed = URLSession(configuration: .ephemeral)

    /// A tailnet name goes through the node and a LAN address does not.
    func testATailnetURLDialsThroughTheNodeAndALANURLDoesNot() async throws {
        let node = FakeDialNode(isRunning: true, session: routed)
        let dialer = TailnetDialer(systemSession: system, node: node)

        let tailnet = try await dialer.session(for: URL(string: "https://mac.example.ts.net")!)
        XCTAssertTrue(tailnet === routed)
        XCTAssertEqual(node.sessionRequests, 1)

        let lan = try await dialer.session(for: URL(string: "http://192.168.1.20:7480")!)
        XCTAssertTrue(lan === system)
        XCTAssertEqual(node.sessionRequests, 1, "a LAN address asked the node for a session")
    }

    /// A `100.64.0.0/10` address is a tailnet address too.
    func testATailscaleIPAddressDialsThroughTheNode() async throws {
        let node = FakeDialNode(isRunning: true, session: routed)
        let dialer = TailnetDialer(systemSession: system, node: node)

        let session = try await dialer.session(for: URL(string: "https://100.64.0.1:7480")!)

        XCTAssertTrue(session === routed)
    }

    /// With the node off, a tailnet address fails at once and names the host,
    /// instead of waiting out a timeout on the system network.
    func testANodeOffTailnetAddressSaysSo() async {
        let node = FakeDialNode(isRunning: false, session: routed)
        let dialer = TailnetDialer(systemSession: system, node: node)

        do {
            _ = try await dialer.session(for: URL(string: "https://mac.example.ts.net")!)
            XCTFail("a node-off tailnet address must fail")
        } catch {
            XCTAssertEqual(error as? TailnetNodeError, .nodeOff("mac.example.ts.net"))
            XCTAssertEqual(
                error.localizedDescription,
                TailnetWords.nodeOff("mac.example.ts.net")
            )
        }
        XCTAssertEqual(node.sessionRequests, 0)
    }

    /// Without a node every address uses the system network.
    func testWithoutANodeEveryAddressUsesTheSystemNetwork() async throws {
        let dialer = TailnetDialer(systemSession: system)

        let session = try await dialer.session(for: URL(string: "https://mac.example.ts.net")!)

        XCTAssertTrue(session === system)
        XCTAssertFalse(dialer.hasNode)
        let running = await dialer.nodeIsRunning()
        XCTAssertFalse(running)
    }

    /// A first attempt that has a fallback does not wait for the node; a write
    /// waits without staying pending across the background.
    func testTheDialAsksTheNodeToWaitOnlyWhenTold() async throws {
        let node = FakeDialNode(isRunning: true, session: routed)
        let dialer = TailnetDialer(systemSession: system, node: node)
        let url = URL(string: "https://mac.example.ts.net")!

        _ = try await dialer.dial(for: url, waitForNode: false)
        XCTAssertEqual(node.waits, [])

        _ = try await dialer.dial(for: url, allowsBackgroundWait: false)
        XCTAssertEqual(node.waits, [false])

        _ = try await dialer.dial(for: url)
        XCTAssertEqual(node.waits, [false, true])
    }

    /// The dial hands out the real manager's session and its epoch, so a
    /// later failure can tell an old session from a new one.
    @MainActor
    func testTheDialCarriesTheManagersSessionEpoch() async throws {
        let suiteName = "TailnetDialerTests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let base = FileManager.default.temporaryDirectory
            .appendingPathComponent("TailnetDialerTests-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: base) }
        let backend = FakeTailnetNode()
        backend.routedSession = routed
        let manager = TailnetNodeManager(
            defaults: defaults,
            hostname: "operad-test",
            stateBase: base,
            backend: backend,
            presentLogin: { _ in },
            dismissLogin: {}
        )
        await manager.setEnabled(true)
        let dialer = TailnetDialer(systemSession: system, node: manager)
        let url = URL(string: "https://mac.example.ts.net")!

        let first = try await dialer.dial(for: url)
        XCTAssertTrue(first.session === routed)
        manager.networkPathChanged()
        let second = try await dialer.dial(for: url)

        let firstEpoch = try XCTUnwrap(first.nodeEpoch)
        let secondEpoch = try XCTUnwrap(second.nodeEpoch)
        XCTAssertLessThan(firstEpoch, secondEpoch)
    }
}
