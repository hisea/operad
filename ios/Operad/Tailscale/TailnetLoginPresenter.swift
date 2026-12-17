import AuthenticationServices
import UIKit

/// Presents Tailscale's login URL in an in-app `ASWebAuthenticationSession`
/// sheet.
///
/// The app stays in the foreground while the sheet is up, so the node that is
/// waiting for the login is not stopped by the background rule (or, if the
/// person switches apps to fetch a 2FA code, by the short login grace period).
/// Safari would background the app and the node would be restarted with a new
/// login attempt before the person finished.
///
/// Tailscale finishes the login on its own page; there is no callback scheme
/// to this app, so the session completes when the person dismisses the sheet.
/// The node's status poll notices the login independently and moves the row to
/// running.
@MainActor
final class TailnetLoginPresenter: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = TailnetLoginPresenter()

    private var session: ASWebAuthenticationSession?

    func present(_ url: URL) {
        session?.cancel()
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: nil) { [weak self] _, _ in
            _Concurrency.Task { @MainActor in
                self?.session = nil
            }
        }
        session.presentationContextProvider = self
        // Share the browser's Tailscale cookies, so a person already signed in
        // to the admin console sees the same account.
        session.prefersEphemeralWebBrowserSession = false
        self.session = session
        _ = session.start()
    }

    /// Closes the sheet the app opened. The node reached running, stopped or
    /// was forgotten, so the login it was waiting on is done; leaving the sheet
    /// up would ask the person to finish a login that no longer matters.
    func dismiss() {
        session?.cancel()
        session = nil
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let windows = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
        return windows.first(where: \.isKeyWindow) ?? windows.first ?? ASPresentationAnchor()
    }
}
