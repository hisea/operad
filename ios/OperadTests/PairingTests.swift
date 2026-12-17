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

    private func makeModel() -> AppModel {
        AppModel(store: PairingStore(defaults: defaults, tokens: tokens)) { _, _ in FakeServer() }
    }

    /// The link `pairLink` in src/connection/link.ts makes.
    private let scanned = "operad://pair?url=http%3A%2F%2F192.168.1.5%3A4242&token=tok_secret%2B1"

    func testAScannedPairingStoresTheTokenInTheKeychain() throws {
        let model = makeModel()

        XCTAssertTrue(model.pair(scanned: scanned))

        XCTAssertEqual(tokens.get(), "tok_secret+1")
        XCTAssertEqual(defaults.string(forKey: PairingStore.urlKey), "http://192.168.1.5:4242")
        XCTAssertEqual(model.credentials, Credentials(url: URL(string: "http://192.168.1.5:4242")!, token: "tok_secret+1"))
        XCTAssertNotNil(model.server)
        XCTAssertNil(model.pairingMessage)
        // The next launch reads the pair back.
        XCTAssertEqual(makeModel().credentials?.token, "tok_secret+1")
    }

    func testAPayloadThatIsNotAPairingStoresNothing() {
        let model = makeModel()

        XCTAssertFalse(model.pair(scanned: "https://example.com/pair?token=x"))

        XCTAssertEqual(model.pairingMessage, Words.wrongScheme)
        XCTAssertNil(tokens.get())
        XCTAssertNil(model.server)
    }

    func testPlainHTTPToATailnetNameIsRefusedBeforeStoring() {
        let model = makeModel()

        XCTAssertFalse(model.pair(scanned: "operad://pair?url=http%3A%2F%2Fmac.tail1.ts.net%3A4242&token=t"))

        XCTAssertEqual(model.pairingMessage, Words.plainHTTPNeedsHTTPS)
        XCTAssertNil(tokens.get())
    }

    func testARefusedTokenUnpairsAndSaysWhy() async throws {
        let model = makeModel()
        XCTAssertTrue(model.pair(scanned: scanned))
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
