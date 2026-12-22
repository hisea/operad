import XCTest
@testable import Operad

/// Pairing by the QR code of `operad pair`: the token goes into the Keychain.
@MainActor
final class PairingTests: XCTestCase {
    private var tokens: TokenStore!
    private var defaults: UserDefaults!
    private var suite = ""

    override func setUp() async throws {
        suite = "io.operad.ios.tests.\(UUID().uuidString)"
        tokens = TokenStore(service: suite)
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() async throws {
        tokens.delete()
        defaults.removePersistentDomain(forName: suite)
    }

    /// The fake every server the model makes is, and the pairs it was made for.
    private var fake: FakeServer!
    private var madeFor: [Credentials] = []

    private func makeModel() -> AppModel {
        if fake == nil {
            fake = FakeServer()
            fake.answer("listProjects", with: ProjectList(projects: []))
        }
        return AppModel(store: PairingStore(defaults: defaults, tokens: tokens)) { [unowned self] credentials, _ in
            madeFor.append(credentials)
            return fake
        }
    }

    /// The link `pairLink` in src/connection/link.ts makes.
    private let scanned = "operad://pair?url=http%3A%2F%2F192.168.1.5%3A4242&token=tok_secret%2B1"

    func testAScannedPairingStoresTheTokenInTheKeychain() async throws {
        let model = makeModel()

        let paired = await model.pair(scanned: scanned)

        XCTAssertTrue(paired)
        // One request with the new address and token answered first.
        XCTAssertEqual(fake.calls, [.listProjects])
        XCTAssertEqual(madeFor.first, Credentials(url: URL(string: "http://192.168.1.5:4242")!, token: "tok_secret+1"))

        XCTAssertEqual(tokens.get(), "tok_secret+1")
        XCTAssertEqual(defaults.string(forKey: PairingStore.urlKey), "http://192.168.1.5:4242")
        XCTAssertEqual(model.credentials, Credentials(url: URL(string: "http://192.168.1.5:4242")!, token: "tok_secret+1"))
        XCTAssertNotNil(model.server)
        XCTAssertNil(model.pairingMessage)
        // The next launch reads the pair back.
        XCTAssertEqual(makeModel().credentials?.token, "tok_secret+1")
    }

    func testThePagesUseTheServerThePairingChecked() async {
        // A new fake for every server made, so one made after the check differs.
        var made: [FakeServer] = []
        let model = AppModel(store: PairingStore(defaults: defaults, tokens: tokens)) { _, _ in
            let server = FakeServer()
            server.answer("listProjects", with: ProjectList(projects: []))
            made.append(server)
            return server
        }

        let paired = await model.pair(scanned: scanned)

        XCTAssertTrue(paired)
        XCTAssertEqual(made.first?.calls, [.listProjects])
        XCTAssertTrue((model.server as? FakeServer) === made.first)
    }

    func testAPayloadThatIsNotAPairingStoresNothing() async {
        let model = makeModel()

        let paired = await model.pair(scanned: "https://example.com/pair?token=x")

        XCTAssertFalse(paired)
        XCTAssertEqual(fake.calls, [])

        XCTAssertEqual(model.pairingMessage, Words.wrongScheme)
        XCTAssertNil(tokens.get())
        XCTAssertNil(model.server)
    }

    func testPlainHTTPToATailnetNameIsRefusedBeforeStoring() async {
        let model = makeModel()

        let paired = await model.pair(scanned: "operad://pair?url=http%3A%2F%2Fmac.tail1.ts.net%3A4242&token=t")

        XCTAssertFalse(paired)

        XCTAssertEqual(model.pairingMessage, Words.plainHTTPNeedsHTTPS)
        XCTAssertNil(tokens.get())
    }

    func testASecondScanWhileOnePairingWaitsSendsNoSecondRequest() async throws {
        let model = makeModel()
        fake.hold("listProjects")
        let first = Task { await model.pair(scanned: scanned) }
        let held = await fake.nextHeldCall()
        XCTAssertEqual(held, "listProjects")
        XCTAssertTrue(model.isPairing)

        // The camera reports the same code again while the first one waits.
        // Whichever comes first is the outcome: the second scan ends, or it
        // sends a request of its own, which is held too.
        let (outcomes, outcome) = AsyncStream<String>.makeStream()
        let second = Task {
            let paired = await model.pair(scanned: scanned)
            outcome.yield(paired ? "paired" : "refused")
            return paired
        }
        let fake = self.fake!
        let watcher = Task {
            if let held = await fake.nextHeldCall() { outcome.yield("held \(held)") }
        }
        var events = outcomes.makeAsyncIterator()
        let happened = await events.next()
        watcher.cancel()

        XCTAssertEqual(happened, "refused")
        fake.release("listProjects")
        _ = await second.value
        let firstPaired = await first.value
        XCTAssertTrue(firstPaired)
        XCTAssertEqual(fake.calls, [.listProjects])
        XCTAssertEqual(madeFor.count, 1)
    }

    func testATokenTheServerRefusesIsNotKept() async {
        let model = makeModel()
        fake.refuse("listProjects", with: OperadAPIError(status: 401, message: "the token is not valid"))

        let paired = await model.pair(scanned: scanned)

        XCTAssertFalse(paired)
        XCTAssertEqual(model.pairingMessage, Words.tokenRefused)
        XCTAssertNil(tokens.get())
        XCTAssertNil(defaults.string(forKey: PairingStore.urlKey))
        XCTAssertNil(model.server)
    }

    func testAnAddressThatDoesNotAnswerKeepsTheOldPair() async throws {
        let model = makeModel()
        let first = await model.pair(scanned: scanned)
        XCTAssertTrue(first)
        fake.refuse("listProjects", with: URLError(.cannotConnectToHost))

        let paired = await model.pair(scanned: "operad://pair?url=http%3A%2F%2F192.168.1.9%3A4242&token=other")

        XCTAssertFalse(paired)
        XCTAssertEqual(model.pairingMessage, URLError(.cannotConnectToHost).localizedDescription)
        XCTAssertEqual(tokens.get(), "tok_secret+1")
        XCTAssertEqual(model.credentials?.url, URL(string: "http://192.168.1.5:4242"))
    }

    func testATailnetAddressWithTheNodeOffSaysSoAndSendsNothing() async throws {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent(suite, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: base) }
        let node = TailnetNodeManager(
            defaults: defaults,
            hostname: "operad-test",
            stateBase: base,
            backend: FakeTailnetNode(),
            presentLogin: { _ in },
            dismissLogin: {}
        )
        let session = StubURLProtocol.session { _ in .init(status: 200, body: Data(#"{"projects":[]}"#.utf8)) }
        let model = AppModel(store: PairingStore(defaults: defaults, tokens: tokens), tailnet: node, systemSession: session)
        XCTAssertFalse(node.isEnabled)

        let paired = await model.pair(scanned: "operad://pair?url=https%3A%2F%2Fmac.tail1.ts.net&token=t")

        XCTAssertFalse(paired)
        XCTAssertEqual(model.pairingMessage, TailnetNodeError.nodeOff("mac.tail1.ts.net").localizedDescription)
        XCTAssertEqual(StubURLProtocol.requests, [])
        XCTAssertNil(tokens.get())
    }

    func testEverySessionTheAppMakesRefusesRedirects() {
        XCTAssertTrue(RefuseRedirects.system.delegate === RefuseRedirects.shared)
        XCTAssertTrue(RefuseRedirects.session(.ephemeral).delegate === RefuseRedirects.shared)
        XCTAssertTrue(AppModel(store: PairingStore(defaults: defaults, tokens: tokens)).systemSession === RefuseRedirects.system)
    }

    func testTheAppTakesNoPairingLinkFromOutside() {
        // Pairing comes only from the scanner or the typed fields: the app
        // registers no URL scheme, so no link opened elsewhere reaches it.
        XCTAssertNil(Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes"))
    }

    func testARefusedTokenUnpairsAndSaysWhy() async throws {
        let model = makeModel()
        let paired = await model.pair(scanned: scanned)
        XCTAssertTrue(paired)
        let credentials = try XCTUnwrap(model.credentials)

        model.tokenRefused(credentials)

        XCTAssertNil(model.server)
        XCTAssertNil(tokens.get())
        XCTAssertEqual(model.pairingMessage, Words.tokenRefused)
    }

    func testTheServerRefusingTheTokenReportsIt() async throws {
        let session = StubURLProtocol.session { _ in .init(status: 401, body: Data(#"{"message":"the token is not valid"}"#.utf8)) }
        let reports = Reports()
        let server = RoutedServer(
            credentials: Credentials(url: URL(string: "http://localhost:4242")!, token: "old"),
            dialer: TailnetDialer(systemSession: session),
            onRefusedToken: { reports.add() }
        )

        do {
            _ = try await server.listProjects()
            XCTFail("the request did not fail")
        } catch {
            XCTAssertEqual((error as? OperadAPIError)?.status, 401)
        }
        // The report comes before the request throws.
        XCTAssertEqual(reports.count, 1)
        XCTAssertEqual(StubURLProtocol.requests.first?.value(forHTTPHeaderField: "Authorization"), "Bearer old")
    }
}

/// Counts the refused-token reports, from any thread.
private final class Reports: @unchecked Sendable {
    private let lock = NSLock()
    private var reported = 0

    func add() {
        lock.lock()
        reported += 1
        lock.unlock()
    }

    var count: Int {
        lock.lock()
        defer { lock.unlock() }
        return reported
    }
}

/// Plain HTTP only on this network; https everywhere else.
final class PairingAddressTests: XCTestCase {
    private func needsHTTPS(_ address: String) -> Bool {
        PairingAddress.needsHTTPS(URL(string: address)!)
    }

    func testPlainHTTPIsForThisNetworkOnly() {
        for address in [
            "http://127.0.0.1:4242", "http://localhost:4242", "http://[::1]:4242",
            "http://10.1.2.3", "http://172.16.0.1", "http://172.31.255.1", "http://192.168.1.5:4242",
            "http://169.254.10.1", "http://[fd12::1]", "http://[fe80::1]",
            "http://mac.local:4242", "http://mac:4242",
            // Other spellings of loopback and private addresses.
            "http://0x7f.1", "http://3232235777", "http://[::ffff:127.0.0.1]", "http://[::ffff:7f00:1]",
            "http://[::ffff:192.168.1.5]",
        ] {
            XCTAssertFalse(needsHTTPS(address), address)
        }
    }

    func testEveryOtherAddressNeedsHTTPS() {
        for address in [
            "http://8.8.8.8:4242", "http://172.32.0.1", "http://100.101.102.103", "http://[2001:db8::1]",
            "http://mac.tail1.ts.net", "http://example.com",
            "http://[::ffff:8.8.8.8]", "http://[::ffff:808:808]",
            // Other forms that hold a public IPv4 address.
            "http://[::ffff:0:8.8.8.8]", "http://[::8.8.8.8]", "http://[64:ff9b::808:808]",
        ] {
            XCTAssertTrue(needsHTTPS(address), address)
        }
        XCTAssertFalse(needsHTTPS("https://8.8.8.8:4242"))
    }

    func testAPublicIPAddressInPlainHTTPIsRefused() {
        let parsed = PairingCode.parse("operad://pair?url=http%3A%2F%2F203.0.113.7%3A4242&token=t")
        XCTAssertEqual(parsed, .failure(.plainHTTPNeedsHTTPS))
        XCTAssertEqual(PairingCodeError.plainHTTPNeedsHTTPS.localizedDescription, Words.plainHTTPNeedsHTTPS)
    }
}
