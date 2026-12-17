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
