import Foundation

/// Every word the tailnet node's row and errors show a person, in one place.
///
/// None of these is in ADR 0002 D2: each waits for the owner's agreement
/// before it joins the app's `Words`.
enum TailnetWords {
    // MARK: The Settings row

    static let title = "Tailnet node"
    static let caption = "Runs the node in this app. It stops when the app goes to the background and starts again when you return."
    static let logIn = "Log in"
    static let logOut = "Log out"

    /// The node's state under the row's title.
    static let stopped = "Stopped"
    static let needsLogin = "Needs login"
    static let running = "Running"

    // MARK: Errors

    static func nodeOff(_ host: String) -> String {
        "the tailnet node is off, so \(host) cannot be reached"
    }

    static let notRunning = "the tailnet node is not running"
    static let frameworkMissing = "TailscaleKit is not built; run bash ios/scripts/build-tailscalekit.sh and generate the project again"
}
