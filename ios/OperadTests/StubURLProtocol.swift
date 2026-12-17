import Foundation

/// Answers a session's requests from a handler the test sets, so the generated
/// API's requests are seen without a network.
final class StubURLProtocol: URLProtocol {
    struct Reply {
        let status: Int
        let body: Data
        /// Where a redirect points, for a 3xx reply.
        var location: URL? = nil
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var handler: ((URLRequest) -> Reply)?
    nonisolated(unsafe) private static var seen: [URLRequest] = []

    static func session(_ handler: @escaping (URLRequest) -> Reply) -> URLSession {
        URLSession(configuration: configuration(handler))
    }

    /// A configuration whose requests the handler answers.
    static func configuration(_ handler: @escaping (URLRequest) -> Reply) -> URLSessionConfiguration {
        lock.lock()
        self.handler = handler
        seen = []
        lock.unlock()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubURLProtocol.self]
        return configuration
    }

    static var requests: [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return seen
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.seen.append(request)
        let handler = Self.handler
        Self.lock.unlock()
        let reply = handler?(request) ?? Reply(status: 404, body: Data())
        var headers = ["Content-Type": "application/json"]
        if let location = reply.location { headers["Location"] = location.absoluteString }
        let response = HTTPURLResponse(
            url: request.url ?? URL(fileURLWithPath: "/"),
            statusCode: reply.status,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        )
        if let location = reply.location, let response {
            client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: location), redirectResponse: response)
        }
        if let response {
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        }
        client?.urlProtocol(self, didLoad: reply.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
