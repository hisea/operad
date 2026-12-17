import Foundation
import Observation

/// The app's state: whether a server is paired, the server the pages ask,
/// and the one line the pairing screen shows.
///
/// A pairing is the QR code of `operad pair` (or its address and token typed
/// in): the token goes into the Keychain through `PairingStore`. A request the
/// server refuses with 401 means the token was revoked: the pair is deleted
/// and the app goes back to pairing with that reason.
@MainActor
@Observable
final class AppModel {
    private let store: PairingStore
    private let makeServer: (Credentials, AppModel) -> any OperadServer

    private(set) var credentials: Credentials?
    private(set) var server: (any OperadServer)?
    /// Why the last pairing did not happen, or why the pair was dropped.
    private(set) var pairingMessage: String?
    /// Changes with every pair, so pages made for an older pair are made again.
    private(set) var pairCount = 0

    /// The tailnet node of Settings; `nil` in a test that does not need one.
    let tailnet: TailnetNodeManager?

    /// The system network's session of every request to the server.
    let systemSession: URLSession

    init(
        store: PairingStore = PairingStore(),
        tailnet: TailnetNodeManager? = nil,
        systemSession: URLSession = RefuseRedirects.system,
        makeServer: ((Credentials, AppModel) -> any OperadServer)? = nil
    ) {
        self.store = store
        self.tailnet = tailnet
        self.systemSession = systemSession
        self.makeServer = makeServer ?? { credentials, model in
            RoutedServer(
                credentials: credentials,
                dialer: TailnetDialer(systemSession: systemSession, node: tailnet),
                onRefusedToken: { [weak model] in
                    _Concurrency.Task { @MainActor in model?.tokenRefused(credentials) }
                }
            )
        }
        if let stored = store.read() {
            use(stored)
        }
    }

    /// The live app: the stored pair and the tailnet node.
    static func live() -> AppModel {
        AppModel(tailnet: TailnetNodeManager(network: NetworkPathMonitor.shared))
    }

    /// True while a pairing waits for the server's answer.
    private(set) var isPairing = false

    /// Pairs from a scanned payload. Returns whether the app is now paired.
    @discardableResult
    func pair(scanned payload: String) async -> Bool {
        await pair(PairingCode.parse(payload))
    }

    /// Pairs from a typed address and token, with the same rules.
    @discardableResult
    func pair(urlText: String, token: String) async -> Bool {
        await pair(PairingCode.parse(urlText: urlText, token: token))
    }

    /// Keeps nothing until one request with the new address and token (the
    /// projects) answers: a wrong token or an address that does not answer
    /// leaves the stored pair as it was, and says why.
    private func pair(_ result: Result<PairingCode, PairingCodeError>) async -> Bool {
        // The camera reports a code on every frame; one pairing at a time.
        guard !isPairing else { return false }
        switch result {
        case let .failure(error):
            pairingMessage = error.localizedDescription
            return false
        case let .success(code):
            isPairing = true
            defer { isPairing = false }
            let credentials = Credentials(url: code.url, token: code.token)
            let candidate = makeServer(credentials, self)
            do {
                _ = try await candidate.listProjects()
            } catch let refusal as OperadAPIError where refusal.status == 401 {
                pairingMessage = Words.tokenRefused
                return false
            } catch {
                pairingMessage = error.localizedDescription
                return false
            }
            do {
                try store.write(credentials)
            } catch {
                pairingMessage = error.localizedDescription
                return false
            }
            pairingMessage = nil
            use(credentials, server: candidate)
            return true
        }
    }

    func unpair() {
        store.delete()
        credentials = nil
        server = nil
        if let tailnet {
            _Concurrency.Task { await tailnet.stopForUnpair() }
        }
    }

    /// The server refused `refused`'s token. A pair made since then stays.
    func tokenRefused(_ refused: Credentials) {
        guard credentials == refused else { return }
        unpair()
        pairingMessage = Words.tokenRefused
    }

    private func use(_ credentials: Credentials, server: (any OperadServer)? = nil) {
        self.credentials = credentials
        self.server = server ?? makeServer(credentials, self)
        pairCount += 1
    }
}
