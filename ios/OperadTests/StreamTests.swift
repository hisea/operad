import XCTest
@testable import Operad

/// The chat's stream on the generated API's request, and its line parser.
final class StreamTests: XCTestCase {
    func testTheStreamSendsTheGeneratedRequestFromTheLastEventAndReadsItsEvents() async throws {
        let message = #"{"type":"message","message":{"id":"m8","from":"agent","text":"done","attachments":[],"time":5}}"#
        let output = #"{"type":"output","from":0,"text":"wor"}"#
        let body = ": open\n\nid: 8\nevent: message\ndata: \(message)\n\nevent: output\ndata: \(output)\n\n: ping\n\n"
        let session = StubURLProtocol.session { _ in .init(status: 200, body: Data(body.utf8)) }
        let api = OperadAPI(baseURL: URL(string: "http://192.168.1.5:4242/")!, token: "tok", session: session)

        var events: [ChatStreamEvent] = []
        for try await event in api.chatEvents(chat: "c 1", lastEventId: "7") {
            events.append(event)
        }

        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.url?.absoluteString, "http://192.168.1.5:4242/v1/chats/c%201/events")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Last-Event-ID"), "7")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
        XCTAssertEqual(events, [
            ChatStreamEvent(id: "8", event: .message(MessageEvent(message: Sample.message("m8", from: .agent, "done").with(time: 5)))),
            ChatStreamEvent(id: nil, event: .output(OutputEvent(from: 0, text: "wor"))),
        ])
    }

    func testARefusedStreamThrowsTheServersLine() async {
        let session = StubURLProtocol.session { _ in .init(status: 404, body: Data(#"{"message":"no chat c9"}"#.utf8)) }
        let api = OperadAPI(baseURL: URL(string: "http://localhost:4242")!, token: "tok", session: session)
        do {
            for try await _ in api.chatEvents(chat: "c9", lastEventId: nil) {}
            XCTFail("the stream did not throw")
        } catch {
            XCTAssertEqual(error as? OperadAPIError, OperadAPIError(status: 404, message: "no chat c9"))
        }
    }

    func testARedirectToAnotherOriginIsNotFollowed() async {
        let elsewhere = URL(string: "https://elsewhere.example/v1/projects")!
        let session = RefuseRedirects.session(StubURLProtocol.configuration { request in
            request.url?.host == "elsewhere.example"
                ? .init(status: 200, body: Data(#"{"projects":[]}"#.utf8))
                : .init(status: 302, body: Data(), location: elsewhere)
        })
        let api = OperadAPI(baseURL: URL(string: "http://192.168.1.5:4242")!, token: "tok", session: session)

        do {
            _ = try await api.listProjects()
            XCTFail("the redirect was followed")
        } catch {
            XCTAssertEqual((error as? OperadAPIError)?.status, 302)
        }
        XCTAssertEqual(StubURLProtocol.requests.map { $0.url?.host }, ["192.168.1.5"])
    }

    func testTheStreamFollowsNoRedirect() async {
        let elsewhere = URL(string: "https://elsewhere.example/v1/chats/c1/events")!
        // A session that would follow redirects: the stream refuses them itself.
        let session = StubURLProtocol.session { request in
            request.url?.host == "elsewhere.example"
                ? .init(status: 200, body: Data(": open\n\n".utf8))
                : .init(status: 307, body: Data(), location: elsewhere)
        }
        let api = OperadAPI(baseURL: URL(string: "http://192.168.1.5:4242")!, token: "tok", session: session)

        do {
            for try await _ in api.chatEvents(chat: "c1", lastEventId: nil) {}
            XCTFail("the redirect was followed")
        } catch {
            XCTAssertEqual((error as? OperadAPIError)?.status, 307)
        }
        XCTAssertEqual(StubURLProtocol.requests.map { $0.url?.host }, ["192.168.1.5"])
    }

    func testTheParserReadsAFrameSplitAcrossChunks() throws {
        var parser = SSELineParser()
        XCTAssertEqual(try parser.consume("id: 3\nda"), [])
        XCTAssertEqual(try parser.consume("ta: {\"a\":1}\r\n"), [])
        XCTAssertEqual(try parser.consume("\r\n: ping\n\n"), [OperadSSEFrame(event: nil, data: "{\"a\":1}", id: "3")])
    }
}

extension Message {
    func with(time: Int) -> Message {
        var copy = self
        copy.time = time
        return copy
    }
}
