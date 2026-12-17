import Foundation

/// One dispatched event of a `text/event-stream`.
struct OperadSSEFrame: Equatable {
    /// The `event:` name, or `nil` when the event carried none.
    var event: String?
    /// The `data:` lines, joined with `\n`.
    var data: String
    /// The `id:` field, or `nil`.
    var id: String?
}

/// The line parser of a chat's event stream (`chatEvents` in
/// `src/connection/api.json`): `id:`, `event:`, `data:`, comments and the blank
/// line that dispatches. Copied from the old operad-ios app.
///
/// `consume` takes bytes in whatever chunks the network delivers. A chunk may
/// end anywhere, including inside a line, so a partial line waits for the next
/// chunk. A comment (the server's `: open` and `: ping`) is dropped. Only a
/// blank line dispatches a frame.
///
/// A line or a frame past the limits below is a protocol error, not an event:
/// the parser throws and the stream is dropped, so a server or proxy that never
/// ends a line cannot grow the app's memory without bound.
struct SSELineParser {
    /// The most bytes one line may hold, its LF excluded. The server writes
    /// one event per `data:` line; a stored message can be larger than the
    /// stream's 1 MiB backlog limit (`src/connection/stream.ts`), so the bound
    /// is well above it.
    static let maxLineBytes = 16 * 1024 * 1024

    /// The most bytes one frame's `data:` values may hold, their newlines
    /// included.
    static let maxFrameBytes = 16 * 1024 * 1024

    private var line: [UInt8] = []
    private var event: String?
    private var data = ""
    private var dataBytes = 0
    private var hasData = false
    private var id: String?

    /// Consumes one byte and returns the frame it completes, if any.
    mutating func consume(_ byte: UInt8) throws -> OperadSSEFrame? {
        // A line ends at LF; a CR before it belongs to the line ending, so a
        // CRLF line may carry maxLineBytes content bytes: let the one CR in
        // after the content fills the limit, and strip it with the LF.
        guard byte == 0x0A else {
            let isLineEndingCR = byte == 0x0D && line.count == Self.maxLineBytes
            guard line.count < Self.maxLineBytes || isLineEndingCR else {
                throw SSEError.tooLong
            }
            line.append(byte)
            return nil
        }
        var text = String(decoding: line, as: UTF8.self)
        line.removeAll(keepingCapacity: true)
        if text.hasSuffix("\r") { text.removeLast() }
        return try consume(line: text)
    }

    /// Consumes a chunk and returns every frame it completes, in order.
    mutating func consume(_ bytes: [UInt8]) throws -> [OperadSSEFrame] {
        var frames: [OperadSSEFrame] = []
        for byte in bytes {
            if let frame = try consume(byte) { frames.append(frame) }
        }
        return frames
    }

    /// The same, from text.
    mutating func consume(_ text: String) throws -> [OperadSSEFrame] {
        try consume(Array(text.utf8))
    }

    private mutating func consume(line text: String) throws -> OperadSSEFrame? {
        if text.isEmpty {
            defer { reset() }
            guard hasData else { return nil }
            return OperadSSEFrame(event: event, data: data, id: id)
        }
        if text.hasPrefix(":") {
            return nil // a comment, `: keep-alive` included
        }

        let field: Substring
        let value: String
        if let colon = text.firstIndex(of: ":") {
            field = text[text.startIndex..<colon]
            let rest = text[text.index(after: colon)...]
            // One space after the colon is part of the format, not the value.
            value = rest.hasPrefix(" ") ? String(rest.dropFirst()) : String(rest)
        } else {
            field = text[...]
            value = ""
        }

        switch field {
        case "event":
            event = value
        case "data":
            let added = (hasData ? 1 : 0) + value.utf8.count
            guard dataBytes + added <= Self.maxFrameBytes else {
                throw SSEError.tooLong
            }
            data += (hasData ? "\n" : "") + value
            dataBytes += added
            hasData = true
        case "id":
            id = value
        default:
            break // `retry:` and unknown fields are ignored
        }
        return nil
    }

    private mutating func reset() {
        event = nil
        data = ""
        dataBytes = 0
        hasData = false
        id = nil
    }
}

/// A line or a frame past the parser's limits: the stream is dropped.
enum SSEError: Error, Equatable {
    case tooLong
}
