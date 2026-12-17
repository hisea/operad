import Foundation

/// Follows no redirect. A request carries the app's token, and a redirect to
/// another origin would send it there; the server never redirects, so the app
/// follows none, and the request ends with the redirect's own status.
final class RefuseRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    static let shared = RefuseRedirects()

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    /// A session of `configuration` that follows no redirect: the one way
    /// the app makes a session, for the system network (`system`) and for the
    /// tailnet node (`TailscaleKitNode.session`).
    static func session(_ configuration: URLSessionConfiguration) -> URLSession {
        URLSession(configuration: configuration, delegate: shared, delegateQueue: nil)
    }

    /// The system network's session for every request to the paired server.
    static let system = session(.default)
}
