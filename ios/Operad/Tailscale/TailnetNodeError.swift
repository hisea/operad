import Foundation

/// Why the node could not start or carry a request. A Tailscale failure keeps
/// its own error; these are the app's own.
enum TailnetNodeError: LocalizedError, Equatable {
    /// A tailnet address was dialled while the node is off. The host is the
    /// address that could not be reached, so a screen can say why instead of
    /// waiting out a timeout.
    case nodeOff(String)
    /// The node stopped or was replaced while a session was asked for.
    case notRunning
    /// The build has no TailscaleKit.
    case frameworkMissing

    var errorDescription: String? {
        switch self {
        case let .nodeOff(host):
            return TailnetWords.nodeOff(host)
        case .notRunning:
            return TailnetWords.notRunning
        case .frameworkMissing:
            return TailnetWords.frameworkMissing
        }
    }
}
